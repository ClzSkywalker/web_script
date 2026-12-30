// 扫货页状态：物品池/事件/设置 + 页面侧调度
// 一套逻辑：页面开着（持 Web Lock 'tci:deals-alive'）就是唯一扫描者，可见与否都一样按目标间隔跑。
// 页面关闭/卸载 → 锁释放 → 一次性闹钟发现没人持锁就清空、不唤醒页面（零请求）。
// 节拍由 chrome.alarms 一次性闹钟从外部唤醒，避开隐藏标签页 setInterval 被节流；
// SW 只发消息，不自己跑扫描。所有页面都观察 meta.round 变化并重拉，非扫描页也能同步显示。
import { computed, reactive, ref } from 'vue';
import { defineStore } from 'pinia';
import { apiErrorText } from '../core/errors';
import { chromeApi } from '../core/chrome';
import { getSetting, setSetting } from '../core/db';
import { createLocalStore } from '../core/localStore';
import { logger } from '../core/log';
import { webLocks } from '../core/locks';
import { toast } from '../../components/toast';
import { catalogItemImage, catalogItemName, catalogItemSellPrice, getCatalog, loadCatalog } from '../catalog';
import { loadFreshSellBasis, loadRecycleBest } from '../app/dealsBasis';
import {
  addItems, basisHasData, bucketUsage, buildCatalogBasis, DEFAULT_SETTINGS, DEALS_ALIVE_LOCK, DEALS_SCAN_ALARM, DEALS_SCAN_KICK, DEALS_UI_SYNC,
  dueItemIds, effectiveThresholds, evaluateGroup, groupBySeller, listEvents, listItems, loadMeta, loadSettings,
  liveStats, markSuppressedSeen, nextKickWaitMs, nextResumeWaitMs, planFillerRate, profileLabel, publishStats, specialRuleText,
  removeItem, resetSeenForItem,
  clearItems,
  groupFirstSeen, isSellerGreyed, sellerBaseline, sellerNewStockAt,
  settleClickMarks, type SellerClickMarks,
  admitA, type SellBasis,
  runDealsTick, saveItem, saveSettings, type DealsEvent, type DealsItem, type DealsSettings,
  type DealsStats, type DealListing, type ListingsSnapshot, type NotifyMode, type ProfileId,
} from '../deals';

const log = logger('deals-store');

const UI_WATCH_MS = 5_000;
/** 扫货运行态（暂停/启动）：本机操作，不随配置同步（configSync 登记为 local，需求 D24） */
const RUN_STATE_KEY = 'deals.runState';
/** 点过卖家 bazaar 的置灰记录（本机，不随配置同步/备份；需求 D26） */
const CLICKED_SELLERS_STORE = createLocalStore('deals.clickedSellers', 'tcm.deals.clickedSellers');
/** 防忙等下限：只在 scanNow 无阻塞分支生效（elapsed > interval 时避免 setTimeout(0) 空转）；
 *  429 恢复路径走 nextKickWaitMs 的阻塞分支，不受它约束——放行即跑。 */
const KICK_FALLBACK_MS = 1_000;
// 状态行心跳固定 1s（原 LIVE_STATS_MS）：now 走动 + 60s 窗口计数与 429 倒计时每秒推进，不等下一批扫描

/** 列表视图上限（用户要求「只展示最近 20 个、超出的直接丢弃」）：列表数据自身只产出最近 20 条，一次性命中不缓存 */
export const LIST_VIEW_LIMIT = 20;

/** 卡片/列表共用的行视图模型：一个卖家在该物品下的合计（全买口径，已按生效阈值判定） */
export interface DealRow {
  sellerId: number | null;
  sellerName: string;
  /** 卖家合计数量 */
  qty: number;
  /** 最低单价 */
  price: number;
  /** 合计买入成本 Σ(单价 × 数量) */
  cost: number;
  /** 挂单条数（不可堆叠物品一件一条） */
  rowCount: number;
  /** 本轮数据时点（上游 last_checked，Unix 秒）：只用于过期灰显 */
  checkedAt: number;
  /** 首次扫到该卖家的时刻（Unix 秒）：列表排序与展示用它，重复扫描不刷新 */
  firstSeenAt: number;
  /** 全买总利润 */
  profit: number;
  pct: number;
  shown: boolean;
  notifyLevel: boolean;
  stale: boolean;
  /** 特殊价值过滤命中（价格/折价，独立于利润门槛） */
  specialHit: boolean;
  /** 特殊规则描述（展示用：如「价格 < $7,000」/「比回收价基准 $825,000（英国 · Black Market）低 ≥ $40,000」） */
  specialText: string;
  sold?: boolean;          // sold.out 后的灰显保留（O4：灰显 5 分钟，由事件 at 推算）
  /** 点过卖家 bazaar 的置灰态（需求 D26）：1 分钟内必灰；满 1 分钟扫到新挂单解除 */
  clicked?: boolean;
}

/** 卡片视图模型：一件物品 + 符合过滤的挂单行 */
export interface DealCard {
  item: DealsItem;
  itemId: number;
  itemName: string;
  image: string | null;
  profileId: ProfileId;
  profileText: string;
  base: number | null;
  baseLabel: string;
  /** 配置 A 基准出处国家（白名单取高胜出地），UI 标国家 + 飞行分钟 */
  baseCountry: string | null;
  /** 配置 A 基准出处店名（胜出国家里给最高价的那家店）；配置 B / 未知 → null */
  baseShop: string | null;
  marketPrice: number | null;
  bazaarAverage: number | null;
  totalCount: number | null;
  /** 三价头（卡片头部参考价） */
  npcPrice: number | null;
  rows: DealRow[];          // 符合展示门槛的卖家组，按利润点位降序
  /** 原始挂单行（抽屉明细用，未过滤） */
  listings: DealListing[];
  invalid: boolean;
  baselinePending: boolean; // 冷启动基线轮未完成
}

export const useDealsStore = defineStore('deals', () => {
  const items = ref<DealsItem[]>([]);
  const events = ref<DealsEvent[]>([]);
  // 用默认值兜底而非空对象：首帧渲染（init 未完成）时 ProfileCard/模板即可安全读取；
  // 否则 DB 打开慢/被挡（如旧 SW 持连接阻塞升级）时首帧 TypeError → 页面永久空白
  const settings = reactive<DealsSettings>(structuredClone(DEFAULT_SETTINGS));
  const stats = ref<DealsStats | null>(null);
  const snapshots = ref<Record<number, ListingsSnapshot>>({});
  /** 点过 bazaar 的卖家置灰记录（sellerId → 点击时刻 + 基线，D26） */
  const clickedMarks = reactive<SellerClickMarks>({});
  const loading = ref(false);
  const error = ref<string | null>(null);
  const isLeader = ref(false);
  /** 扫货是否已暂停（需求 D24）：暂停 = 释放扫描权、零请求零唤醒；本机态，不随配置同步 */
  const paused = ref(false);
  const now = ref(Date.now());
  const refreshing = ref(false);
  const catalogReady = ref(false);

  // 列表视图筛选/排序（D20）与页内配置条状态
  const viewMode = computed(() => settings.viewMode ?? 'card');
  const listFilter = ref<'all' | 'A' | 'B' | 'new'>('all');
  const listSort = ref<'new' | 'profit'>('new');
  const cfgbarOpen = ref(false);
  const modalOpen = ref(false);
  const modalTab = ref<'pool' | 'filter' | 'notify'>('pool');
  const drawerItemId = ref<number | null>(null);
  const staleMs = computed(() => settings.staleMs ?? 600_000);
  const soldKeepMs = 5 * 60_000;                    // O4：已售灰显 5 分钟后移除

  let watchTimer: ReturnType<typeof setInterval> | undefined;
  let kickTimer: ReturnType<typeof setTimeout> | undefined;
  let nowTimer: ReturnType<typeof setInterval> | undefined;   // 1s 心跳：now 走动 + 状态行用量
  let syncTimer: ReturnType<typeof setTimeout> | undefined;   // UI 同步消息防抖
  let liveBusy = false;
  let aliveWanted = false;            // 排队等锁期间 dispose 的话，拿到手立刻放手
  let releaseAlive: (() => void) | null = null;
  let generation = 0;                 // init/dispose 竞态代次：await 回来发现本代已作废就立刻收手
  let seenRound = -1;                 // 已渲染过的扫描批次
  let scanning = false;               // 一批可能跑好几秒，别叠出第二批

  const onKick = (msg: unknown) => {
    if ((msg as { type?: string } | null)?.type === DEALS_SCAN_KICK && isLeader.value) void scanNow();
  };

  /** 快照落库后的即时同步（通知先于列表的修复）：收到即 reload，300ms 防抖合并一轮多物品的连发 */
  const onUiSync = (msg: unknown) => {
    if ((msg as { type?: string } | null)?.type !== DEALS_UI_SYNC) return;
    if (syncTimer) return;
    syncTimer = setTimeout(() => { syncTimer = undefined; void reload(); }, 300);
  };

  /** 隐藏 → 可见：补一拍（scheduleKick 会按新的可见状态选 setTimeout 精确节拍） */
  const onVisibility = () => {
    if ((globalThis as { document?: { visibilityState?: string } }).document?.visibilityState === 'visible' && isLeader.value) {
      void scanNow();
    }
  };

  /* ── 点过卖家置灰（D26） ── */
  function persistClickMarks(): void {
    try {
      void CLICKED_SELLERS_STORE.set(JSON.stringify(clickedMarks)).catch(() => { /* 本机缓存，写失败下次点击再写 */ });
    } catch { /* ignore */ }
  }

  /** 启动时读回本机点击记录（只读回有效条目；已解除/过期的由 reload 后的 settle 清掉） */
  async function loadClickMarks(): Promise<void> {
    try {
      const raw = await CLICKED_SELLERS_STORE.get();
      if (!raw) return;
      const parsed = JSON.parse(raw) as SellerClickMarks;
      if (!parsed || typeof parsed !== 'object') return;
      const settled = settleClickMarks(parsed, snapshots.value, Date.now());
      for (const k of Object.keys(clickedMarks)) delete clickedMarks[k];
      Object.assign(clickedMarks, settled);
      if (Object.keys(settled).length !== Object.keys(parsed).length) persistClickMarks();
    } catch (e) {
      log.warn('点过卖家记录读取失败，按空处理', e);
    }
  }

  /** 用户点卖家名（去 bazaar）：记录点击时刻与当前挂单基线，整页该卖家行置灰 */
  function markSellerClicked(sellerId: number | null | undefined): void {
    if (sellerId == null || sellerId <= 0) return;
    const at = Date.now();
    clickedMarks[String(sellerId)] = { clickedAt: at, baseline: sellerBaseline(snapshots.value, sellerId) };
    // 顺手清掉已解除/过期的旧记录
    const settled = settleClickMarks(clickedMarks, snapshots.value, at);
    for (const k of Object.keys(clickedMarks)) {
      if (!(k in settled)) delete clickedMarks[k];
    }
    persistClickMarks();
  }

  /** reload 后结算：满 1 分钟且已露出新挂单的记录使命完成，从持久化里删掉（避免新挂单消失后又灰回去） */
  function settleClickMarksAfterReload(): void {
    const settled = settleClickMarks(clickedMarks, snapshots.value, Date.now());
    let changed = false;
    for (const k of Object.keys(clickedMarks)) {
      if (!(k in settled)) { delete clickedMarks[k]; changed = true; }
    }
    if (changed) persistClickMarks();
  }

  /** 当前置灰的卖家集合（每秒随 now 推进，1 分钟到点自动重新评估） */
  const greyedSellers = computed<Set<number>>(() => {
    const out = new Set<number>();
    const nowMs = now.value;
    for (const [key, mark] of Object.entries(clickedMarks)) {
      const sellerId = Number(key);
      if (!Number.isFinite(sellerId) || sellerId <= 0) continue;
      const newAt = sellerNewStockAt(snapshots.value, sellerId, mark.baseline ?? []);
      if (isSellerGreyed(mark, nowMs, newAt)) out.add(sellerId);
    }
    return out;
  });

  async function init() {
    const gen = ++generation;
    // 设置读失败不阻断后续 reload——让 reload 自身的 try/catch 走到错误横幅，而不是静默卡在骨架
    try {
      const loaded = await loadSettings();
      if (gen !== generation) return;
      Object.assign(settings, loaded);
    } catch (e) {
      log.warn('扫货设置读取失败，先按默认值渲染', e);
    }
    if (gen !== generation) return;
    await loadClickMarks();
    if (gen !== generation) return;
    await reload();
    if (gen !== generation) return;
    try {
      await loadCatalog();
      if (gen !== generation) return;
      catalogReady.value = true;
    } catch (e) {
      log.warn('物品目录加载失败（名称/图片退化）', e);
    }
    if (gen !== generation) return;
    // 运行态（本机）：已暂停则不抢扫描权（否则一打开页面就扫一拍），但要保留心跳让页面同步别的设备的结果
    try {
      const rs = await getSetting<{ paused?: boolean }>(RUN_STATE_KEY);
      if (gen !== generation) return;
      paused.value = rs?.paused === true;
    } catch (e) {
      log.warn('扫货运行态读取失败，按运行中处理', e);
    }
    if (gen !== generation) return;
    // 「N秒前」要实时走动：now 与状态行用量共用一个 1s 心跳（原 now 10s 一跳，时点显示会冻结在旧值）
    nowTimer = setInterval(() => { now.value = Date.now(); void refreshLiveStats(); }, 1_000);
    chromeApi()?.runtime?.onMessage?.addListener(onKick);
    chromeApi()?.runtime?.onMessage?.addListener(onUiSync);
    watchTimer = setInterval(() => { void maybeReload(); }, UI_WATCH_MS);
    // 从隐藏切回可见：隐藏期间走的闹钟有 30s 粒度下限，切回瞬间补一拍并恢复 setTimeout 精确节拍
    const doc = (globalThis as { document?: Document }).document;
    doc?.addEventListener?.('visibilitychange', onVisibility);
    if (!paused.value) acquireAlive();
    else void publishStats();
  }

  function dispose() {
    generation++;                       // 在途 init 的每个 await 后都会看到代次变化并退出
    (globalThis as { document?: Document }).document?.removeEventListener?.('visibilitychange', onVisibility);
    if (watchTimer) clearInterval(watchTimer);
    if (kickTimer) clearTimeout(kickTimer);
    if (nowTimer) clearInterval(nowTimer);
    if (syncTimer) clearTimeout(syncTimer);
    watchTimer = kickTimer = nowTimer = syncTimer = undefined;
    chromeApi()?.runtime?.onMessage?.removeListener?.(onKick);
    chromeApi()?.runtime?.onMessage?.removeListener?.(onUiSync);
    void chromeApi()?.alarms?.clear(DEALS_SCAN_ALARM);
    aliveWanted = false;
    isLeader.value = false;
    releaseAlive?.();
    releaseAlive = null;
  }

  /**
   * 暂停 / 启动扫货（需求 D24）。
   * 暂停 = 释放扫描权（连存活锁一起放开）→ 后台一次性闹钟发现没人持锁即清空，零请求零唤醒；
   * 心跳（maybeReload / nowTimer）保留，别的页面/设备出的结果照样实时同步。
   * 启动 = 重新抢锁并 scheduleKick(0)，立即扫一拍。
   */
  async function setPaused(next: boolean): Promise<void> {
    if (paused.value === next) return;
    paused.value = next;
    try { await setSetting(RUN_STATE_KEY, { paused: next }); }
    catch (e) { log.warn('保存暂停状态失败', e); }
    if (next) {
      aliveWanted = false;
      isLeader.value = false;
      if (kickTimer) { clearTimeout(kickTimer); kickTimer = undefined; }
      void chromeApi()?.alarms?.clear(DEALS_SCAN_ALARM);
      releaseAlive?.();
      releaseAlive = null;
    } else {
      acquireAlive();
    }
    void publishStats();
    void reload();
    toast(next ? '已暂停扫货（零请求）' : '已启动扫货');
  }

  /** 页面开着即持锁并成为唯一扫描者；可见与否不影响。锁释放 = 页面关闭 = 后台零请求。 */
  function acquireAlive() {
    if (aliveWanted) return;
    aliveWanted = true;
    const locks = webLocks();
    if (!locks?.request) {
      isLeader.value = true;
      scheduleKick(0);
      return;
    }
    void locks.request(DEALS_ALIVE_LOCK, async () => {
      if (!aliveWanted) return;
      isLeader.value = true;
      scheduleKick(0);
      await new Promise<void>((resolve) => { releaseAlive = resolve; });
    });
  }

  /**
   * 一次性唤醒。页面可见 → setTimeout 精确节拍（并清掉遗留闹钟防双拍）；
   * 隐藏/失焦 → chrome.alarms（隐藏页的链式 timer 会被 Chrome 节流到约 1 次/分钟，必须走闹钟）。
   * ⚠️ Chrome 120+ 闹钟粒度下限 30 秒（此前 60 秒）：目标间隔 < 30s 且页面隐藏时实际节拍会变慢——
   * 平台约束，不是配置失效；盯着页面看时走 setTimeout，15s 配置照常生效。
   * 原实现无条件走闹钟（旧注释误称「下限 1 秒」），导致 15s 配置实际按 30s/60s 跑。
   */
  function scheduleKick(delayMs: number) {
    if (!aliveWanted || !isLeader.value || paused.value) return;
    if (kickTimer) { clearTimeout(kickTimer); kickTimer = undefined; }
    // v0.20：不再在这里垫 1s 下限——429 恢复要精确到「闸门放行时刻」。
    // 防忙等下限已上移到 scanNow 的无阻塞分支（nextKickWaitMs 的 busyFloorMs）；
    // scheduleKick(0) 的立即唤醒场景（acquireAlive / updateSettings / 恢复对齐）保持零延迟。
    const wait = Math.max(0, delayMs);
    const visible = (globalThis as { document?: { visibilityState?: string } }).document?.visibilityState === 'visible';
    const alarms = chromeApi()?.alarms;
    if (visible) {
      void alarms?.clear?.(DEALS_SCAN_ALARM);   // 遗留闹钟会多打一拍；dueItemIds 会让它变 no-op，但清掉更干净
      kickTimer = setTimeout(() => { void scanNow(); }, wait);
      return;
    }
    if (alarms?.create) {
      void alarms.create(DEALS_SCAN_ALARM, { when: Date.now() + wait });
      return;
    }
    kickTimer = setTimeout(() => { void scanNow(); }, wait);
  }

  /** 非扫描页也要看到最新数据：只比对 round，不发任何请求 */
  async function maybeReload() {
    try {
      const meta = await loadMeta();
      if (meta.round !== seenRound) await reload();
    } catch (e) {
      log.warn('页面观察异常', e);
    }
  }

  /** 一批到期扫描：最后再排下一拍，周期不会被扫描耗时吃掉 */
  async function scanNow(force = false) {
    if (paused.value || !isLeader.value || scanning) return;
    scanning = true;
    const started = Date.now();
    let intervalMs = settings.targetInterval * 1000;
    try {
      const [s, meta, pool, usage] = await Promise.all([loadSettings(), loadMeta(), listItems(), bucketUsage()]);
      const valid = pool.filter((i) => !i.invalid);
      // 基准矩阵：价格池新鲜源优先，失败回落内置物品表（catalog 静态快照）
      const fresh = await loadFreshSellBasis();
      const built = buildCatalogBasis(valid.map((i) => i.itemId));
      const basis: SellBasis | null = basisHasData(fresh) ? fresh : (basisHasData(built) ? built : null);
      // 特殊折价专用基准（全地点最高回收价含 vendor）：只服务 discountVsBase 规则
      const recycleBest = await loadRecycleBest();
      const wl = s.recoveryCountries;
      // 配置 A 准入（admitA 单一实现：白名单无国回收跳过，特殊价值过滤物品放行；配置 B 不受影响）
      const active = basis ? valid.filter((i) => admitA(i, basis, wl)) : valid;
      const plan = planFillerRate(active.length, s.targetInterval, usage.fillerCap, { hasKey: usage.hasKey });
      intervalMs = plan.effectiveInterval * 1000;
      const targets = force
        ? active.map((i) => i.itemId)
        : dueItemIds(active.map((i) => i.itemId), meta.lastScannedAt ?? {}, Date.now(), intervalMs);
      if (targets.length) {
        await runDealsTick({ fromPage: true, targets, basis: basis ?? undefined, recycleBest });
        // v0.20：UI 刷新不阻塞调度。reload 遍历物品/事件写库约 1–3s，原来 await 它导致
        // finally 计算恢复点时挂起已被吃掉——倒计时归零后仍要等数秒的根因之一。
        // 不 await 安全：reload 内部先读 meta 固定 seenRound（v0.13），5s 心跳会补齐竞态；
        // 本轮数据已由 runDealsTick 写入 IndexedDB，reload 早晚读都能拿到。
        void reload();
      }
    } catch (e) {
      log.warn('页面扫描异常', e);
    } finally {
      scanning = false;
      // v0.20：闸门放行时刻就是调度源——阻塞时直接替换周期等待（无缓冲、无 1s 下限），
      // 无阻塞时才按周期排并加防忙等下限（elapsed > interval 时避免 setTimeout(0) 空转）。
      const intervalWait = intervalMs - (Date.now() - started);
      let waitMs: number;
      try {
        const resumeWait = await nextResumeWaitMs();
        waitMs = nextKickWaitMs(intervalWait, resumeWait, KICK_FALLBACK_MS);
      } catch {
        waitMs = Math.max(KICK_FALLBACK_MS, intervalWait);
      }
      scheduleKick(waitMs);
    }
  }

  async function reload() {
    loading.value = true;
    try {
      // 必须先读 meta 再读 items/events，并把 seenRound 固定在本次读取之前的轮次：
      // 原来先读数据后读 meta，若后台/别的页面在两次读之间跑完一轮，会拿到旧数据 + 新轮次，
      // seenRound 记成新轮后 5s 心跳再也检测不到变化（通知弹了、流水却一直缺那条）。
      // 现在若读取期间有轮次推进，seenRound 仍是旧值，下一拍必然再 reload 一次补齐。
      const meta = await loadMeta();
      items.value = await listItems();
      events.value = await listEvents(200);
      snapshots.value = meta.listings;
      settleClickMarksAfterReload();
      seenRound = meta.round;
      stats.value = await publishStats();
      error.value = null;
    } catch (e) {
      error.value = apiErrorText(e);
    } finally {
      loading.value = false;
    }
  }

  /** 每秒刷新状态行的用量与 429 倒计时；只读本地桶状态和 meta，不发请求、不重算整份 stats */
  async function refreshLiveStats() {
    if (!stats.value || liveBusy) return;
    liveBusy = true;
    try {
      stats.value = await liveStats(stats.value);
    } catch {
      // 本地状态读失败就保留上一拍的值，下一秒再试，别刷日志
    } finally {
      liveBusy = false;
    }
  }

  /* ── 视图模型 ── */
  const baseLabelOf = (profileId: ProfileId, subBase: string | null): string =>
    profileId === 'A' ? 'NPC' : subBase === 'bazaar_average' ? 'AVG' : 'MRKT';

  /** 特殊规则描述（展示用）：与通知共用 specialRuleText 单一实现 */
  const specialTextOf = (item: DealsItem, snap: ListingsSnapshot | undefined): string =>
    specialRuleText(item.special, {
      base: snap?.specialBase ?? null,
      country: snap?.specialBaseCountry ?? null,
      shop: snap?.specialBaseShop ?? null,
    });

  const cards = computed<DealCard[]>(() => {
    const out: DealCard[] = [];
    const greyed = greyedSellers.value;
    for (const item of items.value) {
      const snap = snapshots.value[item.itemId];
      const t = effectiveThresholds(item, settings);
      const info = catalogItemImage(item.itemId);
      const rows: DealRow[] = [];
      // sold.out 后灰显保留 5 分钟：从事件流取该物品最近的 sold.out 卖家
      const soldRecently = new Map<number, number>();
      for (const e of events.value) {
        if (e.itemId === item.itemId && e.type === 'sold.out' && e.sellerId && now.value - e.at < soldKeepMs) {
          soldRecently.set(e.sellerId, e.at);
        }
      }
      if (snap) {
        for (const g of groupBySeller(snap.listings)) {
          const ev = evaluateGroup(g.metrics, snap.base, t, snap.specialBase ?? null);
          if (!ev.shown) continue;
          const soldAt = g.sellerId != null ? soldRecently.get(g.sellerId) : undefined;
          rows.push({
            sellerId: g.sellerId, sellerName: g.sellerName ?? `#${g.sellerId ?? '?'}`,
            qty: ev.qty, price: g.metrics.minPrice, cost: g.metrics.cost, rowCount: g.metrics.rows,
            checkedAt: g.checkedAt, firstSeenAt: groupFirstSeen(g.rows, g.checkedAt),
            profit: ev.profit, pct: ev.pct,
            shown: ev.shown, notifyLevel: ev.notify,
            specialHit: ev.specialHit, specialText: specialTextOf(item, snap),
            stale: now.value - g.oldestCheckedAt * 1000 > staleMs.value,
            sold: soldAt != null,
            clicked: g.sellerId != null && greyed.has(g.sellerId),
          });
        }
      }
      rows.sort((a, b) => b.pct - a.pct);
      const sell = catalogItemSellPrice(item.itemId);
      out.push({
        item, itemId: item.itemId,
        itemName: catalogItemName(item.itemId) ?? `物品 ${item.itemId}`,
        image: info,
        profileId: item.profileId,
        profileText: profileLabel(item.profileId),
        base: snap?.base ?? null,
        baseLabel: baseLabelOf(item.profileId, snap?.baseSource ?? null),
        baseCountry: snap?.baseCountry ?? null,
        baseShop: snap?.baseShop ?? null,
        marketPrice: snap?.marketPrice ?? null,
        bazaarAverage: snap?.bazaarAverage ?? null,
        totalCount: snap?.totalCount ?? null,
        npcPrice: sell,
        rows,
        listings: snap?.listings ?? [],
        invalid: !!item.invalid,
        baselinePending: !snap,
      });
    }
    return out;
  });

  /** 命中物品数（有展示级卖家组的卡片） */
  const hitCards = computed(() => cards.value.filter((c) => !c.invalid && c.rows.length > 0));
  const hitCount = computed(() => hitCards.value.reduce((n, c) => n + c.rows.length, 0));

  /** 列表视图（新买点流）：命中卖家组扁平化，只保留最近 20 条——一次性展示数据，超出的不留。
   *  「最近」按首次扫到时刻（firstSeenAt）排，不能按每轮刷新的 checkedAt，否则老机会反复被顶到第一位。 */
  const listRows = computed(() => {
    const rows: Array<DealRow & { card: DealCard }> = [];
    for (const c of cards.value) {
      if (c.invalid) continue;
      for (const r of c.rows) rows.push({ ...r, card: c });
    }
    const filtered = rows.filter((r) => {
      if (listFilter.value === 'A' && r.card.profileId !== 'A') return false;
      if (listFilter.value === 'B' && r.card.profileId !== 'B') return false;
      if (listFilter.value === 'new' && !isNewRow(r)) return false;
      return true;
    });
    filtered.sort((a, b) => listSort.value === 'profit'
      ? b.pct - a.pct
      : b.firstSeenAt - a.firstSeenAt);
    // 只保留前 N 条（默认「最新优先」= 最近 20 个命中）；超出的直接从列表数据里丢弃，不做缓存
    return filtered.slice(0, LIST_VIEW_LIMIT);
  });

  const isNewRow = (r: DealRow & { card: DealCard }): boolean => {
    // 新卖家 = 事件流里该卖家最近的 alert.new（24h 内）
    return events.value.some((e) => e.itemId === r.card.itemId && e.sellerId === r.sellerId
      && (e.type === 'alert.new') && now.value - e.at < 24 * 3_600_000);
  };

  /** 流水（事件流展示，按时间降序，只留最近 30 条；库里另有 1000 条 / 30 天留存） */
  const recentEvents = computed(() => events.value.slice(0, 30));

  /** 免打扰错过横幅（D18） */
  const suppressedBanner = computed(() => (stats.value?.suppressedCount ?? 0) > 0);

  /* ── 物品池操作（F3） ── */
  const allItems = () => getCatalog()?.allItems() ?? [];
  const suggestProfile = (sellPrice: number | null, fallback: ProfileId): ProfileId =>
    sellPrice != null ? 'A' : fallback;
  const newItem = (id: number, profileId: ProfileId): DealsItem => ({
    itemId: id,
    profileId,
    notify: 'inherit',
    ovOn: false,
    ignoredSellers: [],
    addedAt: Date.now(),
  });

  async function addItemFromCatalog(id: number): Promise<boolean> {
    if (items.value.some((i) => i.itemId === id)) { toast('已在池中'); return false; }
    const sell = catalogItemSellPrice(id);
    const profileId = suggestProfile(sell, settings.defaultProfile);
    const n = await addItems([newItem(id, profileId)]);
    if (n > 0) { await reload(); toast(`${catalogItemName(id) ?? id} 已入池（配置 ${profileId}${profileId === 'A' && sell == null ? '，基准待补' : ''}）`); }
    else toast('添加失败');
    return n > 0;
  }

  async function addBulkIds(raw: string): Promise<void> {
    const parts = raw.split(/[\s,;，；\n]+/).filter(Boolean);
    if (!parts.length) { toast('先粘贴物品 ID'); return; }
    let ok = 0, dup = 0;
    const bad: string[] = [];
    const batch: DealsItem[] = [];
    for (const p of parts) {
      if (!/^\d+$/.test(p)) { bad.push(p); continue; }
      const id = Number(p);
      if (items.value.some((i) => i.itemId === id) || batch.some((i) => i.itemId === id)) { dup++; continue; }
      if (!catalogItemName(id)) { bad.push(p); continue; }        // 内置物品表校验存在性（无效 ID 列出并跳过）
      batch.push(newItem(id, suggestProfile(catalogItemSellPrice(id), settings.defaultProfile)));
      ok++;
    }
    if (batch.length) await addItems(batch);
    await reload();
    toast(`批量添加：成功 ${ok} · 重复 ${dup}${bad.length ? ` · 无效 ID：${bad.slice(0, 8).join('、')}` : ''}`);
  }

  async function addCategory(type: string): Promise<void> {
    const all = allItems().filter((i) => i.type === type);
    const batch: DealsItem[] = [];
    for (const c of all) {
      if (items.value.some((i) => i.itemId === c.id)) continue;
      batch.push(newItem(c.id, suggestProfile(c.sellPrice, settings.defaultProfile)));
    }
    if (!batch.length) { toast('该分类下没有可加入的物品'); return; }
    await addItems(batch);
    await reload();
    toast(`从分类「${type}」加入 ${batch.length} 件`);
  }

  async function patchItem(itemId: number, fn: (i: DealsItem) => DealsItem): Promise<void> {
    const item = items.value.find((i) => i.itemId === itemId);
    if (!item) return;
    const next = JSON.parse(JSON.stringify(fn(item))) as DealsItem;
    await saveItem(next);
    const i = items.value.findIndex((x) => x.itemId === itemId);
    if (i >= 0) items.value[i] = next;
  }

  /** 切换归属配置：清空该物品去重记录（F4 #3） */
  async function setProfile(itemId: number, profileId: ProfileId): Promise<void> {
    await patchItem(itemId, (i) => ({ ...i, profileId }));
    await resetSeenForItem(itemId);
    await reload();
    toast(`归属 → 配置 ${profileId}（已清空该物品的去重记录）`);
  }

  async function setNotifyMode(itemId: number, notify: NotifyMode): Promise<void> {
    await patchItem(itemId, (i) => ({ ...i, notify }));
  }

  async function setOverride(itemId: number, on: boolean): Promise<void> {
    await patchItem(itemId, (i) => {
      if (on) {
        const t = effectiveThresholds(i, settings);
        return { ...i, ovOn: true, ov: { showAmt: t.showAmt, showPct: t.showPct, notifyAmt: t.notifyAmt, notifyPct: t.notifyPct, qtyMin: t.qtyMin } };
      }
      return { ...i, ovOn: false, ov: undefined };
    });
  }

  async function patchOverride(itemId: number, key: keyof NonNullable<DealsItem['ov']>, value: number): Promise<void> {
    await patchItem(itemId, (i) => (i.ov ? { ...i, ov: { ...i.ov, [key]: Math.max(0, value) } } : i));
  }

  /** 特殊价值过滤：切换模式（off = 关闭）；模式变化保留数值，首次启用默认值 0 + 通知开 */
  async function setSpecialMode(itemId: number, mode: 'off' | 'priceBelow' | 'discountVsBase'): Promise<void> {
    await patchItem(itemId, (i) => {
      if (mode === 'off') return { ...i, special: null };
      if (i.special && i.special.mode === mode) return i;
      return { ...i, special: { mode, value: i.special?.value ?? 0, notify: i.special?.notify ?? true } };
    });
  }

  /** 特殊价值过滤：改数值 / 通知开关 */
  async function patchSpecial(itemId: number, patch: Partial<NonNullable<DealsItem['special']>>): Promise<void> {
    await patchItem(itemId, (i) => {
      if (!i.special) return i;
      const value = patch.value != null ? Math.max(0, patch.value) : i.special.value;
      return { ...i, special: { ...i.special, ...patch, value } };
    });
  }

  async function del(itemId: number): Promise<void> {
    await removeItem(itemId);
    await reload();
    toast('已移出监控池');
  }

  async function clearPool(): Promise<void> {
    const n = await clearItems();
    await reload();
    toast(n ? `已清空物品池（移除 ${n} 件）` : '物品池本来就是空的');
  }

  /** 404 失效物品复活（O7：物品池手动复活入口） */
  async function revive(itemId: number): Promise<void> {
    await patchItem(itemId, (i) => ({ ...i, invalid: false, invalidAt: undefined }));
    await reload();
    toast('已复活，下一轮恢复监控');
  }

  /** 屏蔽卖家（D19：持久，物品 × 卖家） */
  async function ignoreSeller(itemId: number, sellerId: number, sellerName: string): Promise<void> {
    await patchItem(itemId, (i) => ({ ...i, ignoredSellers: [...i.ignoredSellers, sellerId] }));
    await resetSeenForItem(itemId, sellerId);           // 只清该卖家：整件清空会让其他卖家被当冷启动基线漏报一次
    await reload();
    toast(`已持久屏蔽 ${sellerName}（该物品 × 该卖家）`);
  }

  /* ── 设置 ── */
  async function updateSettings(patch: Partial<DealsSettings>): Promise<void> {
    const countriesChanged = 'recoveryCountries' in patch
      && JSON.stringify(patch.recoveryCountries) !== JSON.stringify(settings.recoveryCountries);
    Object.assign(settings, patch);
    await saveSettings(JSON.parse(JSON.stringify(settings)) as DealsSettings);
    if (countriesChanged) {
      // 配置 A 基准随白名单变 → 清掉 A 物品去重记录，避免旧 lastPrice 误判（与 F4 #3 切换归属同理）
      for (const it of items.value) {
        if (it.profileId === 'A') await resetSeenForItem(it.itemId);
      }
      await reload();
    }
    if ('targetInterval' in patch || 'interval' in patch || 'enabled' in patch || countriesChanged) {
      void publishStats();
      if (isLeader.value && !paused.value) scheduleKick(0);   // 目标间隔/白名单变了，下一拍立刻按新口径重排
    }
  }

  async function updateProfile(profileId: ProfileId, patch: Partial<DealsSettings['profiles']['A']>): Promise<void> {
    const next = { ...settings.profiles[profileId], ...patch };
    Object.assign(settings.profiles[profileId], next);
    await saveSettings(JSON.parse(JSON.stringify(settings)) as DealsSettings);
    void publishStats();
  }

  async function setViewMode(mode: 'card' | 'list'): Promise<void> {
    await updateSettings({ viewMode: mode });
  }

  /* ── 刷新 / 横幅 ── */
  async function refresh(): Promise<void> {
    if (paused.value) { toast('已暂停，先点「启动」再刷新'); return; }
    refreshing.value = true;
    try {
      if (!isLeader.value) { await reload(); toast('当前页面不是扫描者，已重新拉取最新数据'); return; }
      await scanNow(true);
      toast('已强制扫描全池');
    } catch (e) {
      toast(`刷新失败：${apiErrorText(e)}`);
    } finally {
      refreshing.value = false;
    }
  }

  async function dismissSuppressed(): Promise<void> {
    await markSuppressedSeen();
    await reload();
  }

  return {
    items, events, settings, stats, snapshots, loading, error, isLeader, paused, now, refreshing, catalogReady,
    viewMode, listFilter, listSort, cfgbarOpen, modalOpen, modalTab, drawerItemId,
    cards, hitCards, hitCount, listRows, recentEvents, suppressedBanner,
    init, dispose, reload, addItemFromCatalog, addBulkIds, addCategory, del, clearPool, setProfile, setNotifyMode,
    setOverride, patchOverride, setSpecialMode, patchSpecial, revive, ignoreSeller, updateSettings, updateProfile, setViewMode,
    refresh, dismissSuppressed, suggestProfile, setPaused, markSellerClicked,
  };
});
