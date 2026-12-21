// 经济收益页状态与动作（需求 docs/经济收益/需求文档.md §10）
// 展示数据全部由纯函数派生（lib/economy/aggregate），本 store 只负责：配置、手动项、日志同步、估值缓存。
import { defineStore } from 'pinia';
import { computed, ref } from 'vue';
import { API } from '../core/api';
import { XAN_ITEM_ID } from '../core/prices';
import { DONATOR_ITEM_ID } from '../economy/types';
import { DB } from '../core/db';
import { getPointsUnitPrice } from '../economy/items';
import { toast } from '../../components/toast';
import { buildFlows, buildRecurring, buildReport, collectSnapshot, coverageGaps, coverageRatio, parseLogEntries, readCoverage, readLogs, resolveQuotes, todayUtc } from '../economy';
import { ensureRange } from '../loghub';
import type { Coverage, Flows, PropertyView, Recurring, RecurringOverrides, StockDividendView } from '../economy';
import { type CashCategory } from '../economy/types';
import { buildRows, type FinanceRecord } from '../finance';
import { catalogStock, getCatalog, loadCatalog } from '../catalog';
import type { EconConfig, EconSnapshot, ItemQuote, ManualEntry, RawLogEntry, Report } from '../economy';

export type RangeKey = '7d' | '30d' | 'week' | 'this_month' | 'month' | 'custom';

const DAY = 86400;

/** 「不在那儿干了」的日志标题：离职 / 被辞 / 退出公司（各自的工资线以此为停发分界） */
const LEFT_TITLES = new Set(['Job quit', 'Job fired', 'Company quit', 'Company fire receive']);
/** 两条工资线各自算「最近一次发薪」的标题（与 cash.ts 的 labor-pay 规则同源） */
const JOB_PAY_TITLES = new Set(['Job pay', 'Job special gain money']);
const COMPANY_PAY_TITLES = new Set(['Company employee pay', 'Company special gain money']);

/**
 * 需要估值的物品 id：直接取报表的物品行（账面看得见的才要价），不再从日志 data 里二次刮。
 * 旧实现在这里按 `item` / `items` 等字段名猜，漏了「物品 id → 数量」字典和 `[{id,qty}]` 数组两种形状，
 * 也漏了 `items_used` / `items_removed` 之类字段，于是那些物品永远拿不到报价、页面一直显示「无价」。
 */
function pricedItemIds(report: { itemRows: { itemId: number }[]; memoRows: { itemId: number }[] }): number[] {
  const ids = new Set<number>();
  for (const r of [...report.itemRows, ...report.memoRows]) {
    if (Number.isFinite(r.itemId) && r.itemId > 0) ids.add(r.itemId);
  }
  // 经常性覆盖要按当前估值折钱的（Xanax 支 / 捐赠礼包）即使这一期没进账本也得有报价，
  // 否则卡上只显示「缺少估值」，还得等下一次真买了才算出金额。
  ids.add(XAN_ITEM_ID);
  ids.add(DONATOR_ITEM_ID);
  return [...ids];
}

export const useEconomyStore = defineStore('economy', () => {
  const config = ref<EconConfig>({
    includeCasino: true, companyMode: 'director', principalXids: [],
    memoOverrides: {}, pointsPrice: null,
  });
  const manual = ref<ManualEntry[]>([]);
  const range = ref<RangeKey>('7d');
  const customFrom = ref(todayUtc());
  const customTo = ref(todayUtc());

  const loading = ref(false);
  const syncing = ref(false);
  const syncInfo = ref<{ pages: number; fetched: number; range: RangeKey } | null>(null);
  const priceInfo = ref<{ done: number; total: number } | null>(null);
  /** 日志覆盖表与当前窗口的覆盖率（1 = 全在本地，无需请求） */
  const coverage = ref<Coverage[]>([]);
  const covered = ref(1);
  /** 上一轮补抓被页数上限截断（还有缺口没补完） */
  const backfillStopped = ref(false);
  const error = ref<string | null>(null);

  const report = ref<Report | null>(null);
  /** 交易明细（时间序流水 + 无时点摊派项），与 report 同一份解析结果 */
  const flows = ref<Flows | null>(null);
  /** 区间内的原始日志（物品行展开明细用） */
  const lastEntries = ref<RawLogEntry[]>([]);
  const pointsPriceUsed = ref<number | null>(null);
  const snapshots = ref<EconSnapshot[]>([]);
  const quotes = ref<Map<number, ItemQuote>>(new Map());
  // ── 经常性覆盖（固定 31 天窗口，与页面所选区间无关） ──
  /** 自己的 user id（判断房产是我出租还是我租住） */
  const myId = ref<number | null>(null);
  let myIdLoading: Promise<number | null> | null = null;

  /** 取一次自己的 id 并缓存：页面刷新会多次要它，/key/info 只发一次 */
  function ensureMyId(): Promise<number | null> {
    if (myId.value != null) return Promise.resolve(myId.value);
    myIdLoading ??= API.v2('/key/info')
      .then((k) => { myId.value = Number(k?.info?.user?.id) || null; return myId.value; })
      .catch(() => null)
      .finally(() => { myIdLoading = null; });
    return myIdLoading;
  }
  const propertyViews = ref<PropertyView[] | null>(null);
  const stockViews = ref<StockDividendView[] | null>(null);
  const cityBank = ref<{ profit: number; duration: number } | null>(null);
  /** 31 天窗口的日志聚合（现金科目合计 / Xanax 与捐赠礼包用量 / 覆盖天数）。
   *  refill 不在这里聚合：Energy / Nerve refill 固定 30 点/日（官方规则），不读实测。 */
  const recurringAgg = ref<{
    coverDays: number;
    cashRows: { category: CashCategory | null; amount: number }[];
    xanaxUsed: number;
    donatorUsed: number;
    wage: { jobPayAt: number | null; companyPayAt: number | null; leftAt: number | null };
  } | null>(null);

  /** 公司利润来源（区间内有几天落到经营数据、毛利、我的份额）：没数据时页面要能说清为什么是 0 */
  const companyInfo = ref<{ mode: EconConfig['companyMode']; profit: number; days: number; gross?: number } | null>(null);

  /** 当前岗位（`/v2/user/job`：只有岗位名 / 职位，没有日薪）——工资项为 0 时用来说明原因 */
  const jobInfo = ref<{ name: string; position: string } | null>(null);

  const hasManual = computed(() => manual.value.length > 0);

  function computeWindow(): { from: number; to: number } {
    const now = Math.floor(Date.now() / 1000);
    if (range.value === '7d') return { from: now - 7 * DAY, to: now };
    if (range.value === '30d') return { from: now - 30 * DAY, to: now };
    if (range.value === 'week') {
      // 本周：UTC 周一 00:00 起（与 Torn 日界对齐，北京周一 08:00），至今
      const d = new Date();
      const mondayOffset = (d.getUTCDay() + 6) % 7; // 周一=0 … 周日=6
      const start = Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate() - mondayOffset) / 1000;
      return { from: start, to: now };
    }
    if (range.value === 'this_month') {
      // 当月：本月 1 号 00:00（UTC）起，至今
      const d = new Date();
      const start = Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), 1) / 1000;
      return { from: start, to: now };
    }
    if (range.value === 'custom') {
      const from = Date.parse(customFrom.value + 'T00:00:00Z') / 1000;
      const to = Date.parse(customTo.value + 'T23:59:59Z') / 1000;
      return {
        from: Number.isFinite(from) ? from : now - 7 * DAY,
        to: Number.isFinite(to) ? to : now,
      };
    }
    // month：上一个 UTC 自然月
    const d = new Date();
    const end = Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), 1) / 1000;
    const start = Date.UTC(d.getUTCFullYear(), d.getUTCMonth() - 1, 1) / 1000;
    return { from: start, to: end - 1 };
  }

  /** DB v12 起配置与手动科目同表（econ_config），行以 kind 区分；
   *  kind 缺省 = 老备份/老配置包（或 v12 迁移前写入）的行：id==='main' 是配置，其余按手动科目兜底 */
  function isManualRow(r: { id?: unknown; kind?: unknown }): boolean {
    return r.kind === 'manual' || (r.kind === undefined && r.id !== 'main');
  }

  async function loadConfig() {
    await DB.init();
    const rows = await DB.getAll<{ id: string; kind?: 'config' | 'manual' } & Record<string, unknown>>('econ_config');
    const row = rows.find((r) => !isManualRow(r)) as ({ id: string } & EconConfig) | undefined;
    if (row) {
      config.value = {
        includeCasino: row.includeCasino ?? true,
        companyMode: row.companyMode ?? 'director',
        proxySharePct: row.proxySharePct ?? null,
        principalXids: Array.isArray(row.principalXids) ? row.principalXids : [],
        memoOverrides: row.memoOverrides && typeof row.memoOverrides === 'object' ? row.memoOverrides : {},
        pointsPrice: row.pointsPrice ?? null,
        recurring: row.recurring && typeof row.recurring === 'object' ? row.recurring : {},
        watermarkTs: row.watermarkTs,
      };
    }
    manual.value = rows.filter((r) => isManualRow(r) && r.id) as unknown as ManualEntry[];
  }

  async function saveConfig(patch: Partial<EconConfig>) {
    config.value = { ...config.value, ...patch };
    // 必须转成纯数据再落库：Vue 的响应式代理（数组 / 嵌套对象）不可结构化克隆，
    // 直接 put 会抛 DataCloneError，写入静默失败 → 刷新后配置回退
    await DB.put('econ_config', JSON.parse(JSON.stringify({ id: 'main', kind: 'config', ...config.value })));
  }

  async function saveManual(list: ManualEntry[]) {
    manual.value = list;
    await DB.init();
    // 列表即真相：先删掉用户移除的科目，再 upsert 剩下的——只 upsert 会让删掉的行在重开页面时复活
    const rows = await DB.getAll<{ id: string; kind?: 'config' | 'manual' } & Record<string, unknown>>('econ_config');
    for (const r of rows) {
      if (isManualRow(r) && !list.some((m) => m.id === r.id)) await DB.remove('econ_config', r.id);
    }
    await DB.putMany('econ_config', list.map((m) => JSON.parse(JSON.stringify({ ...m, kind: 'manual' }))));
  }

  /** 打开页面：读配置/手动项/快照；当天没有快照就补一条；再按区间出报表 */
  async function init() {
    loading.value = true;
    error.value = null;
    try {
      await loadCatalog();     // 物品/股票/商店名字表（本地 JSON，失败退化为 #id）
      await loadConfig();
      snapshots.value = (await DB.getAll<EconSnapshot>('econ_snapshot')).sort((a, b) => a.date.localeCompare(b.date));
      if (!snapshots.value.some((s) => s.date === todayUtc())) {
        void collectSnapshot().catch(() => { /* 快照失败不影响记账 */ });
      }
      await refreshCoverage();
      await refresh();          // ① 先用本地缓存出表（毫秒级）
    } finally {
      loading.value = false;
    }
  }

  /** 刷新覆盖状态（窗口内已抓比例 + 缺口数） */
  async function refreshCoverage() {
    const { from, to } = computeWindow();
    coverage.value = await readCoverage();
    covered.value = coverageRatio(coverage.value, { from, to });
    backfillStopped.value = coverageGaps(coverage.value, { from, to }).length > 0;
  }

  /** 补抓轮次：新一轮取消上一轮（单飞） */
  let runSeq = 0;
  let runCtl: AbortController | null = null;

  /**
   * 补齐当前窗口的日志：只抓覆盖表里缺的段（新到旧），抓过的区间不再重抓。
   * force = 忽略覆盖表整段重抓（手动「重抓本区间」）。
   * 单飞：新一轮补抓会取消上一轮——同一时间只允许一个区间在请求，否则两个区间交替翻页、
   * 抢同一个进度显示、重复抓重叠区，且先完成的那段覆盖记录会被后写的吞掉。
   */
  async function ensure(force = false) {
    const { from, to } = computeWindow();
    const key = range.value;
    const seq = ++runSeq;
    runCtl?.abort();
    const ctl = new AbortController();
    runCtl = ctl;
    /** 本单位仍是当前那一轮（没被更新的补抓顶掉、也没被取消） */
    const current = () => seq === runSeq;

    syncing.value = true;
    error.value = null;
    syncInfo.value = null;
    try {
      // 日志公共模块统一编排（docs/common/日志公共模块-技术方案.md §3）：coverage / 单飞 / 事件广播收敛在 hub；
      // 本 store 保留自己的取消语义（切区间 abort 上一轮，signal 经 hub 透传给引擎）
      const r = await ensureRange(from, to, {
        reason: 'page',
        force,
        signal: ctl.signal,
        onProgress: (info) => { if (current()) syncInfo.value = { ...info, range: key }; },
      });
      if (!current() || r.cancelled) return;
      // 提示与重算都按「真正新增」：重叠抓取会重抓几行旧日志，用 fetched 会天天报「已抓取 x 条」却没有新数据
      if (r.saved > 0) toast(`新增 ${r.saved} 条日志（查了 ${r.pages} 页）`, 'success');
      else if (force) toast('本地已是最新，无需重抓', 'success');
      if (r.saved > 0) await refresh();      // 有新增才重算，纯缓存命中不重算
    } catch (e) {
      if (!current()) return;
      error.value = (e as Error).message;
      toast(error.value, 'error', 6000);
    } finally {
      if (current()) {
        await refreshCoverage();
        if (!report.value) await refresh();      // 首屏兜底：本地一条都没有时也出表（空态）
        syncing.value = false;
        runCtl = null;
      }
    }
  }

  /** 兼容旧调用点：打开页面 / 切区间时的自动补齐（不强制） */
  async function sync(manualTrigger = true) {
    await ensure(false);
    if (manualTrigger) await refresh();
  }

  /** 出报表轮次：切区间时旧的一轮（估价可能还在路上）不许把过期的表写回来 */
  let refreshSeq = 0;

  /** 出报表：先用手上已有的报价立刻出表，再补缺失的报价并重算（避免首屏空窗） */
  async function refresh() {
    const seq = ++refreshSeq;
    const { from, to } = computeWindow();
    void refreshCoverage();

    const rows = await readLogs(from, to);
    if (seq !== refreshSeq) return;
    const entries: RawLogEntry[] = rows.map((r) => ({
      id: r.id,
      timestamp: r.ts,
      details: { id: r.typeId ?? 0, title: r.title, category: r.category },
      data: r.data,
      params: r.params,
    }));

    let pointsPrice = config.value.pointsPrice ?? null;
    if (pointsPrice == null) pointsPrice = await getPointsUnitPrice().catch(() => null);
    pointsPriceUsed.value = pointsPrice;
    lastEntries.value = entries;

    // 解析一次、两处复用：报表（分类汇总）与明细（时间序流水）必须是同一份事件，
    // 否则两者的合计会在边界上对不上（见方案 §3.2 闭合恒等式）。
    const parsed = parseLogEntries(entries, {
      pointsPrice,
      principalXids: config.value.principalXids,
      companyMode: config.value.companyMode,
      memoOverrides: config.value.memoOverrides,
    });

    const build = (companyIncome: number) => {
      flows.value = buildFlows({
        entries,
        parsed,
        quotes: quotes.value,
        pointsPrice,
        companyIncome,
        includeCasino: config.value.includeCasino,
        from,
        to,
      });
      return buildReport({
        entries,
        parsed,
        companyIncome,
        quotes: quotes.value,
        pointsPrice,
        from,
        to,
        includeCasino: config.value.includeCasino,
        principalXids: config.value.principalXids,
        companyMode: config.value.companyMode,
        memoOverrides: config.value.memoOverrides,
      });
    };

    void refreshRecurringLogs();
    void loadRecurringExternal();

    const companyIncome = await companyIncomeFor(from, to);
    if (seq !== refreshSeq) return;

    report.value = build(companyIncome);   // ① 立刻出表（未估价物品标「无价」）
    loading.value = false;          //    首屏不再被估值阻塞；进度在工具条上显示

    const ids = pricedItemIds(report.value);
    const missing = ids.filter((id) => !quotes.value.has(id));
    if (!missing.length) return;

    priceInfo.value = { done: 0, total: missing.length };
    try {
      const q = await resolveQuotes(missing, (done, total) => {
        if (seq === refreshSeq) priceInfo.value = { done, total };
      });
      const next = new Map(quotes.value);
      for (const [k, v] of q) next.set(k, v);
      quotes.value = next;
    } finally {
      if (seq === refreshSeq) priceInfo.value = null;
    }
    if (seq !== refreshSeq) return;
    report.value = build(companyIncome);   // ② 估价到位后重算
  }

  /** 区间内的公司利润（老板全额 / 代持 × 分成比例）；数据来自经营数据模块的 finance_daily */
  async function companyIncomeFor(from: number, to: number): Promise<number> {
    const mode = config.value.companyMode;
    if (mode === 'none') {
      companyInfo.value = { mode, profit: 0, days: 0 };
      return 0;
    }
    try {
      const rows = buildRows(await DB.getAll<FinanceRecord>('finance_daily'));
      let gross = 0;
      let days = 0;
      for (const r of rows) {
        const ts = Date.parse(r.date + 'T12:00:00Z') / 1000;
        if (Number.isFinite(ts) && ts >= from && ts <= to) {
          days += 1;
          gross += r.profit;
        }
      }
      const share = mode === 'proxy' ? config.value.proxySharePct ?? 0 : 1;
      const mine = gross > 0 ? gross * share : 0;
      companyInfo.value = { mode, profit: mine, days, gross };
      return mine;
    } catch {
      companyInfo.value = { mode, profit: 0, days: 0 };
      return 0;
    }
  }

  // ── 经常性覆盖：派生（纯函数在 lib/economy/recurring.ts） ──────────────
  const recurring = computed<Recurring | null>(() => {
    const agg = recurringAgg.value;
    if (!agg) return null;
    return buildRecurring({
      coverDays: agg.coverDays,
      cashRows: agg.cashRows,
      xanaxUsed: agg.xanaxUsed,
      donatorUsed: agg.donatorUsed,
      properties: propertyViews.value,
      stocks: stockViews.value,
      cityBank: cityBank.value,
      xanaxPrice: quotes.value.get(XAN_ITEM_ID)?.unitPrice ?? null,
      donatorPrice: quotes.value.get(DONATOR_ITEM_ID)?.unitPrice ?? null,
      pointsPrice: pointsPriceUsed.value,
      manual: manual.value,
      overrides: config.value.recurring ?? {},
      wage: agg.wage,
      job: jobInfo.value,
    });
  });

  /** 房产：owner 是不是我，决定这套房进收入还是进支出 */
  function mapProperties(json: { properties?: Record<string, any>[] }, me: number | null): PropertyView[] {
    return (json.properties ?? []).map((p) => ({
      name: p?.property?.name ?? `房产 #${p?.id ?? '?'}`,
      mine: me != null && Number(p?.owner?.id) === me,
      rented: p?.status === 'rented',
      forRent: p?.status === 'for_rent',
      costPerDay: Number(p?.cost_per_day) || 0,
      daysLeft: Number(p?.rental_period_remaining) || 0,
      upkeepPerDay: (Number(p?.upkeep?.property) || 0) + (Number(p?.upkeep?.staff) || 0),
      users: Array.isArray(p?.used_by) ? p.used_by.length : 0,
      occupied: Array.isArray(p?.used_by) && me != null && p.used_by.some((u: { id?: number }) => Number(u?.id) === me),
    }));
  }

  /** 官方股票目录里的分红描述分四类：`$12,000,000` / `1x Drug Pack` / `100 points` / 加成（+能量、广告位…） */
  function parseStockBonus(desc: string): { kind: 'cash' | 'item' | 'points' | 'bonus'; amount: number; itemName?: string; qty?: number } {
    const t = (desc ?? '').trim();
    const cash = /^\$([\d,]+)$/.exec(t);
    if (cash) return { kind: 'cash', amount: Number(cash[1].replace(/,/g, '')) };
    const item = /^(\d+)\s*x\s+(.+)$/i.exec(t);
    if (item) return { kind: 'item', amount: 0, qty: Number(item[1]), itemName: item[2].trim() };
    const pts = /^(\d+)\s+points?$/i.exec(t);
    if (pts) return { kind: 'points', amount: Number(pts[1]) };
    return { kind: 'bonus', amount: 0 };
  }

  /** 物品名（官方目录里的英文名）→ 物品 id，用来给「1x Drug Pack」这类分红估值 */
  let itemIdByNameCache: Map<string, number> | null = null;
  function itemIdByName(name: string): number | null {
    if (!itemIdByNameCache) {
      itemIdByNameCache = new Map();
      for (const it of getCatalog()?.allItems() ?? []) {
        itemIdByNameCache.set(it.name.toLowerCase(), it.id);
      }
    }
    return itemIdByNameCache.get(name.toLowerCase()) ?? null;
  }

  /** 股票：分红周期 / 达标股数来自官方目录，每次分红的**价值**则要按类型折钱 */
  function mapStocks(
    json: { stocks?: Record<string, any>[] },
    quotesMap: Map<number, ItemQuote>,
    pointsPrice: number | null,
  ): StockDividendView[] {
    return (json.stocks ?? []).map((s) => {
      const info = catalogStock(s?.id);
      const bonus = parseStockBonus(String(info?.bonus?.description ?? ''));
      let perValue = bonus.amount;
      let note = String(info?.bonus?.description ?? '').trim();
      if (bonus.kind === 'item' && bonus.itemName) {
        const id = itemIdByName(bonus.itemName);
        const unit = id != null ? quotesMap.get(id)?.unitPrice ?? null : null;
        perValue = unit != null ? unit * (bonus.qty ?? 1) : 0;
      } else if (bonus.kind === 'points') {
        perValue = pointsPrice != null ? bonus.amount * pointsPrice : 0;
        note = `${bonus.amount} 点`;
      }
      const invested = Array.isArray(s?.transactions)
        ? s.transactions.reduce((sum: number, t: { shares?: number; price?: number }) =>
          sum + (Number(t?.shares) || 0) * (Number(t?.price) || 0), 0)
        : 0;
      return {
        id: Number(s?.id) || 0,
        sym: info?.acronym ?? info?.name ?? `#${s?.id ?? '?'}`,
        shares: Number(s?.shares) || 0,
        need: Number(info?.bonus?.requirement) || 0,
        freq: Number(info?.bonus?.frequency) || 31,
        perValue,
        kind: bonus.kind,
        note,
        invested,
      };
    });
  }

  /** 拉房产 / 股票 / 定存三个只读接口（29 秒服务端缓存，失败就降级成只用日志） */
  async function loadRecurringExternal() {
    try {
      await ensureMyId();
      propertyViews.value = mapProperties(await API.v2('/user/properties'), myId.value);
      const job = await API.v2('/user/job').catch(() => null);
      const j = job?.job;
      jobInfo.value = j && typeof j.name === 'string' && j.name
        ? { name: j.name, position: String(j.position ?? '') }
        : null;
      const money = await API.v2('/user/money');
      const cb = money?.money?.city_bank;
      cityBank.value = cb && Number(cb.profit) > 0 && Number(cb.duration) > 0
        ? { profit: Number(cb.profit), duration: Number(cb.duration) }
        : null;
      const stocksJson = await API.v2('/user/stocks');
      // 物品类分红（`1x Drug Pack`）要先有估值才能折钱：把缺的报价补上再建视图
      const needed: number[] = [];
      for (const s of stocksJson?.stocks ?? []) {
        const bonus = parseStockBonus(String(catalogStock(s?.id)?.bonus?.description ?? ''));
        if (bonus.kind !== 'item' || !bonus.itemName) continue;
        const id = itemIdByName(bonus.itemName);
        if (id != null && !quotes.value.has(id)) needed.push(id);
      }
      if (needed.length) {
        const extra = await resolveQuotes(needed).catch(() => new Map<number, ItemQuote>());
        if (extra.size) {
          const merged = new Map(quotes.value);
          for (const [k, v] of extra) merged.set(k, v);
          quotes.value = merged;
        }
      }
      stockViews.value = mapStocks(stocksJson, quotes.value, pointsPriceUsed.value);
    } catch {
      // 没权限（key 不是 Full Access）或掉线：房产 / 分红两块缺数据，卡片照常显示日志那部分
    }
  }

  /** 31 天窗口的日志聚合：只读本地库，不触发网络 */
  async function refreshRecurringLogs() {
    const now = Math.floor(Date.now() / 1000);
    const win = { from: now - 31 * DAY, to: now };
    const rows = await readLogs(win.from, win.to);
    const entries: RawLogEntry[] = rows.map((r) => ({
      id: r.id,
      timestamp: r.ts,
      details: { id: r.typeId ?? 0, title: r.title, category: r.category },
      data: r.data,
      params: r.params,
    }));
    const parsed = parseLogEntries(entries, {
      pointsPrice: pointsPriceUsed.value,
      principalXids: config.value.principalXids,
      companyMode: config.value.companyMode,
      memoOverrides: config.value.memoOverrides,
    });
    const byCat = new Map<CashCategory, number>();
    // refill 不再聚合点数：Energy / Nerve refill 固定 30 点/日（官方规则，纯函数层写死）。
    let xanaxUsed = 0;
    let donatorUsed = 0;
    for (const e of parsed.events) {
      if (e.internal) continue;
      const cash = e.posts.filter((p) => p.kind === 'cash').reduce((sum, p) => sum + p.amount, 0);
      if (e.cashCategory && cash > 0) byCat.set(e.cashCategory, (byCat.get(e.cashCategory) ?? 0) + cash);
      for (const p of e.posts) {
        if (p.kind !== 'item' || p.dir !== 'out') continue;
        if (p.itemId === XAN_ITEM_ID && p.reason === 'consume') xanaxUsed += p.qty ?? 0;
        if (p.itemId === DONATOR_ITEM_ID && p.reason === 'consume') donatorUsed += p.qty ?? 0;
      }
    }
    // 工资项的有效性按原始日志行判：离职 / 被辞 / 退出公司这些时刻，与两条工资线各自最后一次发薪比。
    // 不看 parsed.events——`Job quit` 这类日志被归进「已知忽略」，本来就进不了账本事件流。
    let leftAt = 0;
    const lastPayAt: Partial<Record<'job_pay' | 'company_pay', number>> = {};
    for (const r of rows) {
      if (LEFT_TITLES.has(r.title)) leftAt = Math.max(leftAt, r.ts);
      if (JOB_PAY_TITLES.has(r.title)) lastPayAt.job_pay = Math.max(lastPayAt.job_pay ?? 0, r.ts);
      if (COMPANY_PAY_TITLES.has(r.title)) lastPayAt.company_pay = Math.max(lastPayAt.company_pay ?? 0, r.ts);
    }
    const cov = coverage.value.length ? coverage.value : await readCoverage();
    // 覆盖天数取「覆盖表比例」与「本地实际有日志的天数」的较大值：
    // 只用了 7 天区间时覆盖表只有 7 天，但库里可能存着更早的日志——按 7 天折算会把日均用量放大 4 倍。
    const loggedDays = new Set(rows.map((r) => new Date(r.ts * 1000).toISOString().slice(0, 10))).size;
    recurringAgg.value = {
      coverDays: Math.min(31, Math.max(Math.round(coverageRatio(cov, win) * 31), loggedDays)),
      cashRows: [...byCat].map(([category, amount]) => ({ category, amount })),
      xanaxUsed,
      donatorUsed,
      wage: {
        jobPayAt: lastPayAt.job_pay ?? null,
        companyPayAt: lastPayAt.company_pay ?? null,
        leftAt: leftAt || null,
      },
    };
  }

  /** 31 天日志不够时手动补抓（只补缺口，抓过的区间不再重抓） */
  async function ensureRecurringDays() {
    const now = Math.floor(Date.now() / 1000);
    syncing.value = true;
    try {
      const r = await ensureRange(now - 31 * DAY, now, { reason: 'page', force: false });
      if (r.saved > 0) toast(`已补抓 ${r.saved} 条日志`, 'success');
      await refreshCoverage();
      await refreshRecurringLogs();
    } catch (e) {
      toast((e as Error).message, 'error', 6000);
    } finally {
      syncing.value = false;
    }
  }

  /** 人工覆盖项（用量 / 单价 / 分摊 / 开关）：合并后落库，原值仍按日志与 API 算 */
  async function setRecurringOverride(patch: Partial<RecurringOverrides>) {
    const next = { ...(config.value.recurring ?? {}), ...patch };
    await saveConfig({ recurring: next });
  }

  async function onRefresh() {
    await sync(false);
  }

  return {
    config, manual, range, customFrom, customTo, loading, syncing, syncInfo, priceInfo, error,
    report, flows, snapshots, quotes, hasManual, lastEntries, pointsPriceUsed, companyInfo,
    coverage, covered, backfillStopped,
    recurring, myId, propertyViews, stockViews, cityBank, jobInfo,
    init, sync, ensure, refresh, refreshCoverage, onRefresh, saveConfig, saveManual,
    ensureRecurringDays, setRecurringOverride,
  };
});
