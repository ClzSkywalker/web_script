// 行业分析 · 页面状态与编排（视图只渲染；算一律走 lib/industry 纯函数）
// 数据流：catalog（静态）→ 列表页 39 行（本地快照）→ 详情页（单行业明细 + 周序列）→ 同步（官方 v2）
import { computed, reactive, ref } from 'vue';
import { defineStore } from 'pinia';
import { DB } from '../core/db';
import { logger } from '../core/log';
import {
  analyzeIndustry, defaultCostConfig, fullCost, industryTypes, medianOfEarning,
  latestWeekPerType, loadAllMetas, loadCompanies, loadIndustryCatalog, loadMeta, loadWeeks,
  needsSync, sortByKey, syncAllTypes, syncType, clearIndustryData, fetchStockPrices,
  type CostConfig, type IndustryCompany, type IndustryListRow, type IndustryMeta, type IndustryWeekRow,
  type StockPrices, type SyncProgress, type IndustryType,
} from '../industry';
import { useTriSort } from '../ui/triSort';

const log = logger('industry');

const K_MY_TYPE = 'industry.myTypeId';
const PRICE_TTL = 3600 * 1000;

export interface ListViewRow extends IndustryListRow {
  active: number | null;
  avgRating: number | null;
  tenStar: number | null;
  incomeTotal: number | null;
  incomeAvg: number | null;
  incomeMedian: number | null;
  payback: number | null;
  fill: number | null;
  week_: string | null;
}

export const useIndustryStore = defineStore('industry', () => {
  // ── state ──
  const listRows = ref<IndustryListRow[]>([]);
  const metas = ref<Map<number, IndustryMeta>>(new Map());
  const companies = ref<IndustryCompany[]>([]);
  const weeks = ref<IndustryWeekRow[]>([]);
  const detailTypeId = ref<number | null>(null);
  const catalogReady = ref(false);
  /** catalog 类型表（reactive 副本：纯函数 industryType() 不是响应式的，computed 不能直接依赖它） */
  const catalogTypes = ref<IndustryType[]>([]);
  const catalogNote = ref<string | null>(null);
  const withPositions = ref(0);
  const loading = ref(false);
  const syncing = ref<SyncProgress | null>(null);
  const bulk = ref<{ done: number; total: number } | null>(null);
  const error = ref<string | null>(null);
  const filter = ref('');
  const myTypeId = ref<number | null>(null);
  const myCompanyId = ref<number | null>(null);
  const stockPrices = ref<StockPrices | null>(null);
  const calc = reactive<CostConfig>(defaultCostConfig());
  const { sort, toggleSort } = useTriSort({ key: 'incomeTotal', dir: 2 });

  let controller: AbortController | null = null;

  // ── computed ──
  const types = computed<IndustryType[]>(() => catalogTypes.value);
  const currentType = computed<IndustryType | null>(
    () => (detailTypeId.value ? catalogTypes.value.find((t) => t.id === detailTypeId.value) ?? null : null),
  );
  const detail = computed(() => (companies.value.length ? analyzeIndustry(companies.value) : null));
  const currentWeek = computed<IndustryWeekRow | null>(() => weeks.value[weeks.value.length - 1] ?? null);
  const prevWeek = computed<IndustryWeekRow | null>(() => weeks.value[weeks.value.length - 2] ?? null);
  const currentMeta = computed<IndustryMeta | null>(() => (detailTypeId.value ? metas.value.get(detailTypeId.value) ?? null : null));

  const listView = computed<ListViewRow[]>(() => listRows.value.map((r) => {
    const w = r.week;
    const fill = w && w.capacity > 0 ? w.hired / w.capacity : null;
    return {
      ...r,
      active: w?.active ?? null,
      avgRating: w?.avgRating ?? null,
      tenStar: w?.tenStar ?? null,
      incomeTotal: w?.incomeTotal ?? null,
      incomeAvg: w?.incomeAvg ?? null,
      incomeMedian: w?.incomeMedian ?? null,
      payback: w && w.incomeMedian > 0 ? r.fullCost / w.incomeMedian : null,
      fill,
      week_: w?.week ?? null,
    };
  }));

  const filteredList = computed(() => {
    const q = filter.value.trim().toLowerCase();
    if (!q) return listView.value;
    return listView.value.filter((r) => r.name.toLowerCase().includes(q) || (r.nameCN ?? '').includes(q) || String(r.typeId) === q);
  });

  const sortedList = computed(() => sortByKey(filteredList.value as unknown as Record<string, unknown>[], sort.key, sort.dir) as unknown as ListViewRow[]);

  const totals = computed(() => {
    const synced = listView.value.filter((r) => r.week).length;
    const active = listView.value.reduce((a, r) => a + (r.active ?? 0), 0);
    const income = listView.value.reduce((a, r) => a + (r.incomeTotal ?? 0), 0);
    return { synced, total: listView.value.length, active, income };
  });

  const showPositions = computed(() => withPositions.value > 0);

  /** 我司在本次快照里的行（只在本行业 = 我司行业时有值） */
  const myCompany = computed<IndustryCompany | null>(() => {
    if (!myCompanyId.value || detailTypeId.value !== myTypeId.value) return null;
    return companies.value.find((c) => c.id === myCompanyId.value) ?? null;
  });
  /** 我司按周收入的排名（1 基），与门槛表同口径 */
  const myRank = computed<number | null>(() => {
    const me = myCompany.value;
    if (!me) return null;
    const sorted = [...companies.value].sort((a, b) => (b.incomeWeekly - a.incomeWeekly) || (a.id - b.id));
    const idx = sorted.findIndex((c) => c.id === me.id);
    return idx >= 0 ? idx + 1 : null;
  });

  // ── actions ──
  async function ensureCatalog(): Promise<void> {
    if (catalogReady.value) return;
    const cat = await loadIndustryCatalog();
    catalogTypes.value = industryTypes();
    catalogReady.value = !!cat;
    withPositions.value = cat?.withPositions ?? 0;
    catalogNote.value = cat && cat.withPositions === 0 ? 'catalog 无岗位数据（wiki 模式）：跑 scripts/gen-industry-catalog.mjs --api 生成正式数据' : null;
    if (!cat) error.value = '静态资料 company-types.json 缺失或损坏';
  }

  async function detectMyType(): Promise<void> {
    if (myTypeId.value) return;
    try {
      const rows = await DB.getAll<{ date: string; profile?: { company_type?: number | string; id?: number | string; company_id?: number | string } }>('snapshots');
      const latest = rows.sort((a, b) => (a.date < b.date ? 1 : -1))[0];
      const t = Number(latest?.profile?.company_type);
      const cid = Number(latest?.profile?.id ?? latest?.profile?.company_id);
      if (Number.isFinite(cid) && cid > 0) myCompanyId.value = cid;
      if (Number.isFinite(t) && t > 0) { myTypeId.value = t; return; }
    } catch { /* 忽略：无快照时保持 null */ }
    const saved = await DB.get<{ key: string; value: number }>('settings', K_MY_TYPE).catch(() => null);
    if (saved?.value) myTypeId.value = Number(saved.value);
  }

  async function initList(): Promise<void> {
    if (listRows.value.length) return;
    loading.value = true;
    error.value = null;
    try {
      await ensureCatalog();
      await detectMyType();
      const [latest, allMetas, companies] = await Promise.all([
        latestWeekPerType(),
        loadAllMetas(),
        DB.getAll<IndustryCompany>('industry_company').catch(() => [] as IndustryCompany[]),
      ]);
      metas.value = new Map(allMetas.map((m) => [m.typeId, m]));
      // 中位口径纠偏：官方数据里大量空壳公司周收入为 0，历史周行是用「全量中位」写的（会把廉价行业压成 $0）。
      // 这里用库里现存的公司行重算「正收入中位」覆盖展示值；下次同步后周行自身也是新口径。
      const medByType = new Map<number, { median: number; zero: number }>();
      const group = new Map<number, number[]>();
      for (const c of companies) {
        const arr = group.get(c.typeId);
        if (arr) arr.push(c.incomeWeekly); else group.set(c.typeId, [c.incomeWeekly]);
      }
      for (const [id, incomes] of group) {
        medByType.set(id, { median: medianOfEarning(incomes), zero: incomes.filter((v) => v <= 0).length });
      }
      listRows.value = types.value.map((t) => {
        const w = latest.get(t.id) ?? null;
        const fix = w ? medByType.get(t.id) : null;
        return {
          typeId: t.id,
          name: t.name,
          nameCN: t.nameCN,
          cost: t.cost,
          employees: t.employees,
          fullCost: fullCost(t.cost),
          week: w && fix ? { ...w, incomeMedian: fix.median, zeroIncome: fix.zero } : w,
        };
      });
    } catch (e) {
      error.value = e instanceof Error ? e.message : String(e);
      log.warn('行业列表初始化失败', e);
    } finally {
      loading.value = false;
    }
  }

  async function initDetail(typeId: number): Promise<void> {
    await ensureCatalog();
    await detectMyType();
    detailTypeId.value = typeId;
    loading.value = true;
    error.value = null;
    try {
      const [rows, ws, meta] = await Promise.all([loadCompanies(typeId), loadWeeks(typeId), loadMeta(typeId)]);
      companies.value = rows;
      weeks.value = ws;
      if (meta) metas.value.set(typeId, meta);
      if (needsSync(meta) && !syncing.value) await syncOne(typeId, true);
      void loadPrices();
    } catch (e) {
      error.value = e instanceof Error ? e.message : String(e);
      log.warn('行业详情加载失败', e);
    } finally {
      loading.value = false;
    }
  }

  async function loadPrices(force = false): Promise<void> {
    if (!force && stockPrices.value && Date.now() - stockPrices.value.ts < PRICE_TTL) return;
    stockPrices.value = await fetchStockPrices();
  }

  async function syncOne(typeId: number, silent = false): Promise<void> {
    if (syncing.value) return;
    controller = new AbortController();
    error.value = null;
    try {
      const res = await syncType(typeId, {
        signal: controller.signal,
        onProgress: (p) => { syncing.value = p; },
      });
      if (!res.ok) {
        if (res.error !== '已中断') error.value = res.error ?? '同步失败';
        return;
      }
      const [rows, ws, meta] = await Promise.all([loadCompanies(typeId), loadWeeks(typeId), loadMeta(typeId)]);
      if (detailTypeId.value === typeId) { companies.value = rows; weeks.value = ws; }
      if (meta) metas.value.set(typeId, meta);
      if (!silent) log.info(`typeId ${typeId} 同步完成（${res.rows} 家）`);
    } finally {
      syncing.value = null;
      controller = null;
    }
  }

  async function syncEverything(): Promise<void> {
    if (syncing.value || bulk.value) return;
    controller = new AbortController();
    error.value = null;
    const ids = types.value.map((t) => t.id);
    bulk.value = { done: 0, total: ids.length };
    try {
      const res = await syncAllTypes(ids, {
        signal: controller.signal,
        onProgress: (p) => { syncing.value = p; },
        onTypeDone: () => { bulk.value = { done: (bulk.value?.done ?? 0) + 1, total: ids.length }; },
      });
      if (res.failed.length) error.value = `${res.failed.length} 个行业同步失败（${res.failed[0].error}）`;
      // 刷新列表页数据源
      const [latest, allMetas] = await Promise.all([latestWeekPerType(), loadAllMetas()]);
      metas.value = new Map(allMetas.map((m) => [m.typeId, m]));
      listRows.value = listRows.value.map((r) => ({ ...r, week: latest.get(r.typeId) ?? r.week }));
    } finally {
      syncing.value = null;
      bulk.value = null;
      controller = null;
    }
  }

  function abort(): void {
    controller?.abort();
  }

  async function clearAll(): Promise<void> {
    await clearIndustryData();
    listRows.value = listRows.value.map((r) => ({ ...r, week: null }));
    companies.value = [];
    weeks.value = [];
    metas.value = new Map();
  }

  return {
    // state
    listRows, metas, companies, weeks, catalogTypes, detailTypeId, loading, syncing, bulk, error, filter, myTypeId, myCompanyId,
    stockPrices, calc, catalogReady, catalogNote, withPositions, showPositions,
    // computed
    types, currentType, detail, currentWeek, prevWeek, currentMeta, listView, filteredList, sortedList, totals, myCompany, myRank,
    sort,
    // actions
    initList, initDetail, syncOne, syncEverything, abort, clearAll, loadPrices, toggleSort, ensureCatalog, detectMyType,
  };
});
