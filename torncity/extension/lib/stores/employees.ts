// 员工页状态与动作（旧 js/pages/employees.js 的 S + load/prepareAuxData/backfillXan/hookRateLimit 的 store 化）
// 变更：渲染触发调用全部消失（Vue 响应式）；updateXanHeader/Cell 就地补丁消失（xan Map 响应式）；
//       computePlan 改为 computed 缓存（旧版每次渲染算两遍）；scrollTop 保持由视图层处理。
import { computed, reactive, ref } from 'vue';
import { defineStore } from 'pinia';
import { CONFIG } from '../core/config';
import { DB, getSetting, setSetting } from '../core/db';
import { API, ApiError } from '../core/api';
import { Xan, type XanRec } from '../modules/xan';
import { pickYesterday, diffEmployees } from '../modules/snapshot';
import { planAllocation, type PlanResult } from '../modules/allocation';
import { todayKey } from '../utils/date';
import { exportCSV as downloadCsv } from '../utils/csv';
import { toast } from '../../components/toast';
import { useAppStore } from './app';
import { cachedCompanyData, getPositionsData, loadStaffing, saveSnapshot } from '../employees/companyData';
import { buildRows, filterSortRows } from '../employees/rows';
import { COLS, COL_TIPS, PAGE_SIZE, DELTA_KEYS, RED_FLAG_TIP } from '../employees/columns';
import { buildCsvRows } from '../employees/csv';
import { useTriSort } from '../ui/triSort';
import type { CellCtx, CompanyData, EmpRow, PosBundle, RawEmployee, StaffingInfo, YesterdayDiff } from '../employees/types';

export { PAGE_SIZE, DELTA_KEYS, RED_FLAG_TIP, COLS, COL_TIPS };

export const useEmployeesStore = defineStore('employees', () => {
  // ── state（对应旧 S 的 23 字段） ──
  const loading = ref(false);
  const stage = ref('');
  const error = ref<Error | null>(null);
  const data = ref<CompanyData | null>(null);
  const pos = ref<PosBundle | null>(null);
  const staffing = ref<StaffingInfo | null>(null);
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
  const rateWait = ref<{ sec: number; retry: number; max: number } | null>(null);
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
        hardPositions: pos.value.adapter.hardPositions || [],
      });
    } catch (e) {
      console.error('[TCM] 分配建议计算失败', e);
      return null;
    }
  });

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
  let rateTimer: ReturnType<typeof setTimeout> | undefined;

  /** 错误码 5 退避回调：顶部横幅「x 秒后自动重试（已重试 n/5）」（§8.2/§8.9）；全局只挂一次 */
  function hookRateLimit() {
    if (API.onRateLimit) return;
    API.onRateLimit = (sec, retry, max) => {
      rateWait.value = { sec, retry, max };
      clearTimeout(rateTimer);
      rateTimer = setTimeout(() => { rateWait.value = null; }, sec * 1000 + 1500);
    };
  }

  /** 主加载流程（旧 load()）：公司数据 → 岗位定义 → 编制 → 快照 → 异步辅助数据 */
  async function load({ force = false } = {}) {
    if (loading.value) return;
    loading.value = true;
    error.value = null;
    hookRateLimit();
    stage.value = '正在获取公司数据（首次直连约 5 秒/请求，走代理可显著加速）…';
    const t0 = performance.now();

    try {
      const d = await cachedCompanyData(force);
      data.value = d;
      updatedTs.value = Date.now();
      console.log(`[TCM] 公司数据 OK，耗时 ${Math.round(performance.now() - t0)}ms，员工 ${d.employees.length} 人`);

      pos.value = await getPositionsData(d.profile.company_type, force);
      staffing.value = await loadStaffing(pos.value, d.profile?.employees?.capacity ?? null);
      console.log(`[TCM] 岗位定义 OK，总耗时 ${Math.round(performance.now() - t0)}ms`);
      await saveSnapshot(d);
      error.value = null;
      void prepareAuxData();   // 异步：阈值 + 昨日对比 + Xan 后台补拉（不阻塞主渲染）

      // 顶栏公司行（旧 updateHeader）
      const app = useAppStore();
      const cap = d.profile?.employees?.capacity;
      app.companyLine = `${d.profile?.name ?? ''} ${d.profile?.rating ?? '?'}★ · ${d.employees.length}${cap ? '/' + cap : ''} 人`;
      app.updatedAt = `更新于 ${new Date().toLocaleTimeString('zh-CN')}`;
    } catch (e) {
      error.value = e as Error;
      console.error('[TCM] 加载失败:', (e as ApiError).kind || '', (e as Error).message, e);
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
    } catch (_) { /* 沿用默认 */ }
    try {
      const snaps = await DB.getAll<{ date: string; ts?: number; employees?: never[] }>('snapshots');
      const yesterday = pickYesterday(snaps, todayKey());
      diff.value = yesterday
        ? { date: yesterday.date, ...diffEmployees(data.value.employees, yesterday.employees as never) }
        : null;
      yEmp.value = yesterday ? new Map((yesterday.employees as never[]).map((y) => [Number((y as { id: number }).id), y])) : null;
      console.log(`[TCM] 昨日快照：${diff.value ? yesterday!.date : '无（今日首次积累）'}`);
    } catch (e) { console.warn('[TCM] 昨日快照读取失败', e); }
    void backfillXan();
  }

  /** Xan 后台补拉：每人 1 次 v1 请求（profile+personalstats），670ms 串行；进度与单元格响应式更新 */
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
    diff, diffOpen, diffOn, yEmp, rateWait, page, updatedTs,
    filters, sort, open, notes,
    // computed
    rows, plan, cellCtx, filtered, pages,
    // actions
    load, refresh, toggleRow, saveNote, saveStaffing, exportCsv, toggleSort, setFilterPos,
  };
});
