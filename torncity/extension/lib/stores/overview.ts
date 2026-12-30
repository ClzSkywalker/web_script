// 总仪表盘页状态（docs/总仪表盘/需求文档.md §12.1 刷新策略，D9/D10/D15）
// 数据流：① 本地先渲染（快照/账本/finance，毫秒级）→ ② overview:live 缓存未命中才拉
// bars,cooldowns,status,travel 合并 selection（打开页面 1 条，60s 内重开 0 条）→ ③ 触发两个闸门
// （训练快照 / 当日日志，当日已命中则 0 条）。驻留不轮询（D9）：CD / 倒计时 / 飞行进度本地每秒走。
import { defineStore } from 'pinia';
import { computed, ref, watch } from 'vue';
import { API } from '../core/api';
import { defineCache } from '../core/cache';
import { CACHE_POLICIES } from '../core/cachePolicies';
import { DB, getSetting, setSetting } from '../core/db';
import { logger } from '../core/log';
import { ensureDailySnapshot, loadSnapshots, type TrainingSnapshot } from '../training';
import { resolveQuotes, type ItemQuote, type RawLogEntry } from '../economy';
import { ensureDay, isStale as isLogHubStale, readRange } from '../loghub';
import { getPointsUnitPrice } from '../economy/items';
import { loadCatalog } from '../catalog';
import { cachedCompanyData } from '../employees';
import { buildOverviewLocal, cdCycleLearn, type OverviewLocal } from '../app/overview';
import { isLivePrefillable, readSnapshot, reconcilePrefillLive, writeSnapshot } from '../app/firstPaint';
import { ALARM_LIVE_KEY, readAlarmLive } from '../app/alarm';
import { chromeApi } from '../core/chrome';
import type { AlarmLiveSnapshot } from '../core/alarm';
import { buildRows, type FinanceRecord } from '../finance';

const log = logger('overview');
const liveCache = defineCache<Record<string, unknown>>('overview:live', CACHE_POLICIES['overview:live']);

const num = (v: unknown): number => (Number.isFinite(Number(v)) ? Number(v) : 0);

// ── 实时条（合并 selection 的解析结果） ──

export interface LiveBar { cur: number; max: number; fullSec: number }

export interface LiveState {
  /** 拉取时刻 ms——所有剩余秒数以此刻为基准本地推演 */
  at: number;
  /** 官方 state 原文：Okay / Hospital / Jail / Traveling / Abroad / …（未知态原样展示）
   *  F2 实测（2026-12-06）：v1 无 status selection，状态在 profile 内平铺返回 status 子对象 */
  state: string;
  /** 住院 / 监狱结束时刻（秒；F2 实测字段名 = until） */
  stateUntilSec: number | null;
  /** 官方档位色（F2 实测：green/red/yellow/…） */
  color: string | null;
  description: string | null;
  /** 在飞信息（Traveling 时有值；Abroad = 人在国外，无剩余航程）
   *  实测修正（2026-12-07 在飞抓包，单/合并 selection 返回一致）：v1 travel 字段 =
   *  {destination, method, timestamp, departed, time_left}——**没有 arrival_at**；
   *  timestamp 即落地时刻（= server_time + time_left，实测 1796607311+2979=1796610290 吻合），
   *  departed = 出发时刻秒 → 进度条分母 = timestamp − departed 精确可得 */
  travel: { destination: string | null; timeLeftSec: number | null; arrivalSec: number | null; departedSec: number | null } | null;
  /** 三条 CD 剩余秒（拉取时刻基准）。F2 实测：周期非固定（drug 4.7h、booster 19.5h 随用量变），
   *  进度条分母用本地观测 maxSeen（store 持久化推算），无观测不画条 */
  cds: { medical: number; drug: number; booster: number };
  bars: { energy: LiveBar; nerve: LiveBar; happy: LiveBar };
  /** 接口返回时刻的服务器时间（秒），用于把 fulltime 锚定到绝对时点，不受本地时钟漂移与网络延迟影响 */
  serverTimeSec: number;
}
const bar = (v: Record<string, unknown> | undefined): LiveBar => ({
  cur: num(v?.current), max: num(v?.maximum), fullSec: num(v?.fulltime),
});

/** v1 合并 selection（bars,cooldowns,profile,travel）→ LiveState（各面缺失按空值退化，状态条整卡「—」由视图处理） */
function parseLive(j: Record<string, unknown> | null, at: number): LiveState | null {
  if (!j || typeof j !== 'object') return null;
  const st = (j.status ?? {}) as Record<string, unknown>;
  const tv = (j.travel ?? {}) as Record<string, unknown>;
  const cds = ((j.cooldowns ?? j) ?? {}) as Record<string, unknown>;
  // 落地时刻：官方字段名 = timestamp（= server_time + time_left）；arrival_at 不存在（2026-12-07 在飞实测），
  // 此前读 arrival_at 恒为 0 → 飞行进度条分支永不命中，状态卡落兜底显示 description 原文
  const arrival = num(tv.arrival_at) || num(tv.timestamp);
  const timeLeft = num(tv.time_left);
  return {
    at,
    state: st.state ? String(st.state) : '',
    stateUntilSec: num(st.state_until) > 0 ? num(st.state_until) : (num(st.until) > 0 ? num(st.until) : null),
    color: st.color ? String(st.color) : null,
    description: st.description ? String(st.description) : (st.details ? String(st.details) : null),
    travel: tv.destination || timeLeft > 0 || arrival > 0
      ? {
          destination: tv.destination ? String(tv.destination) : null,
          timeLeftSec: timeLeft > 0 ? timeLeft : null,
          arrivalSec: arrival > 0 ? arrival : null,
          departedSec: num(tv.departed) > 0 ? num(tv.departed) : null,
        }
      : null,
    cds: {
      medical: num(cds.medical),
      drug: num(cds.drug),
      booster: num(cds.booster),
    },
    // server_time 是官方响应顶层的 Unix 时间戳（秒），用于把 fulltime 锚定到绝对时点
    serverTimeSec: Number.isFinite(Number(j.server_time)) ? Math.floor(Number(j.server_time)) : 0,
    bars: {
      energy: bar(j.energy as Record<string, unknown> | undefined),
      nerve: bar(j.nerve as Record<string, unknown> | undefined),
      happy: bar(j.happy as Record<string, unknown> | undefined),
    },
  };
}

// ── 后台扫描实时快照（alarm.live）→ 实时条 ──

/** alarm.live 预填最大时效：提醒全关后快照停更，隔天打开不能拿几天前的 CD/能量预填（全显就绪/已满） */
const ALARM_LIVE_MAX_AGE_MS = 5 * 60_000;

/** 后台扫描实时快照 → 实时条（部分域：快照无 profile/status，state 只在「扫到在飞」时能给 Traveling）。
 *  at = 快照抓取时刻：bars/CD 剩余秒以它为基准由视图本地推演（与 loadLive 口径一致，不二次换算）；
 *  飞行用 arrivalSec 绝对时刻，不受基准影响。
 *  cds / bars 为 null = 该域从未扫过（对应提醒关闭）：不能拿零值冒充（0 会被显示成「就绪 / 已满」）。 */
function liveFromAlarmSnapshot(s: AlarmLiveSnapshot): Omit<LiveState, 'cds' | 'bars'> & {
  cds: LiveState['cds'] | null;
  bars: LiveState['bars'] | null;
} {
  const arrival = s.travel?.arrivalAt ?? null;
  const flying = !!(arrival && arrival > Date.now());
  const b = (x: { cur: number; max: number; fullSec: number }): LiveBar => ({ cur: x.cur, max: x.max, fullSec: x.fullSec });
  return {
    at: s.fetchedAt,
    state: flying ? 'Traveling' : '',
    stateUntilSec: null,
    color: null,
    description: null,
    travel: s.travel && arrival && arrival > Date.now()
      ? {
          destination: s.travel.destination,
          timeLeftSec: Math.max(0, Math.round((arrival - Date.now()) / 1000)),
          arrivalSec: Math.round(arrival / 1000),
          departedSec: null,
        }
      : null,
    cds: s.cds ? { medical: s.cds.medical, drug: s.cds.drug, booster: s.cds.booster } : null,
    serverTimeSec: s.serverTimeSec ?? 0,
    bars: s.bars ? { energy: b(s.bars.energy), nerve: b(s.bars.nerve), happy: b(s.bars.happy) } : null,
  };
}

/** 快照盖到 live：扫描快照不含 profile/status —— 状态文案/颜色保留旧值（真实 loadLive 到达后整体覆盖）。
 *  按域合并：快照只含最近扫到的域（对应提醒关闭的域为 null），缺域保留 prev 对应字段；
 *  没有 prev 且缺域 → 返回 null（不预填，等真实 loadLive）。 */
function mergeScanLive(prev: LiveState | null, s: AlarmLiveSnapshot): LiveState | null {
  const next = liveFromAlarmSnapshot(s);
  const cds = next.cds ?? prev?.cds ?? null;
  const bars = next.bars ?? prev?.bars ?? null;
  if (!cds || !bars) return null;
  if (!prev) return { ...next, cds, bars };
  return {
    ...next,
    cds,
    bars,
    state: next.state || prev.state,
    stateUntilSec: prev.stateUntilSec,
    color: prev.color,
    description: prev.description,
  };
}

/** 从当日日志行提取涉及估值的物品 id（crime 物品 / 使用 / 买卖 / 战利品等已知字段） */
function scanItemIds(entries: RawLogEntry[]): number[] {
  const ids = new Set<number>();
  const push = (v: unknown) => {
    const n = Number(v);
    if (Number.isFinite(n) && n > 0) ids.add(n);
  };
  for (const e of entries) {
    const d: Record<string, unknown> = e?.data ?? {};
    push(d.item); push(d.item2);
    for (const key of ['items_gained', 'items_added', 'items_removed', 'items', 'loot']) {
      const v = d[key];
      if (v && typeof v === 'object') {
        for (const [k, q] of Object.entries(v as Record<string, unknown>)) {
          if (/^\d+$/.test(k)) push(k);
          const inner = q as Record<string, unknown> | undefined;
          if (inner && typeof inner === 'object') push(inner.id ?? inner.item);
        }
      }
    }
  }
  return [...ids];
}

/** 当日公司利润分成（与经济模块 companyIncomeFor 同款口径：finance_daily 当日行 gross × 分成比例） */
function companyShareOf(rows: FinanceRecord[], day: string, config: { companyMode: string; proxySharePct: number | null }): number {
  if (config.companyMode === 'none') return 0;
  let gross = 0;
  for (const r of buildRows(rows || [])) if (r.date === day) gross += Number(r.profit) || 0;
  // proxySharePct 存的是 0~1 的小数（EconomyView 保存时 ÷100），与经济页 companyIncomeFor 直接相乘一致
  const share = config.companyMode === 'proxy' ? (config.proxySharePct ?? 0) : 1;
  return gross > 0 ? gross * share : 0;
}

export const useOverviewStore = defineStore('overview', () => {
  // ── 首屏快照（docs/总仪表盘/首屏快照-技术方案.md §4.3） ──
  // store 首次创建发生在视图 setup 期、早于首次渲染——所以在这里同步读快照，首帧就能拿到值。
  // 这是选 localStorage（同步 API）而不是 IndexedDB / chrome.storage 的唯一理由。
  const boot = readSnapshot();
  /** 预填的渲染模型：非 null 时盖住实时聚合，数据就绪后置 null 回落 */
  const localSnapshot = ref<OverviewLocal | null>(boot?.local ?? null);
  /** live 是否来自快照（真实数据到达即转 false） */
  const livePrefilled = ref(!!boot?.live && isLivePrefillable(boot.at));
  /** local 是否来自快照 */
  const localPrefilled = ref(boot?.local != null);
  /** 预填态：真实数据尚未到达。StatusStrip 据此降饱和，顶栏据此显示「同步中」 */
  const stale = computed(() => livePrefilled.value || localPrefilled.value);
  /** 本地读库是否完成：未完成且无快照时不渲染零值 KPI（否则会看到 $0 → 真值的跳变） */
  const localReady = ref(false);

  // ── 本地数据 ──
  const snaps = ref<TrainingSnapshot[]>([]);
  const entries = ref<RawLogEntry[]>([]);
  const quotes = ref<Map<number, ItemQuote>>(new Map());
  const pointsPrice = ref<number | null>(null);
  const financeRows = ref<FinanceRecord[]>([]);
  const profile = ref<Record<string, any> | null>(null);
  const econCfg = ref<{
    companyMode: 'director' | 'proxy' | 'none';
    proxySharePct: number | null;
    includeCasino: boolean;
    principalXids: number[];
    memoOverrides: Record<string, 'faction' | 'own'>;
    pointsPrice: number | null;
  }>({
    companyMode: 'director', proxySharePct: null,
    includeCasino: true, principalXids: [], memoOverrides: {}, pointsPrice: null,
  });

  // ── 实时条 ──
  // 有快照且未超过 12h → 先用清洗后的旧值渲染（状态卡不出现空态），真实数据到达后覆盖
  const live = ref<LiveState | null>(
    livePrefilled.value && boot?.live ? reconcilePrefillLive(boot.live) : null,
  );
  const liveError = ref<string | null>(null);
  const liveLoading = ref(false);
  /** CD 进度条分母（D15）：「本周期内观测到的最大剩余秒」。
   *  周期非固定（drug 随叠药变、medical 随药品种类变），官方接口只给剩余秒不给周期总长 → 分母只能本地观测学习。
   *  v0.23.22 修订（用户反馈「分母疑似 24h」）：旧实现是**历史单调最大**——历史上叠药冲到过 24h 级 CD 后，
   *  分母永远顶着 24h，之后正常的 6h 级周期进度条只爬到 ~27%，完全失真。改为**按周期学习**：
   *  剩余秒在同一周期内只会下降，一旦观测到回升（叠药 / 新周期开始）峰值从该观测值重新起算，
   *  分母永远不超过当前周期的真实量级；无观测（max=0）不画条。 */
  const cdMaxSeen = ref<Record<string, number>>({ medical: 0, drug: 0, booster: 0 });
  /** 上次观测的剩余秒（回升检测基准；null = 该 CD 还没有观测） */
  const cdLastRemain = ref<Record<string, number | null>>({ medical: null, drug: null, booster: null });

  // ── 后台扫描实时快照预填（alarm.live，SW 每 60s 刷新）──
  // 打开插件先吃后台扫描的最新快照（≤60s 旧），不再先闪上一次会话的旧首屏快照（用户 2026-12-30 报
  // 「打开后要拉数据才更新」）。比首屏快照旧（如提醒全关后快照停更）就不用；真实 loadLive 到达后转正。
  void (async () => {
    try {
      const snap = await readAlarmLive();
      const fresh = !!snap && Date.now() - snap.fetchedAt <= ALARM_LIVE_MAX_AGE_MS;
      if (snap && fresh && (!boot?.at || snap.fetchedAt > boot.at)) {
        const merged = mergeScanLive(live.value, snap);
        if (merged) {
          live.value = merged;
          livePrefilled.value = true;
        }
      }
    } catch { /* 非扩展环境：跳过 */ }
  })();

  // 驻留期间跟着后台扫描自动刷新实时条（D9「驻留不轮询」的补集：0 条弹出窗请求——SW 的扫描预算本来就在付）。
  // chromeApi 在 Node 单测环境返回 null，监听不挂，测试不受影响。
  {
    const storage = chromeApi()?.storage;
    if (storage?.onChanged) {
      storage.onChanged.addListener((changes, area) => {
        if (area !== 'local') return;
        const nv = (changes[ALARM_LIVE_KEY]?.newValue ?? null) as AlarmLiveSnapshot | null;
        if (!nv || typeof nv.fetchedAt !== 'number') return;
        const merged = mergeScanLive(live.value, nv);
        if (!merged) return;           // 缺域且无旧值：不拿零值冒充，等真实 loadLive
        live.value = merged;
        livePrefilled.value = false;   // 后台真数据：转正（顶栏「同步中」消失）
      });
    }
  }

  const loading = ref(false);
  const refreshing = ref(false);
  const error = ref<string | null>(null);
  const tickNow = ref(Date.now());
  /** 闸门补采完成标志（测试等终态用；UI 不消费） */
  const gatesDone = ref(false);
  let tickTimer: ReturnType<typeof setInterval> | undefined;

  // ── 当日 UTC 窗口（§2 主口径：UTC 自然日 0 点） ──
  const dayFrom = computed(() => Math.floor(new Date(tickNow.value).setUTCHours(0, 0, 0, 0) / 1000));
  const dayTo = computed(() => Math.floor(tickNow.value / 1000));

  /** 本地视图（快照差值 + 当日聚合 + 公司卡），随本地数据与 tick 变化 */
  const local = computed<OverviewLocal | null>(() => {
    // 预填优先：快照里就是上一次的渲染结果，直接盖住（读库完成后由 init 置 null 回落）
    if (localSnapshot.value) return localSnapshot.value;
    // 读库未完成且无快照：返回 null，让视图走骨架，而不是先渲染一排 $0 再跳变
    if (!localReady.value) return null;
    const cfg = econCfg.value;
    const day = new Date(tickNow.value).toISOString().slice(0, 10);
    return buildOverviewLocal({
      snaps: snaps.value,
      entries: entries.value,
      quotes: quotes.value,
      // 与经济页同源：用户配了点数单价就用配置值，否则用实时点数市价
      pointsPrice: cfg.pointsPrice ?? pointsPrice.value,
      financeRows: financeRows.value,
      profile: profile.value,
      companyIncome: companyShareOf(financeRows.value, day, cfg),
      from: dayFrom.value,
      to: dayTo.value,
      coveredAt: null,
      now: Math.floor(tickNow.value / 1000),
      // 解析口径透传（与经济页同一份配置）：缺了这几项，同一份日志在两张表上会算出不同的净额
      includeCasino: cfg.includeCasino,
      principalXids: cfg.principalXids,
      memoOverrides: cfg.memoOverrides,
      companyMode: cfg.companyMode,
    });
  });

  /** 账本覆盖到何时（新鲜度副标）：当日聚合的最大日志时刻，本地数据缺失回退 null */
  const coveredAt = computed(() => local.value?.income.coveredAt ?? null);

  /**
   * 账本新鲜度提示（D4=10min）。
   *
   * 2026-12-07 修正：此前用 `local.income.coveredAt`（**最后一条日志的时刻**）判断，
   * 但「没新日志」≠「断档」——在飞 / 睡觉 / 不操作时几小时没有日志是正常现象，
   * 告警会一直亮且点 ⟳ 也消不掉（补采没有新日志可抓，coveredAt 不变），用户以为刷新没反应。
   * 正确口径是 loghub 的 `coveredTo`（**已抓取覆盖到的时刻**），它直接由 ensureRange 更新，
   * 无缺口时刷新也会把覆盖末端推到当前时刻。tickNow 每秒变化驱动本 computed 重算。
   */
  const logStale = computed(() => {
    void tickNow.value;              // 依赖：每秒重算，告警能自己消失
    return isLogHubStale();
  });

  /** 在飞 / 在国外（D10 联动源）。
   *  2026-12-07 用户裁定：KPI 卡不再标「在飞暂停」（账号状态卡已显示飞行中，重复三遍是噪音），
   *  因此当前**视图层不消费**它；保留为领域状态判断（测试 `overview.store.test.ts` 的两个 travel
   *  用例以它为锚点），不要因为「看起来没人用」就删掉。 */
  const paused = computed(() => live.value?.state === 'Traveling' || live.value?.state === 'Abroad');

  // ── 本地加载（全部已有管道，零实时请求） ──
  async function loadLocal(): Promise<void> {
    const [s, rows] = await Promise.all([
      loadSnapshots(),
      (async () => {
        await DB.init();
        return DB.getAll<FinanceRecord>('finance_daily');
      })(),
    ]);
    snaps.value = s;
    financeRows.value = rows;
    await reloadDayLogs();
  }

  async function reloadDayLogs(): Promise<void> {
    const list: RawLogEntry[] = await readRange(dayFrom.value, dayTo.value);   // 日志公共模块统一读取（RawLogEntry 映射已收敛）
    entries.value = list;
    // 补缺失估值（econ:quote 缓存 6h，热缓存 0 请求）；Xan/Ecstasy/点数等常用物品也在内
    const missing = scanItemIds(list).filter((id) => !quotes.value.has(id));
    if (missing.length) {
      try {
        const got = await resolveQuotes(missing);
        if (got.size) quotes.value = new Map([...quotes.value, ...got]);
      } catch (e) {
        log.warn('物品估值补齐失败:', (e as Error).message);
      }
    }
  }

  async function loadProfile(): Promise<void> {
    try {
      const company = await cachedCompanyData(false);   // 24h 公共缓存：命中 0 请求
      profile.value = company?.profile ?? null;
    } catch (e) {
      log.warn('公司数据缓存读取失败:', (e as Error).message);
    }
  }

  async function loadPrices(): Promise<void> {
    try {
      // 固定信息表在 main.ts 里是**后置加载**的（不阻塞首帧），但点数单价要从里面查物品。
      // 不在这里等一下的话会拿到 null，而且 pointsPrice 是普通 ref——装载完成后不会自动重算，
      // 结果是整页物品估价静默退化。loadCatalog 幂等，就绪后这行几乎零成本。
      await loadCatalog();
      pointsPrice.value = await getPointsUnitPrice();
    } catch { pointsPrice.value = null; }
  }

  async function loadEconConfig(): Promise<void> {
    await DB.init();
    const rows = await DB.getAll<Record<string, unknown>>('econ_config');
    const main = rows.find((r) => r.kind === 'config' || (r.kind === undefined && r.id === 'main'));
    if (!main) return;
    const mode = main.companyMode;
    const pct = Number(main.proxySharePct);
    const pp = Number(main.pointsPrice);
    econCfg.value = {
      companyMode: mode === 'proxy' || mode === 'none' || mode === 'director' ? mode : 'director',
      proxySharePct: Number.isFinite(pct) ? pct : null,
      // 以下三项是「同一份日志解析成同一份账本」的前提，缺一项总仪表盘就会与经济页对不上
      includeCasino: main.includeCasino !== false,
      principalXids: Array.isArray(main.principalXids)
        ? main.principalXids.map(Number).filter((n) => Number.isFinite(n) && n > 0)
        : [],
      memoOverrides: main.memoOverrides && typeof main.memoOverrides === 'object'
        ? (main.memoOverrides as Record<string, 'faction' | 'own'>)
        : {},
      pointsPrice: main.pointsPrice != null && Number.isFinite(pp) && pp > 0 ? pp : null,
    };
  }

  /** CD 观测值恢复（D15 本周期峰值持久化，v0.23.24 起仅医疗使用——药品/增强剂分母 = 固定上限）。
   *  旧键 overview:cdMaxSeen 是历史单调最大（含 24h 级污染），弃用不迁移。 */
  async function loadCdMaxSeen(): Promise<void> {
    const saved = await getSetting<Record<string, { max: number; last: number | null }>>('overview:cdCycle');
    if (!saved || typeof saved !== 'object') return;
    const s = saved.medical;
    if (s && Number.isFinite(s.max)) {
      cdMaxSeen.value = { ...cdMaxSeen.value, medical: s.max };
      const lv = s.last;
      cdLastRemain.value = { ...cdLastRemain.value, medical: lv != null && Number.isFinite(lv) ? lv : null };
    }
  }

  // ── 闸门（当日已命中则 0 条） ──
  /** 单飞：保存的是 Promise 而不是 boolean——重入方要**等**正在跑的那一轮，
   *  不能像以前那样直接 return（init 把闸门 void 出去后用户马上点 ⟳，那一拍会被整个跳过，
   *  表现为「点了刷新没反应」）。 */
  let gatesPromise: Promise<void> | null = null;
  function runGates(): Promise<void> {
    if (gatesPromise) return gatesPromise;
    gatesPromise = (async () => {
      try {
        const snap = await ensureDailySnapshot(false);        // 每日至多 1 条
        if (snap === 'collected') snaps.value = await loadSnapshots();
        await loadEconConfig();
        // 当日日志缺口补采（§12.1 闸门）：走日志公共模块（docs/common/日志公共模块-技术方案.md），
        // coverage 增量 + 跨调用单飞 + 事件广播；抓过的区间不重抓，当日活跃账号通常 0–3 页
        try {
          const r = await ensureDay({ reason: 'page' });
          if (r.saved > 0) log.info(`当日日志补采 ${r.saved} 条 / ${r.pages} 页`);
          if (r.stopped) log.warn('当日日志补采未翻到底（页数上限），覆盖段不完整');
        } catch (e) {
          log.warn('当日日志补采失败:', (e as Error).message);
        }
        await reloadDayLogs();                                // 读库（含刚补采的行）
      } catch (e) {
        log.warn('闸门补采失败:', (e as Error).message);
      } finally {
        gatesDone.value = true;
      }
    })().finally(() => { gatesPromise = null; });
    return gatesPromise;
  }

  // ── 实时条（1 条合并 selection；60s 缓存内复用） ──
  async function loadLive(force: boolean): Promise<void> {
    liveLoading.value = true;
    try {
      const loader = async () => API.raw('user', 'bars,cooldowns,profile,travel') as Promise<Record<string, unknown>>;
      const hit = await liveCache.getOrLoad('live', loader, { force });
      const parsed = parseLive(hit.value, hit.ts);
      // 先撤「预填」标记再赋值：watch(live) 在赋值那一拍才会检查 stale，
      // 顺序反了会导致这次写入被 stale 保护吞掉（快照要等到下次数据变化才更新）
      livePrefilled.value = false;
      live.value = parsed;
      liveError.value = null;
      // CD 观测更新（D15 v0.23.24：药品/增强剂分母 = 固定上限 CD_CAP_SEC，无需本地学习；
      // 医疗上限随药品种类变化 → 仍按本周期峰值学习，规则在 lib/app/overview.ts cdCycleLearn——纯函数可测）
      if (parsed) {
        const next = cdCycleLearn({ max: cdMaxSeen.value.medical ?? 0, last: cdLastRemain.value.medical }, parsed.cds.medical);
        if (next.max !== cdMaxSeen.value.medical || next.last !== cdLastRemain.value.medical) {
          cdMaxSeen.value = { ...cdMaxSeen.value, medical: next.max };
          cdLastRemain.value = { ...cdLastRemain.value, medical: next.last };
          await setSetting('overview:cdCycle', { medical: { max: next.max, last: next.last } });
        }
      }
    } catch (e) {
      liveError.value = (e as Error).message;
      log.warn('实时状态条加载失败:', (e as Error).message);
    } finally {
      liveLoading.value = false;
    }
  }

  // ── tick：本地每秒走（CD 倒计时 / 飞行进度 / 条卡比例），页面隐藏时暂停走针 ──
  function startTick(): void {
    stopTick();
    tickTimer = setInterval(() => {
      if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return;
      tickNow.value = Date.now();
    }, 1000);
  }
  function stopTick(): void {
    if (tickTimer) clearInterval(tickTimer);
    tickTimer = undefined;
  }

  async function init(): Promise<void> {
    initialized = true;   // 只有真正进过总仪表盘的 store 才有资格写快照（见 canPersist）
    // 已读库过（全屏页从别的路由切回来）：不重读，只重启 tick 与实时条。
    // popup 每次都是新 store，走不到这个分支；这是全屏页的顺带优化。
    if (localReady.value) {
      tickNow.value = Date.now();
      startTick();
      void loadLive(false);
      return;
    }
    loading.value = true;
    error.value = null;
    try {
      tickNow.value = Date.now();
      await DB.init();   // 先建库：并行分支里的 getSetting / readLogs 都依赖它（否则竞态抛「IndexedDB 未初始化」）
      // 固定信息表在 main.ts 里后置加载（不阻塞首帧），但下面几个分支都要用它查物品名/官方价：
      // 估价缺名字会静默跳过、收入偏小，而且 pointsPrice / quotes 都是普通 ref，装载后不会自动重算。
      // 在这里统一等一次：mount 早就完成了，等它不影响首帧，只影响「真实数据替换快照」的时刻。
      await loadCatalog();
      await Promise.all([loadLocal(), loadProfile(), loadPrices(), loadEconConfig(), loadCdMaxSeen()]);
      // 数据就绪：撤掉预填，local 自动回落到实时聚合（一次替换，不是逐字段跳变）
      localSnapshot.value = null;
      localPrefilled.value = false;
      localReady.value = true;
      scheduleSave();   // 预填撤掉后补一次写；若 live 还没到，这次会被 stale 保护跳过，由 live 到达时再写
      void runGates().then(() => { /* 闸门补采完成后由 computed 自动刷新视图 */ });
      void loadLive(false);       // 缓存优先：60s 内重开页面 0 请求
      startTick();
    } catch (e) {
      error.value = (e as Error).message;
      log.warn('总仪表盘初始化失败:', (e as Error).message);
    } finally {
      loading.value = false;
      // 失败也要退出骨架（按零值渲染，与改动前一致）；成功路径上面已置 true，此处幂等
      localReady.value = true;
    }
  }

  /** 顶栏 ⟳：实时条强刷（1 条）+ 闸门 + 本地重读（用户显式操作） */
  async function refresh(): Promise<void> {
    refreshing.value = true;
    try {
      await Promise.all([loadLive(true), runGates()]);
      await loadLocal();
    } finally {
      refreshing.value = false;
    }
  }

  function onVisibility(): void {
    if (typeof document === 'undefined') return;
    if (document.visibilityState === 'visible') tickNow.value = Date.now();
  }

  // ── 快照写回（方案 §4.5） ──
  // 只 watch 数据源，**绝不 watch local / tickNow**：local 依赖 tickNow，每秒都变，
  // 那样会变成每秒一次同步 localStorage 写（主线程阻塞），比不做还糟。
  //
  // 两道闸门都不能省：
  // ① initialized —— App.vue 顶层无条件 useOverviewStore()，所以在任何页面（含设置页）都会
  //    创建本 store 并挂上 pagehide。没 init 过的 store 手里全是初始值，写回去等于用空数据
  //    覆盖掉好快照（实测踩到：seed 的快照被设置页卸载时冲掉）
  // ② stale —— 预填态写回会把 at 洗成现在，下次打开误以为数据很新
  let initialized = false;
  let saveTimer: ReturnType<typeof setTimeout> | undefined;
  function canPersist(): boolean {
    return initialized && !stale.value;
  }
  function scheduleSave(): void {
    if (!canPersist()) return;
    clearTimeout(saveTimer);
    saveTimer = setTimeout(() => {
      writeSnapshot({ live: live.value, local: local.value });
    }, 1000);
  }
  watch([snaps, entries, financeRows, profile, econCfg], scheduleSave);
  watch(live, scheduleSave);
  // 关闭前补写一次：popup 的 pagehide 一定会触发，保证下次打开的陈旧度尽量小
  if (typeof window !== 'undefined') {
    window.addEventListener('pagehide', () => {
      clearTimeout(saveTimer);
      if (!canPersist()) return;
      writeSnapshot({ live: live.value, local: local.value });
    });
  }

  return {
    snaps, entries, quotes, pointsPrice, financeRows, profile,
    live, liveError, liveLoading, loading, refreshing, error, tickNow, gatesDone, cdMaxSeen,
    local, coveredAt, logStale, paused, dayFrom, dayTo,
    stale, localReady, livePrefilled, localPrefilled,
    init, refresh, startTick, stopTick, onVisibility, loadLive,
  };
});
