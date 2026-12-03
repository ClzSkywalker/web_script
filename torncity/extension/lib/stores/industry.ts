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
import { toast } from '../../components/toast';
import {
  applyStaffingTargets, benchCapacityOptionsOf, ensureGenericAdapters, myStaffingTargets, pickBenchCapacity, surveyStaffing,
  type BenchCapacityOption, type StaffingSurvey,
} from '../app/staffing';
import { BENCH_SAMPLE, capacityLadderOf } from '../employees';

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

  // 岗位分布基准（需求 §12.10）：行业详情没有「我司容量」这一个隐式档，容量档由用户显式选。
  // 每档结果按容量档缓存在内存（切回 0 请求）；逐公司构成另有 7 天 DB 缓存（§12.4）。
  const benchCapacity = ref<number | null>(null);
  const benchByCap = ref<Map<number, StaffingSurvey>>(new Map());
  const benchLoading = ref<{ done: number; total: number } | null>(null);
  const benchError = ref<string | null>(null);
  const benchOpen = ref(false);
  /** 我司在该档的编制目标（仅本行业 + 我司档有值）：0 请求，只读本机设置 */
  const myTargets = ref<Record<string, number> | null>(null);
  let benchController: AbortController | null = null;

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

  /** 本行业是不是我司所在行业（只有这里「我司 / Δ」才有定义） */
  const isMyIndustry = computed(() => myTypeId.value != null && myTypeId.value === detailTypeId.value);
  /** 我司容量档（本行业时才有） */
  const myCapacity = computed<number | null>(() => Number(myCompany.value?.capacity) || null);

  /**
   * 容量档选项（0 请求）：阶梯 ∪ 名录里实际出现的档，逐档给同容量 / 合格池 / 未满编 / 0 收入。
   * 池数直接显示在档位按钮上——用户先看清哪一档值得调研，再决定花那 ≈10 次请求。
   */
  const benchCapacityOptions = computed<BenchCapacityOption[]>(() => {
    const t = currentType.value;
    if (!t || !companies.value.length) return [];
    const ladder = capacityLadderOf(t.employees, t.cost).map((l) => l.employees);
    return benchCapacityOptionsOf({ companies: companies.value, ladder, myCapacity: isMyIndustry.value ? myCapacity.value : null });
  });
  const benchOption = computed<BenchCapacityOption | null>(
    () => benchCapacityOptions.value.find((o) => o.capacity === benchCapacity.value) ?? null,
  );
  const bench = computed<StaffingSurvey | null>(() => (benchCapacity.value ? benchByCap.value.get(benchCapacity.value) ?? null : null));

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
    if (detailTypeId.value !== typeId) resetBench();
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
      // 默认档：我司档（有合格样本时）→ 池最大档；切行业后重选，并 0 请求预热上次的基准
      benchCapacity.value = pickBenchCapacity(benchCapacityOptions.value) || null;
      void hydrateBench(benchCapacity.value ?? 0);
      void loadMyTargets();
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

  /** 切容量档：计数全来自本地名录；该档调研过就内存命中，0 请求。 */
  function setBenchCapacity(capacity: number): void {
    if (!capacity || capacity === benchCapacity.value) return;
    benchCapacity.value = capacity;
    benchError.value = null;
    if (!benchByCap.value.has(capacity)) void hydrateBench(capacity);
    void loadMyTargets();
  }

  function resetBench(): void {
    benchController?.abort();
    benchController = null;
    benchByCap.value = new Map();
    benchCapacity.value = null;
    benchLoading.value = null;
    benchError.value = null;
    benchOpen.value = false;
    myTargets.value = null;
  }

  /** 0 请求预热：只看 7 天内的已采样本；池 0 / 名录未同步也记下来，卡片才能说清为什么点不动。 */
  async function hydrateBench(capacity: number): Promise<void> {
    const typeId = detailTypeId.value;
    if (!typeId || !capacity) return;
    const res = await surveyStaffing({ typeId, capacity, cacheOnly: true }).catch(() => null);
    if (!res || detailTypeId.value !== typeId) return;
    if (res.sample.length || !res.pool || res.needSync) {
      benchByCap.value = new Map(benchByCap.value).set(capacity, res);
    }
  }

  /** 选中档的调研：同行业 + 同容量 + 满编 + 正收入 → 周收入 Top 10 → 逐岗共识（口径与员工页同一份） */
  async function surveyIndustryBench(opts: { force?: boolean } = {}): Promise<void> {
    const typeId = detailTypeId.value;
    const capacity = benchCapacity.value;
    if (!typeId || !capacity || benchLoading.value) return;
    benchError.value = null;
    benchLoading.value = { done: 0, total: BENCH_SAMPLE };
    benchController = new AbortController();
    try {
      const res = await surveyStaffing({
        typeId,
        capacity,
        force: !!opts.force,
        signal: benchController.signal,
        onProgress: (p) => { benchLoading.value = p; },
      });
      if (detailTypeId.value === typeId) benchByCap.value = new Map(benchByCap.value).set(capacity, res);
      if (!res.needSync && res.sample.length) {
        log.info(`行业 ${typeId} 档 ${capacity} 基准 OK：样本 ${res.sample.length}/${res.pool} 家，失败 ${res.failed}`);
      }
    } catch (e) {
      benchError.value = e instanceof Error ? e.message : String(e);
      log.warn('行业详情基准调研失败', e);
    } finally {
      benchLoading.value = null;
      benchController = null;
    }
  }

  function abortIndustryBench(): void {
    benchController?.abort();
  }

  /** 把该档共识编制写入我司编制目标（只有本行业 + 我司档才有意义；只写本机） */
  async function applyIndustryBench(): Promise<boolean> {
    const t = currentType.value;
    const capacity = benchCapacity.value;
    const b = bench.value;
    if (!t || !capacity || !b || !Object.keys(b.targets).length) return false;
    const ok = await applyStaffingTargets(t.id, capacity, b.targets);
    if (ok) {
      myTargets.value = { ...b.targets };
      toast('编制目标已写入本机（回员工管理按新目标重排）', 'success');
    }
    return ok;
  }

  /** 我司该档编制目标：只在本行业 + 我司档时读（纯本地，0 请求），其余档隐藏「我司 / Δ」 */
  async function loadMyTargets(): Promise<void> {
    const t = currentType.value;
    const capacity = benchCapacity.value;
    if (!t || !capacity || !isMyIndustry.value || capacity !== myCapacity.value) { myTargets.value = null; return; }
    await ensureGenericAdapters();
    myTargets.value = await myStaffingTargets(t.id, capacity).catch(() => null);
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
    benchCapacity, benchByCap, benchLoading, benchError, benchOpen, myTargets,
    // computed
    types, currentType, detail, currentWeek, prevWeek, currentMeta, listView, filteredList, sortedList, totals, myCompany, myRank,
    sort, isMyIndustry, myCapacity, benchCapacityOptions, benchOption, bench,
    // actions
    initList, initDetail, syncOne, syncEverything, abort, clearAll, loadPrices, toggleSort, ensureCatalog, detectMyType,
    setBenchCapacity, surveyIndustryBench, abortIndustryBench, applyIndustryBench, loadMyTargets, hydrateBench,
  };
});
