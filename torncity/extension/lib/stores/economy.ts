// 经济收益页状态与动作（需求 docs/经济收益/需求文档.md §10）
// 展示数据全部由纯函数派生（lib/economy/aggregate），本 store 只负责：配置、手动项、日志同步、估值缓存。
import { defineStore } from 'pinia';
import { computed, ref } from 'vue';
import { DB } from '../core/db';
import { getPointsUnitPrice } from '../economy/items';
import { toast } from '../../components/toast';
import { buildReport, collectSnapshot, coverageGaps, coverageRatio, ensureLogs, readCoverage, readLogs, resolveQuotes, staleManualKeys, todayUtc } from '../economy';
import type { Coverage } from '../economy';
import { buildRows, type FinanceRecord } from '../finance';
import { loadCatalog } from '../catalog';
import type { EconConfig, EconSnapshot, ItemQuote, ManualEntry, RawLogEntry, Report } from '../economy';

export type RangeKey = '5d' | '30d' | 'month' | 'custom';

const DAY = 86400;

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
  return [...ids];
}

export const useEconomyStore = defineStore('economy', () => {
  const config = ref<EconConfig>({
    includeCasino: true, companyMode: 'director', principalXids: [],
    memoOverrides: {}, pointsPrice: null,
  });
  const manual = ref<ManualEntry[]>([]);
  const range = ref<RangeKey>('5d');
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
  /** 区间内的原始日志（物品行展开明细用） */
  const lastEntries = ref<RawLogEntry[]>([]);
  const pointsPriceUsed = ref<number | null>(null);
  const snapshots = ref<EconSnapshot[]>([]);
  const quotes = ref<Map<number, ItemQuote>>(new Map());
  /** 公司利润来源（区间内有几天落到经营数据、毛利、我的份额）：没数据时页面要能说清为什么是 0 */
  const companyInfo = ref<{ mode: EconConfig['companyMode']; profit: number; days: number; gross?: number } | null>(null);

  const hasManual = computed(() => manual.value.length > 0);

  function computeWindow(): { from: number; to: number } {
    const now = Math.floor(Date.now() / 1000);
    if (range.value === '5d') return { from: now - 5 * DAY, to: now };
    if (range.value === '30d') return { from: now - 30 * DAY, to: now };
    if (range.value === 'custom') {
      const from = Date.parse(customFrom.value + 'T00:00:00Z') / 1000;
      const to = Date.parse(customTo.value + 'T23:59:59Z') / 1000;
      return {
        from: Number.isFinite(from) ? from : now - 5 * DAY,
        to: Number.isFinite(to) ? to : now,
      };
    }
    // month：上一个 UTC 自然月
    const d = new Date();
    const end = Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), 1) / 1000;
    const start = Date.UTC(d.getUTCFullYear(), d.getUTCMonth() - 1, 1) / 1000;
    return { from: start, to: end - 1 };
  }

  async function loadConfig() {
    await DB.init();
    const row = await DB.get<{ id: string } & EconConfig>('econ_config', 'main');
    if (row) {
      config.value = {
        includeCasino: row.includeCasino ?? true,
        companyMode: row.companyMode ?? 'director',
        proxySharePct: row.proxySharePct ?? null,
        principalXids: Array.isArray(row.principalXids) ? row.principalXids : [],
        memoOverrides: row.memoOverrides && typeof row.memoOverrides === 'object' ? row.memoOverrides : {},
        pointsPrice: row.pointsPrice ?? null,
        watermarkTs: row.watermarkTs,
      };
    }
    const rows = await DB.getAll<ManualEntry>('econ_manual');
    manual.value = rows.filter((r) => r && r.id);
  }

  async function saveConfig(patch: Partial<EconConfig>) {
    config.value = { ...config.value, ...patch };
    // 必须转成纯数据再落库：Vue 的响应式代理（数组 / 嵌套对象）不可结构化克隆，
    // 直接 put 会抛 DataCloneError，写入静默失败 → 刷新后配置回退
    await DB.put('econ_config', JSON.parse(JSON.stringify({ id: 'main', ...config.value })));
  }

  async function saveManual(list: ManualEntry[]) {
    manual.value = list;
    await DB.init();
    // 列表即真相：先删掉用户移除的科目，再 upsert 剩下的——只 upsert 会让删掉的行在重开页面时复活
    for (const k of staleManualKeys(list.map((m) => m.id), await DB.getAllKeys('econ_manual'))) {
      await DB.remove('econ_manual', k);
    }
    for (const m of list) await DB.put('econ_manual', JSON.parse(JSON.stringify(m)));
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
      const r = await ensureLogs(from, to, {
        force,
        signal: ctl.signal,
        onProgress: (info) => { if (current()) syncInfo.value = { ...info, range: key }; },
      });
      if (!current() || r.cancelled) return;
      if (r.fetched > 0) toast(`已抓取 ${r.fetched} 条日志`, 'success');
      else if (force) toast('本地已是最新，无需重抓', 'success');
      if (r.fetched > 0) await refresh();      // 有新增才重算，纯缓存命中不重算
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

    const build = (companyIncome: number) => buildReport({
      entries,
      companyIncome,
      quotes: quotes.value,
      pointsPrice,
      from,
      to,
      manual: manual.value,
      includeCasino: config.value.includeCasino,
      principalXids: config.value.principalXids,
      companyMode: config.value.companyMode,
      memoOverrides: config.value.memoOverrides,
    });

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

  async function onRefresh() {
    await sync(false);
  }

  return {
    config, manual, range, customFrom, customTo, loading, syncing, syncInfo, priceInfo, error,
    report, snapshots, quotes, hasManual, lastEntries, pointsPriceUsed, companyInfo,
    coverage, covered, backfillStopped,
    init, sync, ensure, refresh, refreshCoverage, onRefresh, saveConfig, saveManual,
  };
});
