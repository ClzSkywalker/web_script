// 行业分析 · 页面状态与编排（视图只渲染；算一律走 lib/industry 纯函数）
// 数据流：catalog（静态）→ 列表页 39 行（本地快照）→ 详情页（单行业明细 + 周序列）→ 同步（官方 v2）
import { computed, reactive, ref } from 'vue';
import { defineStore } from 'pinia';
import { CONFIG } from '../core/config';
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
  applyStaffingTargets, benchCapacityOptionsOf, benchStarPools, ensureGenericAdapters, myStaffingTargets, pickBenchCapacity,
  surveyStaffing,
  type BenchCapacityOption, type StaffingSurvey,
} from '../app/staffing';
import { BENCH_SAMPLE, cohortScopeLabel, capacityLadderOf, companyIdOf, priorityPositions, type CohortScope, type SeatingLevel, type StarPool } from '../employees';
import { surveySeating as runSeatingSurvey, type SeatingSurvey } from '../app/peerSeating';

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

  // 岗位分布基准（需求 §12.10 / §13.3）：行业详情没有「我司容量」这一个隐式档，容量档由用户显式选；
  // 星级档默认我司星级（本行业时），可切。结果按「容量档 + 星级档」缓存在内存（切回 0 请求）；
  // 逐公司构成另有 7 天 DB 缓存（§12.4），所以换档只补没采过的公司。
  const benchCapacity = ref<number | null>(null);
  /** 星级档：数字 = 只看该星级（同星池不足 5 家自动放宽到相邻 1 星）；'all' = 不限星级（§12.3 原口径） */
  const benchStar = ref<number | 'all'>('all');
  const benchByKey = ref<Map<string, StaffingSurvey>>(new Map());   // key = `${容量}:${星级档}`
  /** 本地名录按星级的合格池家数（0 请求）与当前口径 */
  const benchStars = ref<StarPool[]>([]);
  const benchScope = ref<CohortScope | null>(null);
  const benchLoading = ref<{ done: number; total: number } | null>(null);
  const benchError = ref<string | null>(null);
  const benchOpen = ref(false);
  /** 我司在该档的编制目标（仅本行业 + 我司档有值）：0 请求，只读本机设置 */
  const myTargets = ref<Record<string, number> | null>(null);
  let benchController: AbortController | null = null;
  let benchRun = 0;                     // 调研轮次令牌：换档后旧一轮的进度 / 报错 / 收尾不再碰界面
  let benchStarDefaulted = false;       // 本行业的星级档是否已按我司星级设过初值
  // 同行排班（需求 §13.4–§13.6）：谁坐哪个座 → 强 / 中 / 弱 → 优先岗。与基准同一个键（容量档 + 星级档）。
  // 这页只出同行分布，不带「我司」列——我司逐人的三项分项在员工页，那边才有同口径的对比。
  const seatingByKey = ref<Map<string, SeatingSurvey>>(new Map());
  const seatingLoading = ref<{ done: number; total: number } | null>(null);
  const seatingError = ref<string | null>(null);
  /** 优先岗判定的宽严：强人率要高出随机水平多少才算优先岗（默认标准 ≈ 95% 把握） */
  const seatingLevel = ref<SeatingLevel>('standard');
  let seatingController: AbortController | null = null;
  let seatingRun = 0;                     // 排班调研轮次令牌：换档后旧一轮的进度 / 报错 / 收尾不再碰界面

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
  /** 我司星级（本行业时才有）：星级档的默认值 */
  const myRating = computed<number | null>(() => Number(myCompany.value?.rating) || null);
  /** 我司不进自己的基准（§13.3）：只在看本行业时排除 */
  const benchExcludeId = computed<number | null>(() => (isMyIndustry.value ? myCompanyId.value : null));

  /**
   * 容量档选项（0 请求）：阶梯 ∪ 名录里实际出现的档，逐档给同容量 / 合格池 / 未满编 / 0 收入。
   * 池数直接显示在档位按钮上——用户先看清哪一档值得调研，再决定花那 ≈10 次请求。
   */
  const benchCapacityOptions = computed<BenchCapacityOption[]>(() => {
    const t = currentType.value;
    if (!t || !companies.value.length) return [];
    const ladder = capacityLadderOf(t.employees, t.cost).map((l) => l.employees);
    return benchCapacityOptionsOf({
      companies: companies.value, ladder, myCapacity: isMyIndustry.value ? myCapacity.value : null, excludeId: benchExcludeId.value,
    });
  });
  const benchOption = computed<BenchCapacityOption | null>(
    () => benchCapacityOptions.value.find((o) => o.capacity === benchCapacity.value) ?? null,
  );
  /** 当前「容量档 + 星级档」的结果键 */
  const benchKey = computed(() => `${benchCapacity.value ?? 0}:${benchStar.value}`);
  const bench = computed<StaffingSurvey | null>(() => benchByKey.value.get(benchKey.value) ?? null);
  const seating = computed<SeatingSurvey | null>(() => seatingByKey.value.get(benchKey.value) ?? null);
  /** 「调研排班」的请求数上限：Top 5 家 ×（名单 1 次 + 满编每人 1 次），有缓存只会更少 */
  const seatingBudget = computed(() => {
    const pool = benchScope.value?.pool ?? 0;
    return Math.min(CONFIG.SEATING_SAMPLE, pool || CONFIG.SEATING_SAMPLE) * (1 + (benchCapacity.value ?? 0));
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
      const rows = await DB.getAll<{ date: string; profile?: Record<string, unknown> }>('snapshots');
      const latest = rows.sort((a, b) => (a.date < b.date ? 1 : -1))[0];
      const t = Number(latest?.profile?.company_type);
      const cid = companyIdOf(latest?.profile);
      if (cid) myCompanyId.value = cid;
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
      if (!benchStarDefaulted) {                           // 星级档默认 = 我司星级（§13.3）；别的行业不限。选过就不再重置
        benchStar.value = myRating.value ?? 'all';
        benchStarDefaulted = true;
      }
      void prepareBenchStars();
      void hydrateBench(benchCapacity.value ?? 0);
      void hydrateSeating();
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
    benchController?.abort();
    benchLoading.value = null;
    stopSeatingRun();
    benchCapacity.value = capacity;
    benchError.value = null;
    seatingError.value = null;
    benchOpen.value = false;
    void prepareBenchStars();
    if (!benchByKey.value.has(benchKey.value)) void hydrateBench(capacity);
    if (!seatingByKey.value.has(benchKey.value)) void hydrateSeating();
    void loadMyTargets();
  }

  /** 切星级档（§13.3）：正在跑的调研中断（已采样本留在原档的结果里）；换档先吃 7 天缓存，0 请求 */
  function setBenchStar(star: number | 'all'): void {
    if (star === benchStar.value) return;
    benchController?.abort();
    benchLoading.value = null;
    stopSeatingRun();
    benchStar.value = star;
    benchError.value = null;
    seatingError.value = null;
    benchOpen.value = false;
    void prepareBenchStars();
    if (!benchByKey.value.has(benchKey.value)) void hydrateBench(benchCapacity.value ?? 0);
    if (!seatingByKey.value.has(benchKey.value)) void hydrateSeating();
  }

  function resetBench(): void {
    benchController?.abort();
    benchController = null;
    benchByKey.value = new Map();
    benchCapacity.value = null;
    benchStar.value = 'all';
    benchStarDefaulted = false;
    benchStars.value = [];
    benchScope.value = null;
    benchLoading.value = null;
    benchError.value = null;
    benchOpen.value = false;
    myTargets.value = null;
    stopSeatingRun();
    seatingByKey.value = new Map();
    seatingLevel.value = 'standard';
    seatingError.value = null;
  }

  /** 0 请求预热：只看 7 天内的已采样本；池 0 / 名录未同步也记下来，卡片才能说清为什么点不动。 */
  async function hydrateBench(capacity: number): Promise<void> {
    const typeId = detailTypeId.value;
    const key = benchKey.value;
    const star = benchStar.value;
    if (!typeId || !capacity) return;
    const res = await surveyStaffing({
      typeId, capacity, rating: star === 'all' ? null : star, excludeId: benchExcludeId.value, cacheOnly: true,
    }).catch(() => null);
    if (!res || detailTypeId.value !== typeId || benchKey.value !== key) return;
    if (res.sample.length || !res.pool || res.needSync) {
      benchByKey.value = new Map(benchByKey.value).set(key, res);
    }
  }

  /** 0 请求预热排班：只认 7 天内带属性总量的缓存；读不到东西就不落键（保持「还没调研」的样子） */
  async function hydrateSeating(): Promise<void> {
    const typeId = detailTypeId.value;
    const capacity = benchCapacity.value;
    const key = benchKey.value;
    const star = benchStar.value;
    if (!typeId || !capacity) return;
    const res = await runSeatingSurvey({
      typeId, capacity, rating: star === 'all' ? null : star, excludeId: benchExcludeId.value, cacheOnly: true, level: seatingLevel.value,
    }).catch(() => null);
    if (!res || !res.companies || detailTypeId.value !== typeId || benchKey.value !== key) return;
    seatingByKey.value = new Map(seatingByKey.value).set(key, res);
  }

  /** 选中档的排班调研：同一队列取周收入 Top 5 → 逐家名单 + 逐人属性总量 → 强弱档 → 优先岗（口径与员工页同一份） */
  async function surveyIndustrySeating(opts: { force?: boolean } = {}): Promise<void> {
    const typeId = detailTypeId.value;
    const capacity = benchCapacity.value;
    const key = benchKey.value;
    const star = benchStar.value;
    if (!typeId || !capacity || seatingLoading.value) return;
    seatingError.value = null;
    const run = ++seatingRun;
    seatingLoading.value = { done: 0, total: seatingBudget.value };
    seatingController = new AbortController();
    try {
      const res = await runSeatingSurvey({
        typeId, capacity, rating: star === 'all' ? null : star, excludeId: benchExcludeId.value,
        force: !!opts.force, level: seatingLevel.value, signal: seatingController.signal,
        onProgress: (p) => { if (run === seatingRun) seatingLoading.value = p; },
      });
      if (detailTypeId.value === typeId) seatingByKey.value = new Map(seatingByKey.value).set(key, res);
      if (run !== seatingRun) return;
      if (res.needSync) seatingError.value = '本行业名录尚未同步：先同步该行业，再调研排班';
      else if (!res.scope.pool) seatingError.value = `「${cohortScopeLabel(res.scope)}」里没有满编 + 正收入的公司，没有排班可看`;
      else if (res.companies) log.info(`行业 ${typeId} 档 ${capacity} 排班 OK：${cohortScopeLabel(res.scope)}，样本 ${res.sample.length} 家，请求 ${res.requests} 次`);
    } catch (e) {
      if (run === seatingRun) {
        seatingError.value = e instanceof Error ? e.message : String(e);
        log.warn('行业详情排班调研失败', e);
      }
    } finally {
      if (run === seatingRun) {
        seatingLoading.value = null;
        seatingController = null;
      }
    }
  }

  /** 中断排班调研（已采到的属性总量逐公司落盘，下次只补没采的） */
  function abortIndustrySeating(): void {
    seatingController?.abort();
  }

  /** 换档 / 换行业时叫停正在跑的排班调研：结果留在原键下，界面归新档管 */
  function stopSeatingRun(): void {
    seatingController?.abort();
    seatingController = null;
    seatingLoading.value = null;
    seatingRun++;
  }

  /** 切换优先岗判定的宽严：只重算优先岗（纯本地，0 请求），不重采 */
  function setSeatingLevel(level: SeatingLevel): void {
    if (level === seatingLevel.value) return;
    seatingLevel.value = level;
    const cur = seating.value;
    if (!cur?.stats.length) return;
    seatingByKey.value = new Map(seatingByKey.value).set(benchKey.value, {
      ...cur, level, priority: priorityPositions(cur.stats, { level, baseRate: cur.baseRate, sampleCompanies: cur.companies }),
    });
  }

  /** 星级档的池子与口径（0 请求，全部来自本地名录）：星级行按钮的「池 n」、调研按钮能不能点 */
  async function prepareBenchStars(): Promise<void> {
    const typeId = detailTypeId.value;
    const key = benchKey.value;
    const star = benchStar.value;
    if (!typeId || !benchCapacity.value) { benchStars.value = []; benchScope.value = null; return; }
    try {
      const res = await benchStarPools(typeId, benchCapacity.value, {
        rating: star === 'all' ? null : star,
        excludeId: benchExcludeId.value,
      });
      if (benchKey.value !== key || detailTypeId.value !== typeId) return;   // 期间换档 / 换行业：这份口径已过期
      benchStars.value = res?.stars ?? [];
      benchScope.value = res?.scope ?? null;
    } catch (e) {
      log.warn('星级档读取失败', e);
    }
  }

  /** 选中档的调研：同行业 + 同容量 + 满编 + 正收入 + 星级口径 → 周收入 Top 10 → 逐岗共识（口径与员工页同一份） */
  async function surveyIndustryBench(opts: { force?: boolean } = {}): Promise<void> {
    const typeId = detailTypeId.value;
    const capacity = benchCapacity.value;
    const key = benchKey.value;
    const star = benchStar.value;
    if (!typeId || !capacity || benchLoading.value) return;
    benchError.value = null;
    const run = ++benchRun;
    const pool = benchScope.value?.pool ?? 0;
    benchLoading.value = { done: 0, total: pool ? Math.max(1, Math.min(BENCH_SAMPLE, pool)) : BENCH_SAMPLE };
    benchController = new AbortController();
    try {
      const res = await surveyStaffing({
        typeId,
        capacity,
        rating: star === 'all' ? null : star,
        excludeId: benchExcludeId.value,
        force: !!opts.force,
        signal: benchController.signal,
        onProgress: (p) => { if (run === benchRun) benchLoading.value = p; },
      });
      if (detailTypeId.value === typeId) benchByKey.value = new Map(benchByKey.value).set(key, res);
      if (run !== benchRun) return;
      if (!res.needSync && res.sample.length) {
        log.info(`行业 ${typeId} 档 ${capacity} 基准 OK：${cohortScopeLabel(res.scope)}，样本 ${res.sample.length}/${res.pool} 家，失败 ${res.failed}`);
      }
    } catch (e) {
      if (run === benchRun) {
        benchError.value = e instanceof Error ? e.message : String(e);
        log.warn('行业详情基准调研失败', e);
      }
    } finally {
      if (run === benchRun) {
        benchLoading.value = null;
        benchController = null;
      }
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
    benchCapacity, benchStar, benchByKey, benchStars, benchScope, benchLoading, benchError, benchOpen, myTargets,
    seating, seatingByKey, seatingLoading, seatingError, seatingLevel, seatingBudget,
    // computed
    types, currentType, detail, currentWeek, prevWeek, currentMeta, listView, filteredList, sortedList, totals, myCompany, myRank,
    sort, isMyIndustry, myCapacity, myRating, benchCapacityOptions, benchOption, benchKey, bench,
    // actions
    initList, initDetail, syncOne, syncEverything, abort, clearAll, loadPrices, toggleSort, ensureCatalog, detectMyType,
    setBenchCapacity, setBenchStar, surveyIndustryBench, abortIndustryBench, applyIndustryBench, loadMyTargets, hydrateBench,
    surveyIndustrySeating, abortIndustrySeating, setSeatingLevel,
  };
});
