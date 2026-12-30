// 扫货域 · 轮询调度与持久化（页面与后台 SW 共用同一份实现）—— 需求 F2–F6/F9 / 技术文档 §5
// 数据流：全池 filler 粗筛（缓存基准估算，A8）→ 命中进估算利润优先队列（A6）
//        → 完整查询（limit=10 小页档）→ 实时基准复核 + 回写缓存 → 去重状态机（§7）→ 事件落库 → 通知链（§6）。
// 调度：页面开着就持 Web Lock 'tci:deals-alive'，它既是存活信号也是刷新权——页面关了锁自动释放，
//       后台一次性闹钟发现没人持锁就不重建、不 wake 页面（零请求）。页面可见与否都用同一套节拍：
//       闹钟按「每件目标间隔」唤醒页面，页面按 lastScannedAt 挑到期物品做一批扫描，跑完再排下一拍。
//       SW 只负责唤醒，不自己跑扫描；IndexedDB 状态（队列/快照/到期时刻）跨上下文恢复，不靠内存。
// 合规：只读 weav3r.dev 官方公开 API；自压 = 官方 90%（filler 540/1800、完整查询 54/108，匿名/注册 key）；
//       池子不设上限，池子装不进额度时拉长周期至额度内（需求 §5）；429 固定 1s 挂桶；连续失败即停。
import { DB, getSetting, setSetting, cloneable } from '../core/db';
import { chromeApi } from '../core/chrome';
import { webLocks } from '../core/locks';
import { logger } from '../core/log';
import { catalogItem, catalogItemName, catalogItemSellPrice, isCatalogReady, loadCatalog, regionZh } from '../catalog';
import { QUOTA_SAFE_RATIO, planFillerRate, type FillerRatePlan } from './budget';
import {
  DealsApiError, bucketUsage, fetchFiller, fetchFull, suspendBuckets,
} from './client';
import { runDedup, type DedupRow } from './dedup';
import { stampFirstSeen } from './firstSeen';
import { deliverAlerts, notifyBroken, notifyInfo, sentInLastMinute, suppressedPending } from './notify';
import { marketQuote, recycleQuote, type PriceBook } from './prices';
import { admitA, basisHasData, basisIn, buildBasis, type SellBasis } from './countryFilter';
import { effectiveThresholds, estimateBase, estimateBaseWithBasis, evaluate, evaluateGroup, aggregateRows, groupBySeller, fmtMoney, pickBase } from './threshold';
import { specialRuleText } from './specialText';
import {
  DEFAULT_SETTINGS, DEALS_UI_SYNC, EMPTY_META, type DealsEvent, type DealsItem, type DealsMeta, type DealsSeen,
  type DealsSettings, type LampState, type ListingsSnapshot, type QueueEntry,
} from './types';

const log = logger('deals');

const EVENTS_KEEP = 1000;
const EVENTS_MAX_AGE_MS = 30 * 86_400_000;      // F8 #2：流水保留 30 天
const SEEN_MAX_AGE_MS = 7 * 86_400_000;         // deals_seen TTL（技术文档 §4）
/** 「扫货页开着」信号锁：页面 init 起持有到 dispose/关闭，持锁者同时是唯一扫描者 */
export const DEALS_ALIVE_LOCK = 'tci:deals-alive';
/** 手动刷新复用窗口上限（F2 #5）：目标间隔更短时跟着缩，否则 15s 档按钮永远命中缓存 */
const REFRESH_REUSE_MAX_MS = 60_000;
const QUEUE_MAX_WAIT_MS = 2 * 60_000;           // A6：积压超 2 分钟的队尾放弃并记命中即售（不再按轮数）
const FILLER_CONCURRENCY = 4;                   // 到期分片并发：8 并发实测 429 偏多，降回 4 观察（2026-12-09）
/** 命中即查的预算闸（占本拍 full 预算的比例）：预算过半即回落到批次末按点位统一排序，
 *  保住「命中高峰期点位最高的优先精查」；预算充裕（典型场景每拍命中一两个）时永远立即精查。 */
const IMMEDIATE_FULL_RATIO = 0.5;
const CF_WINDOW_THROTTLE_MS = 2 * 3_600_000;    // CF 验证窗口弹出节流
const BROKEN_NOTIFY_THROTTLE_MS = 3_600_000;    // 中断提醒节流
const KEY_ERROR_NOTIFY_THROTTLE_MS = 3_600_000; // key 失效提醒节流

/* ── 设置 ─────────────────────────────────────────────────────────────────── */
export async function loadSettings(): Promise<DealsSettings> {
  const saved = await getSetting<Partial<DealsSettings>>('deals.settings');
  // 旧配置只有 interval：迁到 targetInterval；interval 保留为兼容别名
  const targetInterval = saved?.targetInterval ?? saved?.interval ?? DEFAULT_SETTINGS.targetInterval;
  return {
    ...DEFAULT_SETTINGS,
    ...(saved ?? {}),
    targetInterval,
    interval: targetInterval,
    quiet: { ...DEFAULT_SETTINGS.quiet, ...(saved?.quiet ?? {}) },
    profiles: {
      A: { ...DEFAULT_SETTINGS.profiles.A, ...(saved?.profiles?.A ?? {}) },
      B: { ...DEFAULT_SETTINGS.profiles.B, ...(saved?.profiles?.B ?? {}) },
    },
  };
}
export async function saveSettings(s: DealsSettings): Promise<void> {
  const targetInterval = s.targetInterval ?? s.interval ?? DEFAULT_SETTINGS.targetInterval;
  await setSetting('deals.settings', { ...s, interval: targetInterval, targetInterval });
}

/* ── 物品池 ───────────────────────────────────────────────────────────────── */
export async function listItems(): Promise<DealsItem[]> {
  await DB.init();
  const rows = await DB.getAll<DealsItem>('deals_items');
  return rows.sort((a, b) => a.addedAt - b.addedAt);
}
export async function saveItem(item: DealsItem): Promise<void> {
  await DB.init();
  await DB.put('deals_items', cloneable(item) as DealsItem);
}
export async function addItems(newItems: DealsItem[]): Promise<number> {
  await DB.init();
  const existing = new Set((await listItems()).map((i) => i.itemId));
  const toAdd = newItems.filter((i) => !existing.has(i.itemId));
  if (toAdd.length) await DB.putMany('deals_items', toAdd.map((i) => cloneable(i) as DealsItem));
  return toAdd.length;
}
/** 移出物品并清空其去重记录与快照（F3 #3） */
export async function removeItem(itemId: number): Promise<void> {
  await DB.init();
  await DB.remove('deals_items', itemId);
  const seen = await DB.getAllByIndex<DealsSeen>('deals_seen', 'by_item', itemId);
  await DB.removeMany('deals_seen', seen.map((s) => [s.itemId, s.sellerId]));
  const meta = await loadMeta();
  delete meta.listings[itemId];
  meta.queue = meta.queue.filter((q) => q.itemId !== itemId);
  await saveMeta(meta);
}
/** 清空整池：连带去重记录与快照一并删（逐件 removeItem 要反复读写 meta，200 件就是 200 趟） */
export async function clearItems(): Promise<number> {
  await DB.init();
  const ids = await DB.getAllKeys('deals_items');
  if (!ids.length) return 0;
  await DB.removeMany('deals_items', ids);
  const seen = await DB.getAll<DealsSeen>('deals_seen');
  await DB.removeMany('deals_seen', seen.map((s) => [s.itemId, s.sellerId]));
  const meta = await loadMeta();
  meta.listings = {};
  meta.queue = [];
  await saveMeta(meta);
  return ids.length;
}
/** 切换归属配置 → 清空该物品全部去重记录（F4 #3：基准变了利润全变） */
/** 清去重记录：不传 sellerId = 整件重置（重建基线）；传了 = 只清该卖家（屏蔽卖家不牵连其他人）。 */
export async function resetSeenForItem(itemId: number, sellerId?: number): Promise<void> {
  await DB.init();
  const seen = await DB.getAllByIndex<DealsSeen>('deals_seen', 'by_item', itemId);
  const doomed = sellerId === undefined ? seen : seen.filter((s) => s.sellerId === sellerId);
  await DB.removeMany('deals_seen', doomed.map((s) => [s.itemId, s.sellerId]));
}

/* ── meta（队列 / 快照 / 轮次，SW 休眠恢复的落点） ────────────────────────── */
export async function loadMeta(): Promise<DealsMeta> {
  await DB.init();
  const row = await DB.get<DealsMeta>('deals_meta', 'main');
  return row ? { ...EMPTY_META, ...row } : { ...EMPTY_META };
}
export async function saveMeta(meta: DealsMeta): Promise<void> {
  await DB.init();
  await DB.put('deals_meta', cloneable(meta) as DealsMeta);
}

/* ── 事件流水 ─────────────────────────────────────────────────────────────── */
export async function listEvents(limit = 100): Promise<DealsEvent[]> {
  await DB.init();
  const rows = await DB.getAll<DealsEvent>('deals_events');
  return rows.sort((a, b) => b.at - a.at).slice(0, limit);
}
export async function appendEvents(evs: Omit<DealsEvent, 'id'>[]): Promise<void> {
  if (!evs.length) return;
  await DB.init();
  await DB.putMany('deals_events', evs);
}
export async function pruneEvents(): Promise<void> {
  await DB.init();
  // ① 过期行（at < cutoff）：索引范围 [0, cutoff) 一次拿齐
  const cutoff = Date.now() - EVENTS_MAX_AGE_MS;
  const expired: IDBValidKey[] = [];
  await DB.iterate<DealsEvent>('deals_events', {
    indexName: 'by_at',
    range: IDBKeyRange.upperBound(cutoff, true),
    onRow: (_v, k) => { expired.push(k); },
  });
  if (expired.length) await DB.removeMany('deals_events', expired);
  // ② 超量行：按 at 降序跳过最近 EVENTS_KEEP 条，其余（更旧的冗余行）删除
  const overflow: IDBValidKey[] = [];
  let kept = 0;
  await DB.iterate<DealsEvent>('deals_events', {
    indexName: 'by_at',
    direction: 'prev',
    onRow: (_v, k) => {
      kept++;
      if (kept > EVENTS_KEEP) overflow.push(k);
    },
  });
  if (overflow.length) await DB.removeMany('deals_events', overflow);
  // deals_seen TTL（7 天）：lastSeenAt 太旧的记录清掉，防止幽灵记录参与对账。
  // 无 lastSeenAt 索引（keyPath 是复合主键），行数 = 物品×卖家量级可控，保持整表读
  const seen = await DB.getAll<DealsSeen>('deals_seen');
  const now = Date.now();
  const deadSeen = seen.filter((s) => now - s.lastSeenAt > SEEN_MAX_AGE_MS).map((s) => [s.itemId, s.sellerId] as [number, number]);
  if (deadSeen.length) await DB.removeMany('deals_seen', deadSeen);
}

/* ── 页面/后台选举（watch 同款） ──────────────────────────────────────────── */
/** 兼容旧调用点：现在「页面开着」和「页面持刷新权」是同一把锁 */
export async function dealsPageLeaderActive(): Promise<boolean> {
  return dealsPageAlive();
}

/**
 * 扫货页是否开着（后台闹钟的门控）。查询不到锁 API 一律按「没开」处理：
 * 宁可少跑，也不违反「页面没开就不后台轮询」。
 */
export async function dealsPageAlive(): Promise<boolean> {
  const locks = webLocks();
  if (!locks?.query) return false;
  try {
    const snap = await locks.query();
    return (snap?.held ?? []).some((l) => l.name === DEALS_ALIVE_LOCK);
  } catch { return false; }
}

/* ── 状态（状态行 / 状态灯，F9） ──────────────────────────────────────────── */
export interface DealsStats {
  pool: number;
  hits: number;
  fillerUsed: number;
  fillerCap: number;
  fullUsed: number;
  fullCap: number;
  /** 是否带注册 key（自压档位按它分） */
  hasKey: boolean;
  /** 用户设定的每件目标间隔（秒） */
  targetInterval: number;
  /** 实际轮询周期（秒）；池子装不进 filler 额度时会被拉长（需求 §5） */
  effectiveInterval: number;
  /** 每件物品每分钟被扫几次（filler） */
  perItemPerMin: number;
  lamp: LampState;
  lastRoundAt: number;
  round: number;
  lastError: string | null;
  quotaStretched: boolean;
  suspendedMs: number;
  suppressedCount: number;
}

/** 状态灯只由失败数 + 429 挂起 + 额度紧张决定；实时刷新与 publishStats 共用同一口径 */
export function lampOf(failCount: number, suspended: boolean, stretched: boolean): LampState {
  return failCount >= 3 ? 'down' : (suspended || stretched || failCount > 0) ? 'degraded' : 'ok';
}

/**
 * 只更新状态行里会自己随时间变化的字段（60s 窗口计数、429 倒计时、灯），其余统计不动。
 * 纯函数，now 可注入；store 每秒调一次，不必重跑整份 publishStats（那会遍历物品/事件写库）。
 */
export function withLiveUsage(
  prev: DealsStats,
  usage: Awaited<ReturnType<typeof bucketUsage>>,
  failCount: number,
  now = Date.now(),
): DealsStats {
  const suspended = usage.suspendedUntil > now;
  const stretched = usage.filler >= usage.fillerCap * QUOTA_SAFE_RATIO;
  return {
    ...prev,
    fillerUsed: usage.filler,
    fullUsed: usage.full,
    quotaStretched: stretched,
    suspendedMs: Math.max(0, usage.suspendedUntil - now),
    lamp: lampOf(failCount, suspended, stretched),
  };
}

/** 页面每秒拉一次轻量用量，刷新状态行的窗口计数与 429 倒计时（0 请求，只读本地桶状态） */
export async function liveStats(prev: DealsStats): Promise<DealsStats> {
  const [usage, meta] = await Promise.all([bucketUsage(), loadMeta()]);
  return withLiveUsage(prev, usage, meta.failCount);
}

/**
 * 下一拍等待（v0.20 重写，纯函数便于单测）：闸门放行时刻就是调度源。
 * - 阻塞中（resumeWaitMs > 0，来自 client.nextResumeWaitMs()）：**替换**周期等待，直接等到恢复点。
 *   v0.19 曾用 max(周期, 恢复点+1s)，导致恢复点早于周期末尾时仍按周期排——倒计时结束后多等数秒的根因。
 *   不再加缓冲：挂起时刻与当前时刻同源（本地时钟），闸门放行时会再精确复核一次；提前到只会被拒并推后。
 * - 无阻塞：用周期等待，并在这里（而非 scheduleKick）做防忙等下限——
 *   elapsed > interval 时 setTimeout(0) 会空转出无 targets 的批次，下限只用于这条正常路径。
 */
export function nextKickWaitMs(intervalWaitMs: number, resumeWaitMs: number, busyFloorMs = 0): number {
  if (resumeWaitMs > 0) return resumeWaitMs;
  return Math.max(busyFloorMs, intervalWaitMs);
}

export async function publishStats(): Promise<DealsStats> {
  const [items, meta, usage, settings] = await Promise.all([listItems(), loadMeta(), bucketUsage(), loadSettings()]);
  const pool = items.filter((i) => !i.invalid).length;
  // 展示级命中数：按各物品快照的卖家聚合组 + 生效阈值现算（与卡片口径一致）
  let hits = 0;
  for (const item of items) {
    const snap = meta.listings[item.itemId];
    if (!snap || item.invalid) continue;
    const t = effectiveThresholds(item, settings);
    for (const g of groupBySeller(snap.listings)) {
      if (evaluateGroup(g.metrics, snap.base, t, snap.specialBase ?? null).shown) hits++;
    }
  }
  const now = Date.now();
  const suspended = usage.suspendedUntil > now;
  const stretched = usage.filler >= usage.fillerCap * QUOTA_SAFE_RATIO;
  const plan = planFillerRate(pool, settings.targetInterval, usage.fillerCap, { hasKey: usage.hasKey });
  const lamp = lampOf(meta.failCount, suspended, stretched);
  const stats: DealsStats = {
    pool,
    hits,
    fillerUsed: usage.filler,
    fillerCap: usage.fillerCap,
    fullUsed: usage.full,
    fullCap: usage.fullCap,
    hasKey: usage.hasKey,
    targetInterval: settings.targetInterval,
    effectiveInterval: plan.effectiveInterval,
    perItemPerMin: plan.perItemPerMin,
    lamp,
    lastRoundAt: meta.lastRoundAt,
    round: meta.round,
    lastError: meta.lastError,
    quotaStretched: stretched,
    suspendedMs: Math.max(0, usage.suspendedUntil - now),
    suppressedCount: await suppressedPending(),
  };
  await setSetting('deals.stats', stats);
  return stats;
}

/* ── 一轮 ─────────────────────────────────────────────────────────────────── */
export interface TickResult { scanned: number; alerted: number; queued: number; skipped?: 'disabled' | 'page' | 'due' | 'cached' | 'quota' | 'broken' }

/** 一轮 tick 内跨闭包共享的可变状态（检视 M-003，2026-12-09）：
 *  此前 broken/halted/fullSpent/fullRetryLater/sentSoFar 等散装 let 分落在 worker 与 processFull
 *  两个闭包之间，TS 流分析拿不回类型（收尾处被迫 `broken as DealsApiError | null` 断言）。
 *  收敛进显式对象后单一归属、无需断言；语义注释跟字段走。 */
interface TickState {
  /** 粗筛命中的物品（批次末排序与 hit.sold 判定用） */
  coarseHitIds: Set<number>;
  /** 通知链本轮已发送数（聚合保险丝跨物品累加；初值 = sentInLastMinute） */
  sentSoFar: number;
  /** 立即精查已耗用的 full 预算（超过预算前半段回落批次末统一排序） */
  fullSpent: number;
  /** cf 挑战 / 429 挂起后本拍不再发起新的立即精查 */
  fullBroken: boolean;
  /** 精查失败的物品下拍重试，本拍不再统一排序时重复发起 */
  fullRetryLater: Set<number>;
  /** filler/精查链路的中断错误（cf-challenge / server / network） */
  broken: DealsApiError | null;
  /** worker 中止信号：窗口满 / 挂起 / 中断后本轮到此为止，未扫物品下拍重试 */
  halted: boolean;
  /** 本轮是否已处理过真 429 挂桶：4 并发 worker + full 链可能同时收到 429，
   *  只让第一个挂桶（固定 1s），避免并发重复刷新挂起终点 */
  rateLimitedHandled: boolean;
  /** 429 挂桶时刻（ms）：本轮恢复判断预留，当前恢复走固定 1s 定时器，暂只记录不读 */
  rateLimitedMs: number;
}

/**
 * 扫一批。targets 不传 = 全池（手动刷新/兼容旧调用）；传了就只扫这几件（到期分片）。
 * 到期判断由调用方用 dueItemIds() 做，本函数不再用全局 interval 卡整批——否则 15s 档会被旧逻辑挡掉。
 */
export async function runDealsTick(opts: {
  fromPage?: boolean;
  manual?: boolean;
  targets?: number[];
  basis?: SellBasis;
  /** 特殊折价（discountVsBase）专用基准：全地点最高回收价（含 vendor）。由 app 层注入，见 §4 */
  recycleBest?: Map<number, { value: number; country: string; shop: string | null }> | null;
} = {}): Promise<TickResult> {
  const settings = await loadSettings();
  if (!settings.enabled) return { scanned: 0, alerted: 0, queued: 0, skipped: 'disabled' };
  if (!opts.fromPage && await dealsPageLeaderActive()) return { scanned: 0, alerted: 0, queued: 0, skipped: 'page' };

  const [meta0, items, usage0] = await Promise.all([loadMeta(), listItems(), bucketUsage()]);
  const wl = settings.recoveryCountries;
  const validItems = items.filter((i) => !i.invalid);
  // 基准矩阵：优先用调用方注入的新鲜源（价格池）；未注入时仅在内置物品表就绪时才用 catalog 派生。
  // 两者都无有效数据（如裸环境里 catalog 加载成空壳）→ basis=null，退回旧口径（priceBook 缓存），绝不误杀全部 A 物品。
  const rawBasis = opts.basis ?? (isCatalogReady() ? buildCatalogBasis(validItems.map((i) => i.itemId)) : null);
  const basis: SellBasis | null = basisHasData(rawBasis) ? rawBasis : null;
  // 配置 A 准入（需求 D23）：白名单内没有一国回收 → 静默跳过，不浪费 filler/full 请求；配置 B 不受影响。
  // 特殊价值过滤物品跳过准入（否则黑市类如 Xanax 只有英国、默认白名单 Torn 会被跳过；其折价基准走 recycleBest，与白名单无关）。
  const active = basis
    ? validItems.filter((i) => admitA(i, basis, wl))
    : validItems;
  const targetSet = opts.targets ? new Set(opts.targets) : null;
  const scanItems = targetSet ? active.filter((i) => targetSet.has(i.itemId)) : active;
  if (!scanItems.length) return { scanned: 0, alerted: 0, queued: meta0.queue.length, skipped: 'due' };
  const plan: FillerRatePlan = planFillerRate(active.length, settings.targetInterval, usage0.fillerCap, { hasKey: usage0.hasKey });

  const now0 = Date.now();
  if (!opts.targets && !opts.manual && now0 - meta0.lastRoundAt < plan.effectiveInterval * 1000) {
    return { scanned: 0, alerted: 0, queued: meta0.queue.length, skipped: 'due' };
  }
  const reuseMs = Math.min(REFRESH_REUSE_MAX_MS, plan.effectiveInterval * 1000 * 2);
  if (!opts.targets && opts.manual && now0 - meta0.lastRoundAt < reuseMs) {
    return { scanned: 0, alerted: 0, queued: meta0.queue.length, skipped: 'cached' };
  }

  const now = now0;
  await loadCatalog();                                    // 配置 A 基准来源（内置物品表 sellPrice），幂等
  const meta = meta0;

  // ① 配额兜底（需求 §5）：只拦无 targets 的整池轮（后台/遗留路径与手动整池刷新）这类异常堆积。
  //    页面节拍（带 targets）不能用 80% 线预拦——budget.ts 的拉长公式把稳态占用恰好钉在 80% 线上，
  //    用同一根线拦页面节拍会让贴线的拍整轮跳过、实际周期拖慢近一倍（15s 配置实测慢一分钟的主因之一）。
  //    窗口硬上限由 BucketGate 逐请求兜底（闸门拒收 = rate-limited 且 status null → halted，未扫物品下拍重试），
  //    真 429 另有 suspendBuckets 挂桶。
  if (!opts.targets && usage0.filler >= usage0.fillerCap * QUOTA_SAFE_RATIO) {
    meta.lastError = 'filler 额度紧张（已用 ≥80%），本轮跳过';
    await saveMeta(meta);
    await publishStats();
    return { scanned: 0, alerted: 0, queued: meta.queue.length, skipped: 'quota' };
  }

  const itemById = new Map(items.map((i) => [i.itemId, i]));
  // 一次性载入全部去重记录按物品分组（替代逐物品索引查询，整池 = 1 次事务）
  await DB.init();
  const seenByItem = new Map<number, DealsSeen[]>();
  for (const s of await DB.getAll<DealsSeen>('deals_seen')) {
    const arr = seenByItem.get(s.itemId);
    if (arr) arr.push(s); else seenByItem.set(s.itemId, [s]);
  }

  // ② 监控层：全池 filler 粗筛（估算基准，A8）；无基线物品强制入队（冷启动基线轮 D17 要先建基线）
  let scanned = 0;
  const queue = new Map<number, QueueEntry>(meta.queue.map((q) => [q.itemId, { ...q }]));

  // 跨闭包可变状态（TickState，检视 M-003）：worker 与 processFull 共享，收尾统一读取
  const state: TickState = {
    coarseHitIds: new Set<number>(),
    sentSoFar: await sentInLastMinute(now),
    fullSpent: 0,
    fullBroken: false,
    fullRetryLater: new Set<number>(),
    broken: null,
    halted: false,
    rateLimitedHandled: false,
    rateLimitedMs: 0,
  };
  let alerted = 0;
  const budget0 = Math.max(0, usage0.fullCap - usage0.full);
  const immediateFullCap = Math.floor(budget0 * IMMEDIATE_FULL_RATIO);
  let fullChain: Promise<void> = Promise.resolve(); // 串行链：快照/去重/保险丝计数的写顺序与旧实现一致

  /** 真 429：本轮只挂一次桶（固定 1 秒后恢复，2026-12-10 用户指定，不再按 Retry-After 等待）。
   *  并发 429 不重复挂桶：重复挂会刷新挂起终点、无谓延长本轮等待。 */
  const suspendOnRateLimit = async (): Promise<void> => {
    if (state.rateLimitedHandled) return;
    state.rateLimitedHandled = true;
    await suspendBuckets();
  };

  /** 单物品完整查询：实时基准复核 + 回写缓存 + 去重状态机 + 通知链（原 ④ 阶段循环体）。
   *  entry = 入队时的队列条目，精查失败时回填队列让下拍重试。 */
  const processFull = async (itemId: number, entry: QueueEntry | undefined): Promise<void> => {
    const item = itemById.get(itemId);
    if (!item) { queue.delete(itemId); return; }
    let full;
    try {
      full = await fetchFull(itemId);
    } catch (e) {
      const err = e as DealsApiError;
      if (err.kind === 'not-found') { await markInvalid(item, now); queue.delete(itemId); return; }
      if (err.kind === 'cf-challenge') { state.broken = err; state.fullBroken = true; if (entry) queue.set(itemId, entry); state.fullRetryLater.add(itemId); return; }
        if (err.kind === 'rate-limited') {
          if (err.status === 429) await suspendOnRateLimit();
          state.fullBroken = true; if (entry) queue.set(itemId, entry); state.fullRetryLater.add(itemId);
          return;
        }
      log.warn('完整查询失败', itemId, err.message);
      if (entry) queue.set(itemId, entry);       // 单物品失败不阻塞本轮其它物品，下拍重试
      state.fullRetryLater.add(itemId);
      return;
    }
    queue.delete(itemId);

    // 两套价格体系各自归位，互不填充（价格体系-分层规范.md 铁律）：
    //   回收价体系 ← 内置物品表 shops 派生（Sell:N/A → value:null，不用市场价补）
    //   市场价体系 ← weav3r 完整查询（无价 → value:null，不用回收价补）
    const t = effectiveThresholds(item, settings);
    // 配置 A 基准 = 白名单内最高回收价（需求 D23，同价优先 Torn）；basis 不可用时退回 catalog 主城价（旧口径）
    const rb = basis ? basisIn(basis, itemId, wl) : null;
    const recycleVal = basis ? (rb ? rb.value : null) : catalogItemSellPrice(itemId);
    const book: PriceBook = {
      recycle: recycleQuote(recycleVal, 'catalog', now),
      market: marketQuote(
        t.subBase === 'bazaar_average' ? full.bazaarAverage : full.marketPrice,
        t.subBase === 'bazaar_average' ? 'bazaar_average' : 'market_price',
        now,
      ),
    };
    item.priceBook = book;
    const base = pickBase(t.subBase, book);
    // 特殊折价规则基准：全地点最高回收价（含 vendor，物品价格页同口径），仅 discountVsBase 用
    const specialBest = item.special?.mode === 'discountVsBase' ? (opts.recycleBest?.get(itemId) ?? null) : null;
    const specialBase = specialBest?.value ?? null;

    // 首次命中时点：同一卖家连续在场时沿用首扫时刻，只有消失后重现才重置。
    // checkedAt 仍写本轮 last_checked，过期灰显 / 去重 / 事件照旧按它判。
    const listings = stampFirstSeen(
      meta.listings[itemId]?.listings ?? [],
      full.listings.map((l) => ({
        sellerId: l.sellerId, sellerName: l.sellerName, qty: l.qty, price: l.price, checkedAt: l.checkedAt,
      })),
      Math.floor(now / 1000),
    );
    const snapshot: ListingsSnapshot = {
      at: now,
      base: base?.value ?? null,
      baseSource: base?.source ?? null,
      baseCountry: base?.source === 'sellPrice' ? (rb?.country ?? null) : null,
      baseShop: base?.source === 'sellPrice' ? (rb?.shop ?? null) : null,
      specialBase,
      specialBaseCountry: specialBest?.country ?? null,
      specialBaseShop: specialBest?.shop ?? null,
      marketPrice: full.marketPrice,
      bazaarAverage: full.bazaarAverage,
      totalCount: full.totalCount,
      listings,
    };
    meta.listings[itemId] = snapshot;

    // 去重状态机（§7）
    const rows: DedupRow[] = full.listings.filter((l) => l.sellerId != null).map((l) => ({
      sellerId: l.sellerId as number, sellerName: l.sellerName ?? `#${l.sellerId}`, qty: l.qty, price: l.price, checkedAt: l.checkedAt,
    }));
    const dedup = runDedup({
      itemId,
      base: base?.value ?? null,
      specialBase,
      thresholds: t,
      ignoredSellers: item.ignoredSellers,
      flickerMs: settings.flickerMs,
      staleMs: settings.staleMs,
      dropMs: settings.dropMs,
    }, rows, seenByItem.get(itemId) ?? [], now);
    if (dedup.writes.length) {
      await DB.putMany('deals_seen', dedup.writes);
      seenByItem.set(itemId, mergeSeen(seenByItem.get(itemId) ?? [], dedup.writes));
    }

    // 事件装配：alert.new / alert.drop / sold.out + 命中即售判定
    const itemName = full.itemName || catalogItemName(itemId) || `物品 ${itemId}`;
    const eventRows: Omit<DealsEvent, 'id'>[] = dedup.events.map((d) => ({
      itemId, itemName, type: d.type,
      sellerId: d.sellerId, sellerName: d.sellerName,
      price: d.price, qty: d.qty, base: base?.value ?? null, baseSource: base?.source ?? null,
      profileId: t.profileId, profit: d.profit, pct: d.pct, specialHit: d.specialHit, checkedAt: d.checkedAt, at: now,
    }));
    const hasAlert = eventRows.some((e) => e.type === 'alert.new' || e.type === 'alert.drop');
    const anyShownGroup = groupBySeller(full.listings).some((g) => evaluateGroup(g.metrics, base?.value ?? null, t, specialBase).shown);
    if (state.coarseHitIds.has(itemId) && !hasAlert && !anyShownGroup && !dedup.baseline) {
      eventRows.push({ itemId, itemName, type: 'hit.sold', at: now });   // filler 命中但完整查询已消失（需求 §5）
    }

    // 通知链（§6）：单物品三态 → DND → 聚合 → 保险丝 → 系统通知；标记写回后统一落库
    const alerts = eventRows.filter((e) => e.type === 'alert.new' || e.type === 'alert.drop') as DealsEvent[];
    if (alerts.length) {
      const basePlace = rb ? `${regionZh(rb.country)}${rb.shop ? ` · ${rb.shop}` : ''}` : '';
      const baseText = base
        ? `${srcLabel(base.source)} ${fmtMoney(base.value)}${base.source === 'sellPrice' && basePlace ? `（${basePlace}）` : ''}`
        : '基准待补';
      // 特殊命中文案（仅 e.specialHit 时由 notifyText 采用）：与扫货页共用 specialRuleText 单一实现
      const specialText = specialRuleText(t.special, {
        base: specialBase,
        country: specialBest?.country ?? null,
        shop: specialBest?.shop ?? null,
      });
      const { marked, sent } = await deliverAlerts(alerts, (e) => ({
        settings,
        itemNotifyOn: item.notify === 'on' || (item.notify === 'inherit' && settings.notify),
        profileLabel: profileLabel(t.profileId),
        baseText,
        specialText,
        ageText: ageText(e.checkedAt ?? 0, now),
      }), now, state.sentSoFar);
      state.sentSoFar += sent;
      for (const m of marked) {
        const row = eventRows.find((e) => e.type === m.type && e.sellerId === m.sellerId && e.price === m.price);
        if (row) row.notified = m.notified;
      }
      alerted += sent;                                     // 实际系统通知数（摘要算 1，不是 N 条事件）
    }
    await appendEvents(eventRows);
    // 快照即时落库 + 广播 UI 同步（通知先于列表的修复，2026-12-23）：
    // 原实现 meta.listings 要等整轮收尾才 saveMeta，页面也要等 runDealsTick 返回才 reload，
    // 通知弹出后列表要再等「剩余 filler + 队列精查」全部结束（池子大时十几秒）才更新。
    // 现在每次完整查询落库后立刻广播，各页面收到消息即 reload，列表与通知基本同拍。
    await saveMeta(meta);
    broadcastUiSync();
  };

  // 4 并发抢游标：池子放大后串行一轮跑不完一个周期。闸门临界区有 Web Lock，并发下窗口计数仍准确。
  let cursor = 0;
  const worker = async (): Promise<void> => {
    while (!state.halted) {
      const item = scanItems[cursor++];
      if (!item) return;
      // 只有真正拿到探针结果的物品才推进到期时刻；闸门拒收/429/网络失败后未取到数据，下一拍仍是 due。
      let filler;
      try {
        filler = await fetchFiller(item.itemId);
        if (state.halted) return;                           // 别的 worker 已中止本轮：结果丢弃，也不推进时刻
        scanned++;
        meta.lastScannedAt[item.itemId] = now;
        meta.failCount = 0;
        meta.lastError = null;
      } catch (e) {
        const err = e as DealsApiError;
        if (err.kind === 'not-found') { await markInvalid(item, now); continue; }
        if (err.kind === 'unauthorized') {
          // 2026-12-24 用户决定：401 不清 key——key 的增删只能在设置页。client 已把「停发」
          // 状态写入 session 存储（10 分钟 TTL 后自动重试 key），这里只做节流提醒。
          if (now - meta.lastKeyErrorAt > KEY_ERROR_NOTIFY_THROTTLE_MS) {
            meta.lastKeyErrorAt = now;
            notifyInfo('weav3r key 校验失败（401），已暂改匿名额度；key 已保留，可到设置页校验或更换');
          }
          continue;
        }
        if (err.kind === 'rate-limited') {
          if (err.status === 429) await suspendOnRateLimit();  // 真收到 429 才挂桶（闸门拒绝自会恢复）
        } else if (!state.broken) {
          state.broken = err;                               // cf-challenge / server / network
        }
        state.halted = true;                                // 窗口满 / 挂起 / 中断：本轮到此为止，下轮续
        return;
      }
      if (!filler.listings.length) continue;                // 无挂单：正常，不粗筛
      const t = effectiveThresholds(item, settings);
      const est = basis ? estimateBaseWithBasis(item, settings, basis) : estimateBase(item, settings);
      // 折价特殊规则的基准独立于配置基准：粗筛也要用它，否则 Xanax 这类「配置 A 无基价」的物品建过基线后永不再入队
      const specialBase = item.special?.mode === 'discountVsBase' ? (opts.recycleBest?.get(item.itemId)?.value ?? null) : null;
      // 粗筛：filler 不含卖家信息，只能把返回行整体合计（跨卖家，只会高估）用于入队，触发层再按卖家复核；
      //       单行也各判一次——合计点位是加权平均，可能低于最优单行，漏判就进不了触发层
      let hit = false;
      let estPct = 0;
      const estBase = est?.value ?? null;
      const all = evaluateGroup(aggregateRows(filler.listings), estBase, t, specialBase);
      if (all.shown) { hit = true; estPct = Math.max(estPct, all.pct); }
      for (const l of filler.listings) {
        const ev = evaluate(l.price, l.qty, estBase, t, specialBase);
        if (ev.shown) { hit = true; estPct = Math.max(estPct, ev.pct); }
      }
      const needsBaseline = (seenByItem.get(item.itemId)?.length ?? 0) === 0;
      if (hit) state.coarseHitIds.add(item.itemId);
      let q = queue.get(item.itemId);
      if (hit || needsBaseline) {
        if (q) q.estPct = Math.max(q.estPct, hit ? estPct : -1);
        else { q = { itemId: item.itemId, estPct: hit ? estPct : -1, enqueuedAt: now, roundsWaited: 0 }; queue.set(item.itemId, q); }
        // 命中即查：预算前半段内立即精查，不等整批粗筛跑完（批次尾巴是通知延迟的大头，最坏多等一整个批次）；
        // 预算过半或上游中断时回落到批次末按点位统一排序，保住「命中高峰期点位优先」。
        if (!state.fullBroken && state.fullSpent < immediateFullCap) {
          state.fullSpent++;
          queue.delete(item.itemId);
          fullChain = fullChain.then(() => processFull(item.itemId, q)).catch(() => { /* 链不因单物品失败断掉 */ });
        }
      }
    }
  };
  await Promise.all(Array.from({ length: FILLER_CONCURRENCY }, worker));
  await fullChain;                                       // 抽干命中即查的串行链，再统一排序剩余队列

  // ③ 触发层：预算内按估算利润降序出队；队尾最老保底一个槽位；积压超 2 轮放弃并记命中即售（A6）
  const usage1 = await bucketUsage();
  const budget = Math.max(0, usage1.fullCap - usage1.full);
  const givenUp = [...queue.values()].filter((q) => now - q.enqueuedAt > QUEUE_MAX_WAIT_MS);
  for (const q of givenUp) {
    queue.delete(q.itemId);
    const item = itemById.get(q.itemId);
    if (item && state.coarseHitIds.has(q.itemId)) {
      await appendEvents([eventBase(item, 'hit.sold', now)]);
    }
  }
  const alive = [...queue.values()].filter((q) => now - q.enqueuedAt <= QUEUE_MAX_WAIT_MS && !state.fullRetryLater.has(q.itemId));
  alive.sort((a, b) => b.estPct - a.estPct || a.enqueuedAt - b.enqueuedAt);
  const drained = new Set<number>();
  const reserveOne = alive.length > budget;
  for (const q of alive.slice(0, Math.max(0, budget - (reserveOne ? 1 : 0)))) drained.add(q.itemId);
  if (reserveOne && budget > 0) {
    const oldest = alive.filter((q) => !drained.has(q.itemId)).sort((a, b) => a.enqueuedAt - b.enqueuedAt)[0];
    if (oldest) drained.add(oldest.itemId);               // 队尾最老保底出队（A6）
  }

  // ④ 逐个完整查询（预算剩余部分按点位排序的物品）：实时基准复核 + 回写缓存 + 去重状态机 + 通知链
  for (const itemId of drained) {
    if (state.fullBroken) break;                         // cf 挑战 / 429 挂起：本拍收手，物品留在队列下拍续
    await processFull(itemId, queue.get(itemId));
  }

  // ⑤ 未出队的积压轮次 +1（含本轮新入队未处理的）
  for (const q of queue.values()) {
    if (!drained.has(q.itemId)) q.roundsWaited++;
  }
  const invalidIds = new Set(items.filter((i) => i.invalid).map((i) => i.itemId));
  meta.queue = [...queue.values()].filter((q) => !invalidIds.has(q.itemId));

  // ⑥ 收尾：失败计数 / CF / meta 落库 / 物品回写 / 流水清理 / 状态发布
  // TickState（检视 M-003）：broken 类型显式，不再需要 `as` 断言
  if (state.broken) {
    meta.failCount++;
    meta.lastError = state.broken.message;
    if (state.broken.kind === 'cf-challenge' && now - meta.cfWindowAt > CF_WINDOW_THROTTLE_MS) {
      meta.cfWindowAt = now;
      openWeav3rWindow();
      notifyBroken('Cloudflare 挑战：已弹出 weav3r.dev 页面，请等验证自动通过（不自动硬重试）');
    } else if (state.broken.kind !== 'cf-challenge' && meta.failCount >= 3 && now - meta.lastBrokenAt > BROKEN_NOTIFY_THROTTLE_MS) {
      meta.lastBrokenAt = now;
      notifyBroken(`weav3r 连续 ${meta.failCount} 轮失败：${state.broken.message}（已暂停轮询）`);
    }
  } else {
    meta.failCount = 0;
    meta.lastError = null;
  }
  meta.lastRoundAt = now;
  meta.round++;
  await saveMeta(meta);
  await saveItemsPatch(items);
  await pruneEvents();
  await publishStats();
  return { scanned, alerted, queued: meta.queue.length };
}

/** 快照落库后通知各扩展页立即重拉（无接收方 / SW 里静默忽略） */
function broadcastUiSync(): void {
  try { void chromeApi()?.runtime?.sendMessage({ type: DEALS_UI_SYNC })?.catch?.(() => { /* 无接收方 */ }); } catch { /* ignore */ }
}

/* ── 轮内辅助 ──────────────────────────────────────────────────────────────── */
async function markInvalid(item: DealsItem, now: number): Promise<void> {
  if (item.invalid) return;
  item.invalid = true;
  item.invalidAt = now;
  await saveItem(item);
  await appendEvents([eventBase(item, 'invalid', now)]);   // O7 实测：404 = Item not found
}

function eventBase(item: DealsItem, type: DealsEvent['type'], now: number, extra: { sellerId?: number; sellerName?: string; price?: number } = {}): Omit<DealsEvent, 'id'> {
  return {
    itemId: item.itemId,
    itemName: catalogItemName(item.itemId) ?? `物品 ${item.itemId}`,
    type,
    sellerId: extra.sellerId,
    sellerName: extra.sellerName,
    price: extra.price,
    profileId: item.profileId,
    at: now,
  };
}

async function saveItemsPatch(items: DealsItem[]): Promise<void> {
  const dirty = items.filter((i) => i.priceBook || i.lastKnownBase || i.invalid);
  if (dirty.length) await DB.putMany('deals_items', dirty.map((i) => cloneable(i) as DealsItem));
}

/** dedup writes 合并回内存分组（本轮后续不再重读 DB） */
function mergeSeen(prev: DealsSeen[], writes: DealsSeen[]): DealsSeen[] {
  const byKey = new Map(prev.map((s) => [`${s.itemId}:${s.sellerId}`, s]));
  for (const w of writes) byKey.set(`${w.itemId}:${w.sellerId}`, w);
  return [...byKey.values()];
}

function srcLabel(s: 'sellPrice' | 'market_price' | 'bazaar_average'): string {
  return s === 'sellPrice' ? 'NPC' : s === 'market_price' ? 'MRKT' : 'AVG';
}

/**
 * catalog 兜底基准矩阵：从内置物品表 shops[] 派生（价格池不可用 / 未注入新鲜源时用）。
 * 与价格池 sellShops 同源于官方 value.shops[]——口径一致，只是新鲜度不同（静态快照 vs 6h 池）。
 */
export function buildCatalogBasis(ids: readonly number[]): SellBasis {
  return buildBasis(ids, (id) => catalogItem(id)?.shops ?? []);
}

export function profileLabel(id: 'A' | 'B'): string {
  return id === 'A' ? '官方回收 · 配置 A' : '市场 · 配置 B';
}

function ageText(unixSec: number, nowMs: number): string {
  // 与 DealsView 的 agoText 同口径：秒级起步，分钟级四舍五入会把 30s 夸大成「1 分钟前」
  const s = Math.max(0, Math.floor((nowMs - unixSec * 1000) / 1000));
  if (s < 10) return '刚刚';
  if (s < 120) return `${s} 秒前`;
  const m = Math.floor(s / 60);
  if (m < 60) return `${m} 分钟前`;
  return `${Math.round(m / 60)} 小时前`;
}

/** CF 挑战：弹一个用户可见的 weav3r.dev 真实窗口（挑战页通常自动通过）；下一轮自然重试，无需 cookies 权限 */
function openWeav3rWindow(): void {
  try { chromeApi()?.windows?.create({ url: 'https://weav3r.dev/', type: 'popup', focused: true }); } catch { /* 打不开就算了 */ }
}
