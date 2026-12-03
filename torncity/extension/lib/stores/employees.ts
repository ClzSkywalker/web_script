// 员工页状态与动作（旧 js/pages/employees.js 的 S + load/prepareAuxData/backfillXan/hookRateLimit 的 store 化）
// 变更：渲染触发调用全部消失（Vue 响应式）；updateXanHeader/Cell 就地补丁消失（xan Map 响应式）；
//       computePlan 改为 computed 缓存（旧版每次渲染算两遍）；scrollTop 保持由视图层处理。
import { computed, reactive, ref } from 'vue';
import { defineStore } from 'pinia';
import { CONFIG } from '../core/config';
import { DB, getSetting, setSetting } from '../core/db';
import { ApiError } from '../core/api';
import { todayKey } from '../utils/date';
import { exportCSV as downloadCsv } from '../utils/csv';
import { toast } from '../../components/toast';
import { useAppStore } from './app';
import { useTriSort } from '../ui/triSort';
import { logger } from '../core/log';
import { Xan, type XanRec, pickYesterday, diffEmployees, planAllocation, type PlanResult, cachedCompanyData, getPositionsData, loadStaffing, saveSnapshot, buildRows, filterSortRows, COLS, COL_TIPS, PAGE_SIZE, DELTA_KEYS, RED_FLAG_TIP, buildCsvRows, diffTargets, BENCH_SAMPLE, type BenchDiff, type CellCtx, type CompanyData, type EmpRow, type PosBundle, type RawEmployee, type StaffingInfo, type YesterdayDiff } from '../employees';
import { ensureGenericAdapters, surveyStaffing, type StaffingSurvey } from '../app/staffing';

const log = logger('employees');

/** snapshots 表行（saveSnapshot 写入的形态；employees 为当日原始员工行） */
type SnapshotRow = { date: string; ts?: number; employees?: RawEmployee[] };

export { PAGE_SIZE, DELTA_KEYS, RED_FLAG_TIP, COLS, COL_TIPS };

export const useEmployeesStore = defineStore('employees', () => {
  // ── state（对应旧 S 的 23 字段） ──
  const loading = ref(false);
  const stage = ref('');
  const error = ref<Error | null>(null);
  const data = ref<CompanyData | null>(null);
  const pos = ref<PosBundle | null>(null);
  const staffing = ref<StaffingInfo | null>(null);
  // 同行岗位基准（需求 §12）：采样结果 + 进度 + 错误；benchDiff = 共识编制 − 我司现值
  const bench = ref<StaffingSurvey | null>(null);
  const benchLoading = ref<{ done: number; total: number } | null>(null);
  const benchError = ref<string | null>(null);
  const benchOpen = ref(false);          // 证据区（样本公司）展开态
  let benchController: AbortController | null = null;
  const sugOpen = ref(false);          // 建议卡展开态（旧默认折叠）
  const xan = ref(new Map<number, XanRec>());
  const xanLoading = ref(false);
  const xanProgress = ref<{ done: number; total: number } | null>(null);
  const xanRed = ref<number>(CONFIG.XAN_RED_DEFAULT);
  const xanYellow = ref<number>(CONFIG.XAN_YELLOW_DEFAULT);
  const diff = ref<YesterdayDiff | null>(null);
  const diffOpen = ref(false);
  const diffOn = ref(false);           // 表格「对比昨日 ±」开关（§8.8）
  const yEmp = ref<Map<number, RawEmployee> | null>(null);   // 员工ID → 昨日原始行（± 差值列数据源）
  const page = ref(1);                 // 表格分页（>25 行启用，§8.3）
  const updatedTs = ref(0);
  const filters = reactive({ q: '', pos: 'all', red: false });
  const { sort, toggleSort } = useTriSort();
  const open = ref<number | null>(null);   // 展开行员工 ID
  const notes = reactive<Record<number, string>>({});  // player_id → text（编辑中）

  // ── computed（旧版手动重绘链条的响应式替代） ──
  const rows = computed<EmpRow[]>(() => (data.value && pos.value !== null ? buildRows(data.value, pos.value) : []));

  /** 内部重排分配建议（旧 computePlan；computed 缓存替代旧「每次渲染算两遍」） */
  const plan = computed<PlanResult | null>(() => {
    if (!data.value?.employees.length || !pos.value?.adapter || !staffing.value) return null;
    try {
      return planAllocation({
        rows: rows.value,
        posMap: pos.value.map,
        staffing: staffing.value.targets,
      });
    } catch (e) {
      log.error('分配建议计算失败', e);
      return null;
    }
  });

  /** 共识编制 − 我司现值（逐岗；list 取统计表的 catalog 顺序） */
  const benchDiff = computed<BenchDiff[]>(() => {
    const b = bench.value;
    if (!b || !Object.keys(b.targets).length) return [];
    return diffTargets(b.targets, staffing.value?.targets ?? null, b.stats.map((s) => s.name));
  });
  /** 需要写入的变更条数（= 有多少岗和我司现值不同） */
  const benchChanges = computed(() => benchDiff.value.filter((d) => d.delta !== 0).length);

  const cellCtx = computed<CellCtx>(() => {
    // 公司均值效薪比（效薪比列的性价比参照线；仅统计有薪水的员工）
    const eps = rows.value.reduce<number[]>((acc, r) => { if (r.epm != null) acc.push(r.epm); return acc; }, []);
    return {
      xan: xan.value,
      xanLoading: xanLoading.value,
      xanRed: xanRed.value,
      xanYellow: xanYellow.value,
      yEmp: yEmp.value,
      diffOn: diffOn.value,
      avgEpm: eps.length ? eps.reduce((a, b) => a + b, 0) / eps.length : undefined,
    };
  });

  const filtered = computed<EmpRow[]>(() => filterSortRows(rows.value, { ...filters }, { ...sort }, COLS, cellCtx.value));
  const pages = computed(() => Math.max(1, Math.ceil(filtered.value.length / PAGE_SIZE)));

  // ── actions ──

  /** 主加载流程（旧 load()）：公司数据 → 岗位定义 → 编制 → 快照 → 异步辅助数据 */
  async function load({ force = false } = {}) {
    if (loading.value) return;
    loading.value = true;
    error.value = null;
    useAppStore().hookRateLimit();        // 全局限速横幅（App.vue 顶部）
    stage.value = '正在获取公司数据（首次直连约 5 秒/请求，走代理可显著加速）…';
    const t0 = performance.now();

    try {
      const d = await cachedCompanyData(force);
      data.value = d;
      await ensureGenericAdapters();      // 需求 §12.9：catalog 39 类通用适配器（幂等，0 请求）
      updatedTs.value = Date.now();
      log.info(`公司数据 OK，耗时 ${Math.round(performance.now() - t0)}ms，员工 ${d.employees.length} 人`);

      pos.value = await getPositionsData(d.profile.company_type, force);
      staffing.value = await loadStaffing(pos.value, d.profile?.employees?.capacity ?? null);
      log.info(`岗位定义 OK，总耗时 ${Math.round(performance.now() - t0)}ms`);
      await saveSnapshot(d);
      error.value = null;
      void prepareAuxData();   // 异步：阈值 + 昨日对比 + Xan 后台补拉（不阻塞主渲染）
      void surveyBench({ cacheOnly: true });   // 进页只读 7 天缓存、零请求；没有缓存就等用户点「调研」

      // 顶栏公司行（旧 updateHeader）
      const app = useAppStore();
      const cap = d.profile?.employees?.capacity;
      app.companyLine = `${d.profile?.name ?? ''} ${d.profile?.rating ?? '?'}★ · ${d.employees.length}${cap ? '/' + cap : ''} 人`;
      app.updatedAt = `更新于 ${new Date().toLocaleTimeString('zh-CN')}`;
    } catch (e) {
      error.value = e as Error;
      log.error('加载失败:', (e as ApiError).kind || '', (e as Error).message, e);
    }
    loading.value = false;
    stage.value = '';
  }

  function refresh() { return load({ force: true }); }

  /** 异步辅助数据：阈值 → 昨日 diff → Xan 后台补拉（均不阻塞主渲染） */
  async function prepareAuxData() {
    if (!data.value) return;
    try {
      xanRed.value = Number(await getSetting('xanRed', CONFIG.XAN_RED_DEFAULT)) || CONFIG.XAN_RED_DEFAULT;
      xanYellow.value = Number(await getSetting('xanYellow', CONFIG.XAN_YELLOW_DEFAULT)) || CONFIG.XAN_YELLOW_DEFAULT;
    } catch (e) { log.warn('Xan 阈值读取失败，沿用默认值', e); }
    try {
      const snaps = await DB.getAll<SnapshotRow>('snapshots');
      const yesterday = pickYesterday(snaps, todayKey());
      const yRows = yesterday?.employees ?? null;
      diff.value = yesterday && yRows
        ? { date: yesterday.date, ...diffEmployees(data.value.employees, yRows) }
        : null;
      yEmp.value = yRows ? new Map(yRows.map((y) => [Number(y.id), y])) : null;
      log.info(`昨日快照：${diff.value ? yesterday?.date ?? '—' : '无（今日首次积累）'}`);
    } catch (e) { log.warn('昨日快照读取失败', e); }
  }

  /**
   * Xan 补拉（手动触发，工具条按钮）：每人 1 次 v1 请求（profile+personalstats），1000ms 串行。
   * 以前每次进员工页都自动跑——18 人≈12 秒、18 次请求，在 100/分 的配额里没有意义，
   * 当天已缓存的员工本来也会命中，真正需要的是「用户决定什么时候花这 N 次请求」。
   */
  async function backfillXan() {
    if (!data.value?.employees.length || xanLoading.value) return;
    xanLoading.value = true;
    try {
      const ids = data.value.employees.map((e) => e.id);
      const m = await Xan.backfill(ids, {
        onProgress: (done, total, rec) => {
          xanProgress.value = total > 0 ? { done, total } : null;
          if (rec) xan.value.set(rec.player_id, rec);   // 响应式：单元格即时更新（替代旧就地 innerHTML 补丁）
        },
      });
      xan.value = m;
    } finally {
      xanLoading.value = false;
      xanProgress.value = null;
    }
  }

  /** 行展开：懒加载备注（旧 bindEvents 行点击逻辑） */
  async function toggleRow(id: number) {
    if (open.value === id) { open.value = null; return; }
    open.value = id;
    if (notes[id] === undefined) {
      const rec = await DB.get<{ player_id: number; text: string }>('employee_notes', id);
      notes[id] = rec?.text ?? '';
    }
  }

  /** 备注保存（组件侧 500ms 防抖后调用） */
  async function saveNote(id: number, text: string) {
    notes[id] = text;
    await DB.put('employee_notes', { player_id: id, text, updated: Date.now() });
  }

  /** 编制编辑器保存（旧 openStaffingEditor #stf-save 逻辑；键与读取端同构：staffing.<typeId>.<容量档>） */
  async function saveStaffing(cap: number, targets: Record<string, number>): Promise<boolean> {
    const sum = Object.values(targets).reduce((s, v) => s + v, 0);
    if (cap && sum > cap) { toast(`目标合计 ${sum} 超出容量 ${cap}，请调整`, 'error'); return false; }
    const adapter = pos.value?.adapter;
    if (!adapter) return false;
    await setSetting(`staffing.${adapter.typeId}.${cap}`, targets);
    toast('编制已保存（本机）', 'success');
    staffing.value = await loadStaffing(pos.value, data.value?.profile?.employees?.capacity ?? null);
    return true;
  }

  /**
   * 同行岗位基准调研（需求 §12.4）：同行业 + 同容量的周收入 Top 10，逐家拉岗位构成。
   * cacheOnly=true 时不发请求（进页先出上次的基准）；force=true 时无视缓存重采。
   */
  async function surveyBench(opts: { cacheOnly?: boolean; force?: boolean } = {}): Promise<void> {
    const d = data.value;
    const capacity = Number(d?.profile?.employees?.capacity) || null;
    const typeId = Number(d?.typeId ?? pos.value?.adapter?.typeId) || 0;
    if (!d || !capacity || !typeId) return;
    if (benchLoading.value) return;
    if (opts.cacheOnly && bench.value && bench.value.typeId === typeId && bench.value.capacity === capacity) return;
    benchError.value = null;
    benchLoading.value = { done: 0, total: BENCH_SAMPLE };
    benchController = new AbortController();
    try {
      const res = await surveyStaffing({
        typeId,
        capacity,
        force: !!opts.force,
        cacheOnly: !!opts.cacheOnly,
        signal: benchController.signal,
        onProgress: (p) => { benchLoading.value = p; },
      });
      bench.value = res;
      if (!opts.cacheOnly) {
        if (res.needSync) benchError.value = '本行业名录尚未同步：先到「行业分析」同步该行业，再回来调研';
        else if (!res.sample.length) benchError.value = '同容量队列里没有可采样的公司（该容量档可能只有你自己）';
        else log.info(`同行基准 OK：样本 ${res.sample.length} 家，队列 ${res.cohortSize} 家，失败 ${res.failed}`);
      }
    } catch (e) {
      benchError.value = e instanceof Error ? e.message : String(e);
      log.warn('同行基准调研失败', e);
    } finally {
      benchLoading.value = null;
      benchController = null;
    }
  }

  /** 中断调研（已采样本保留，可先用已有样本出低可信结果） */
  function benchAbort(): void {
    benchController?.abort();
  }

  /** 把共识编制写入本机编制目标（随后 §6 建议卡自动重算） */
  async function applyBench(): Promise<boolean> {
    const b = bench.value;
    const capacity = Number(data.value?.profile?.employees?.capacity) || null;
    if (!b || !capacity || !Object.keys(b.targets).length) return false;
    return saveStaffing(capacity, b.targets);
  }

  /** CSV 导出（当前筛选全集，非当前页） */
  function exportCsv() {
    const { headers, data: csvData } = buildCsvRows(filtered.value, cellCtx.value);
    downloadCsv(headers, csvData, `mining_employees_${todayKey()}.csv`);
    toast('CSV 已导出', 'success');
  }

  /** 三态排序切换已收敛至 useTriSort（lib/ui/triSort.ts） */

  function setFilterPos(v: string) { filters.pos = v; page.value = 1; }

  return {
    // state
    loading, stage, error, data, pos, staffing, sugOpen,
    xan, xanLoading, xanProgress, xanRed, xanYellow,
    diff, diffOpen, diffOn, yEmp, page, updatedTs,
    bench, benchLoading, benchError, benchOpen,
    filters, sort, open, notes,
    // computed
    rows, plan, cellCtx, filtered, pages, benchDiff, benchChanges,
    // actions
    load, refresh, backfillXan, toggleRow, saveNote, saveStaffing, exportCsv, toggleSort, setFilterPos,
    surveyBench, benchAbort, applyBench,
  };
});
