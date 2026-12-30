// 扫货域 · 通知链（需求 F7 / D12/D13/D18 / 技术文档 §6）
// 顺序：时效（去重层已挡）→ 单物品三态 → 免打扰（suppressed，保留 24h 重提资格）→ 聚合 → 频率保险丝 → 系统通知。
// 「扩展只发现、不代买」：通知点击跳卖家 bazaar 页面 + 复制命中物品名，一切游戏内操作由用户自己完成。
import { catalogItemName, loadCatalog } from '../catalog';
import { chromeApi } from '../core/chrome';
import { copyTextInBackground } from '../core/clipboard';
import { DB } from '../core/db';
import { logger } from '../core/log';
import type { DealsEvent, DealsSettings } from './types';

const log = logger('deals-notify');

const NOTIFICATION_PREFIX = 'deals';
/** 同一卖家通知冷却：1 分钟内已成功通知过的卖家不再重复通知（D26，2026-12-27） */
export const SELLER_NOTIFY_COOLDOWN_MS = 60_000;

/** 免打扰判定（跨午夜区间与监视同款口径，域内自持一份——DDD 域间不互引） */
export function inQuietHours(q: DealsSettings['quiet'], date = new Date()): boolean {
  if (!q.on) return false;
  const now = date.getHours() * 60 + date.getMinutes();
  const [fh, fm] = q.from.split(':').map(Number);
  const [th, tm] = q.to.split(':').map(Number);
  const from = fh * 60 + fm, to = th * 60 + tm;
  return from <= to ? now >= from && now < to : now >= from || now < to;
}

export interface AlertContext {
  settings: DealsSettings;
  /** 单物品三态解析后的最终开关（inherit 已按 settings.notify 展开） */
  itemNotifyOn: boolean;
  /** 配置标签（A 回收 / B 市场）——通知文案必须可见（F4 #5） */
  profileLabel: string;
  /** 基准描述（如 MRKT $828,875） */
  baseText: string;
  /** 特殊价值过滤命中描述（如「价格 < $7,000」/「比回收价基准 $825,000（英国 · Black Market）低 ≥ $40,000」） */
  specialText?: string;
  /** 数据时点文案（「3 分钟前」） */
  ageText: string;
}

export interface DeliverResult {
  /** 已写入 notified 标记的事件（调用方落库） */
  marked: DealsEvent[];
  /** 实际弹出的系统通知数（供保险丝计数与调试） */
  sent: number;
}

/** 对本轮 alert 事件走通知链。events 是已落库前的事件（含 id 前），调用方按返回的标记写回。
 *  sentBefore = 本分钟已弹通知数：由调用方在整轮开始时读一次并累加，避免逐条回读 DB 时
 *  「刚标记还没落库」导致同批超发；摘要只占 1 条额度，不能把 N 条事件都算成 sent。 */
export async function deliverAlerts(
  events: DealsEvent[],
  ctxOf: (e: DealsEvent) => AlertContext,
  now = Date.now(),
  sentBefore?: number,
): Promise<DeliverResult> {
  const api = chromeApi();
  const marked: DealsEvent[] = [];
  const alerts = events.filter((e) => e.type === 'alert.new' || e.type === 'alert.drop');
  if (!alerts.length) return { marked, sent: 0 };

  // ① 单物品三态 + ② 免打扰（DND 期间被拦下的保留 24h 重提资格，D18；去重状态照常、汇总不重复弹系统通知）
  const quiet = ctxOf(alerts[0]).settings;
  const dnd = inQuietHours(quiet.quiet, new Date(now));
  // 卖家通知冷却（D26）：1 分钟内成功通知过的卖家（sent / summary）不再通知。
  // 批内同卖家后续事件也一并拦下（写回 recently 集合），保证一批里每卖家最多 1 条。
  const recently = await recentlyNotifiedSellers(now);
  const candidates: Array<{ e: DealsEvent; ctx: AlertContext }> = [];
  for (const e of alerts) {
    const ctx = ctxOf(e);
    if (!ctx.itemNotifyOn) { marked.push({ ...e, notified: 'off' }); continue; }
    if (dnd) { marked.push({ ...e, notified: 'suppressed' }); continue; }
    const sid = e.sellerId;
    if (sid != null && sid > 0) {
      if (recently.has(sid)) { marked.push({ ...e, notified: 'seller-cooldown' }); continue; }
      recently.set(sid, now);
    }
    candidates.push({ e, ctx });
  }

  const api2 = api?.notifications;
  const iconUrl = api?.runtime?.getURL ? api.runtime.getURL('icon/128.png') : undefined;
  let sent = 0;
  let used = sentBefore ?? await sentInLastMinute(now);

  // ③ 聚合（D13）：单轮通知事件 > 阈值 → 合并为一条摘要通知（事件行仍逐条入流水）
  if (candidates.length > quiet.aggregateThreshold) {
    if (used >= quiet.fusePerMin) {
      for (const { e } of candidates) marked.push({ ...e, notified: 'fused' });
    } else {
      const best = Math.max(...candidates.map(({ e }) => e.pct ?? 0));
      if (api2?.create) {
        api2.create(`${NOTIFICATION_PREFIX}:summary:${now}`, {
          type: 'basic', title: 'Torn 扫货', iconUrl, silent: false,
          message: `本轮 ${candidates.length} 个捡漏机会，最高 +${best.toFixed(1)}%（打开扫货页查看）`,
        });
        sent++;
        used++;
      }
      for (const { e } of candidates) marked.push({ ...e, notified: 'summary' });
    }
  } else {
    // ④ 频率保险丝（F7 #5）：系统通知 ≤ fusePerMin 条/分钟，超出只入流水
    for (const { e, ctx } of candidates) {
      if (used >= quiet.fusePerMin) { marked.push({ ...e, notified: 'fused' }); continue; }
      if (api2?.create) {
        api2.create(`${NOTIFICATION_PREFIX}:${e.itemId}:${e.sellerId}:${now}`, {
          type: 'basic', title: 'Torn 扫货', iconUrl, silent: false,
          message: notifyText(e, ctx),
        });
        sent++;
        used++;
      }
      marked.push({ ...e, notified: 'sent' });
    }
  }
  return { marked, sent };
}

function notifyText(e: DealsEvent, ctx: AlertContext): string {
  const head = `${e.itemName}  ${e.type === 'alert.drop' ? '降价' : '挂低价'} 最低 $${(e.price ?? 0).toLocaleString('en-US')} ×${e.qty ?? 1}`;
  // 特殊价值过滤命中：用价格/折价文案替代「全买总利润」（利润口径对 priceBelow 可能无意义）
  const detail = e.specialHit && ctx.specialText
    ? `特殊价值过滤：${ctx.specialText}（${ctx.profileLabel}）`
    : `全买总利润 +${(e.pct ?? 0).toFixed(1)}% / +$${Math.round(e.profit ?? 0).toLocaleString('en-US')}（基准 ${ctx.baseText} · ${ctx.profileLabel}）`;
  return [
    head,
    detail,
    `卖家 ${e.sellerName ?? '—'} · 数据 ${ctx.ageText}`,
  ].join('\n');
}

/** 近 1 分钟内成功通知过的卖家（sellerId → 最近通知时刻）：单条 sent 与摘要 summary 都算，
 *  供通知冷却判定（D26）。摘要里每个卖家各有事件行，按行取出即可。 */
export async function recentlyNotifiedSellers(now: number): Promise<Map<number, number>> {
  await DB.init();
  const rows = await DB.getAll<DealsEvent>('deals_events');
  const out = new Map<number, number>();
  for (const e of rows) {
    if (e.sellerId == null || e.sellerId <= 0) continue;
    if (now - e.at >= SELLER_NOTIFY_COOLDOWN_MS) continue;
    if (e.notified !== 'sent' && e.notified !== 'summary') continue;
    const prev = out.get(e.sellerId);
    if (prev == null || e.at > prev) out.set(e.sellerId, e.at);
  }
  return out;
}

/** 近 1 分钟已弹系统通知数：单条 sent 各算 1；摘要用 notified='summary' 标记，
 *  同一批共享 at，按 at 去重后每批只算 1 条（否则 N 条摘要事件会把保险丝瞬间打满）。 */
export async function sentInLastMinute(now: number): Promise<number> {
  await DB.init();
  const rows = (await DB.getAll<DealsEvent>('deals_events')).filter((e) => now - e.at < 60_000);
  const singles = rows.filter((e) => e.notified === 'sent').length;
  const summaryTimes = new Set(rows.filter((e) => e.notified === 'summary').map((e) => e.at));
  return singles + summaryTimes.size;
}

/** 免打扰错过汇总（D18）：有 suppressed 且未看过的事件 → 返回条数（页面顶部横幅用；汇总不重复弹系统通知） */
export async function suppressedPending(now = Date.now()): Promise<number> {
  await DB.init();
  const rows = await DB.getAll<DealsEvent>('deals_events');
  return rows.filter((e) => e.notified === 'suppressed' && now - e.at < 24 * 3_600_000).length;
}

/** 用户看过汇总（点横幅「查看流水」或「忽略」）→ suppressed 标记为 suppressed-seen，横幅不再出现 */
export async function markSuppressedSeen(now = Date.now()): Promise<void> {
  await DB.init();
  const rows = await DB.getAll<DealsEvent>('deals_events');
  const dead = rows.filter((e) => e.notified === 'suppressed' && now - e.at < 24 * 3_600_000 && e.id != null);
  await DB.putMany('deals_events', dead.map((e) => ({ ...e, notified: 'suppressed-seen' })));
}

/** 通知点击路由：单条 → 卖家 bazaar（用户自己下单）；摘要 → 扫货页。 */
/** 单条通知 id = deals:{itemId}:{sellerId}:{at}；summary/broken/info 与畸形 id 都不认领（别把时间戳当卖家） */
export function parseDealsNotificationId(id: string): { itemId: number; sellerId: number } | null {
  const m = /^deals:(\d+):(\d+):\d+$/.exec(id);
  if (!m) return null;
  const itemId = Number(m[1]);
  const sellerId = Number(m[2]);
  return itemId > 0 && sellerId > 0 ? { itemId, sellerId } : null;
}

export function bindDealsNotificationClick(): void {
  const api = chromeApi();
  if (!api?.notifications?.onClicked) return;
  api.notifications.onClicked.addListener((id) => {
    if (!id.startsWith(NOTIFICATION_PREFIX)) return;
    if (id.startsWith(`${NOTIFICATION_PREFIX}:summary`)) {
      const url = api.runtime?.getURL?.('popup.html#/deals');
      if (url) { try { void api.tabs?.create?.({ url }); } catch { /* ignore */ } }
      return;
    }
    const hit = parseDealsNotificationId(id);
    if (!hit) return;
    // 先把物品名放进剪贴板，再开 bazaar；复制失败也不能挡住跳转主流程。
    // SW 里物品表未装载，先 loadCatalog（读扩展包内 JSON，幂等），否则名字会退化成「物品 206」。
    void (async () => {
      try { await loadCatalog(); } catch { /* 名字退化成 #id，不阻断复制 */ }
      await copyTextInBackground(catalogItemName(hit.itemId) ?? `物品 ${hit.itemId}`);
    })();
    try { void api.tabs?.create?.({ url: `https://www.torn.com/bazaar.php?userID=${hit.sellerId}` }); } catch { /* ignore */ }
  });
}

/** CF 挑战等异常的一次性系统提醒（不硬重试，favorites 文档 §5.3 约束；节流由调用方持 meta 判定） */
export function notifyBroken(message: string): void {
  const api = chromeApi();
  if (!api?.notifications?.create) return;
  api.notifications.create(`${NOTIFICATION_PREFIX}:broken:${Date.now()}`, {
    type: 'basic', title: 'Torn 扫货 · 数据源中断', iconUrl: api.runtime?.getURL ? api.runtime.getURL('icon/128.png') : undefined,
    message, silent: false,
  });
  log.warn('数据源中断提醒', message);
}

/** 非中断类的一次性提醒（key 失效回落匿名等） */
export function notifyInfo(message: string): void {
  const api = chromeApi();
  if (!api?.notifications?.create) return;
  api.notifications.create(`${NOTIFICATION_PREFIX}:info:${Date.now()}`, {
    type: 'basic', title: 'Torn 扫货', iconUrl: api.runtime?.getURL ? api.runtime.getURL('icon/128.png') : undefined,
    message, silent: false,
  });
  log.info(message);
}
