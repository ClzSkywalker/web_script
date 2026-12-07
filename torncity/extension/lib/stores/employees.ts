// 员工页状态与动作（旧 js/pages/employees.js 的 S + load/prepareAuxData/backfillXan/hookRateLimit 的 store 化）
// 变更：渲染触发调用全部消失（Vue 响应式）；updateXanHeader/Cell 就地补丁消失（xan Map 响应式）；
//       computePlan 改为 computed 缓存（旧版每次渲染算两遍）；scrollTop 保持由视图层处理。
import { computed, reactive, ref } from 'vue';
import { defineStore } from 'pinia';
import { fmtTimeSecMs } from '../utils/format';
import { CONFIG } from '../core/config';
import { DB, getSetting, setSetting } from '../core/db';
import { ApiError } from '../core/api';
import { todayKey } from '../utils/date';
import { exportCSV as downloadCsv } from '../utils/csv';
import { toast } from '../../components/toast';
import { useAppStore } from './app';
import { useTriSort } from '../ui/triSort';
import { logger } from '../core/log';
import { Xan, type XanRec, settlePair, planAllocation, type PlanResult, type PriorityRow, type SnapshotRecord, cachedCompanyData, getPositionsData, loadStaffing, saveSnapshot, buildRows, filterSortRows, COLS, COL_TIPS, PAGE_SIZE, DELTA_KEYS, RED_FLAG_TIP, buildCsvRows, cohortScopeLabel, companyIdOf, diffTargets, mySeatStats, priorityPositions, BENCH_SAMPLE, type BenchDiff, type CellCtx, type CohortScope, type CompanyData, type EmpRow, type MySeatStat, type PosBundle, type RawEmployee, type SeatingLevel, type StaffingInfo, type StarPool, type YesterdayDiff } from '../employees';
import { benchStarPools, ensureGenericAdapters, surveyStaffing, type StaffingSurvey } from '../app/staffing';
import { surveySeating as runSeatingSurvey, type SeatingSurvey } from '../app/peerSeating';

const log = logger('employees');

/** snapshots 表行：v0.15.10 起带 settled（跨天后首次加载的冻结快照）；升级前写入的旧行没有，读取处按可选处理 */
type SnapshotRow = Partial<SnapshotRecord> & { date: string };

export { PAGE_SIZE, DELTA_KEYS, RED_FLAG_TIP, COLS, COL_TIPS };

export const useEmployeesStore = defineStore('employees', () => {
  // ── state（对应旧 S 的 23 字段） ──
  const loading = ref(false);
  const stage = ref('');
  const error = ref<Error | null>(null);
  const data = ref<CompanyData | null>(null);
  const pos = ref<PosBundle | null>(null);
  const staffing = ref<StaffingInfo | null>(null);
  // 同行岗位基准（需求 §12 / §13.3）：结果按「容量档 + 星级档」缓存；benchDiff = 共识编制 − 我司现值
  /** 星级档：数字 = 只看该星级（同星池不足 5 家自动放宽到相邻 1 星）；'all' = 不限星级（§12.3 原口径） */
  const benchStar = ref<number | 'all'>('all');
  const benchByKey = ref<Map<string, StaffingSurvey>>(new Map());   // key = `${typeId}:${容量}:${星级档}`
  /** 本地名录按星级的合格池家数（0 请求）与当前口径——星级行按钮与调研按钮的可用性都看它 */
  const benchStars = ref<StarPool[]>([]);
  const benchScope = ref<CohortScope | null>(null);
  let benchStarTouched = false;         // 用户手动选过星级档后，刷新不再重置回我司星级
  let benchRun = 0;                     // 调研轮次令牌：换档后旧一轮的进度 / 报错 / 收尾不再碰界面
  const benchLoading = ref<{ done: number; total: number } | null>(null);
  const benchError = ref<string | null>(null);
  const benchOpen = ref(false);          // 证据区（样本公司）展开态
  /** 基准卡整卡正文展开态（默认收起 = 只留标题行，把高度让给主表）。证据区 benchOpen 是正文里更进一层的折叠 */
  const benchBodyOpen = ref(false);
  let benchController: AbortController | null = null;
  // 同行排班（需求 §13.4–§13.6）：谁坐哪个座 → 强 / 中 / 弱 → 优先岗。结果与基准同一个键（行业 + 容量档 + 星级档）
  const seatingByKey = ref<Map<string, SeatingSurvey>>(new Map());
  const seatingLoading = ref<{ done: number; total: number } | null>(null);
  const seatingError = ref<string | null>(null);
  /** 优先岗判定的宽严：强人率要高出随机水平多少才算优先岗（默认标准 ≈ 95% 把握） */
  const seatingLevel = ref<SeatingLevel>('standard');
  let seatingController: AbortController | null = null;
  let seatingRun = 0;                     // 排班调研轮次令牌：换档后旧一轮的进度 / 报错 / 收尾不再碰界面
  const sugOpen = ref(false);          // 建议卡展开态（默认收起 = 只留标题行；展开才出明细与各口径说明）
  const xan = ref(new Map<number, XanRec>());
  const xanLoading = ref(false);
  const xanProgress = ref<{ done: number; total: number } | null>(null);
  const xanRed = ref<number>(CONFIG.XAN_RED_DEFAULT);
  const xanYellow = ref<number>(CONFIG.XAN_YELLOW_DEFAULT);
  const diff = ref<YesterdayDiff | null>(null);
  const diffOpen = ref(false);
  const diffOn = ref(false);           // 表格「对比跨天前 ±」开关（§8.8）
  const yEmp = ref<Map<number, RawEmployee> | null>(null);   // 员工ID → 跨天前快照的原始行（± 差值列数据源）
  const page = ref(1);                 // 表格分页（>25 行启用，§8.3）
  const updatedTs = ref(0);
  const filters = reactive({ q: '', pos: 'all', red: false });
  const { sort, toggleSort } = useTriSort();
  const open = ref<number | null>(null);   // 展开行员工 ID
  const notes = reactive<Record<number, string>>({});  // player_id → text（编辑中）

  // ── computed（旧版手动重绘链条的响应式替代） ──
  const rows = computed<EmpRow[]>(() => (data.value && pos.value !== null ? buildRows(data.value, pos.value) : []));

  const seating = computed<SeatingSurvey | null>(() => seatingByKey.value.get(benchKey.value) ?? null);
  /** 优先岗（需求 §13.6）：由同行排班调研的数据排出（lib/app/peerSeating），不是人工标的；
   *  没有调研 / 数据不足 = 空数组 → planAllocation 走原口径，与改动前逐人一致 */
  const benchPriority = computed<PriorityRow[]>(() => seating.value?.priority ?? []);
  /** 我司逐岗：达标（精确拟合，我司有三项分项）+ 强弱档（与同行同口径），排班表「我司」列用 */
  const mySeating = computed<Record<string, MySeatStat> | null>(() =>
    (pos.value && rows.value.length ? mySeatStats(rows.value, pos.value.map) : null));
  /** 「调研排班」的请求数上限：Top 5 家 ×（名单 1 次 + 满编每人 1 次），有缓存只会更少 */
  const seatingBudget = computed(() => {
    const pool = benchScope.value?.pool ?? 0;
    return Math.min(CONFIG.SEATING_SAMPLE, pool || CONFIG.SEATING_SAMPLE) * (1 + benchCapacity.value);
  });

  /** 内部重排分配建议（旧 computePlan；computed 缓存替代旧「每次渲染算两遍」） */
  const plan = computed<PlanResult | null>(() => {
    if (!data.value?.employees.length || !pos.value?.adapter || !staffing.value) return null;
    try {
      return planAllocation({
        rows: rows.value,
        posMap: pos.value.map,
        staffing: staffing.value.targets,
        priority: benchPriority.value,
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

  // ── 同行基准的档位（§13.3）：容量档必然是我司容量；星级档默认我司星级 ──
  const typeId = computed(() => Number(data.value?.typeId ?? pos.value?.adapter?.typeId) || 0);
  const benchCapacity = computed(() => Number(data.value?.profile?.employees?.capacity) || 0);
  const myCompanyId = computed<number | null>(() => companyIdOf(data.value?.profile));
  const myRating = computed<number | null>(() => {
    const n = Number(data.value?.profile?.rating);
    return Number.isInteger(n) && n > 0 ? n : null;
  });
  const benchKey = computed(() => `${typeId.value}:${benchCapacity.value}:${benchStar.value}`);
  const bench = computed<StaffingSurvey | null>(() => benchByKey.value.get(benchKey.value) ?? null);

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
      void prepareAuxData();   // 异步：阈值 + 跨天前后对比 + Xan 后台补拉（不阻塞主渲染）
      if (!benchStarTouched) benchStar.value = myRating.value ?? 'all';   // 星级档默认 = 我司星级（§13.3）
      void prepareBenchStars();
      void surveyBench({ cacheOnly: true });   // 进页只读 7 天缓存、零请求；没有缓存就等用户点「调研」
      void surveySeating({ cacheOnly: true });

      // 顶栏公司行（旧 updateHeader）
      const app = useAppStore();
      const cap = d.profile?.employees?.capacity;
      app.companyLine = `${d.profile?.name ?? ''} ${d.profile?.rating ?? '?'}★ · ${d.employees.length}${cap ? '/' + cap : ''} 人`;
      app.updatedAt = `更新于 ${fmtTimeSecMs(Date.now())}`;
    } catch (e) {
      error.value = e as Error;
      log.error('加载失败:', (e as ApiError).kind || '', (e as Error).message, e);
    }
    loading.value = false;
    stage.value = '';
  }

  function refresh() { return load({ force: true }); }

  /** 异步辅助数据：阈值 → 跨天前后对比 → Xan 后台补拉（均不阻塞主渲染） */
  async function prepareAuxData() {
    const d = data.value;
    if (!d) return;
    try {
      xanRed.value = Number(await getSetting('xanRed', CONFIG.XAN_RED_DEFAULT)) || CONFIG.XAN_RED_DEFAULT;
      xanYellow.value = Number(await getSetting('xanYellow', CONFIG.XAN_YELLOW_DEFAULT)) || CONFIG.XAN_YELLOW_DEFAULT;
    } catch (e) { log.warn('Xan 阈值读取失败，沿用默认值', e); }
    try {
      const snaps = await DB.getAll<SnapshotRow>('snapshots');
      // 当前数据按「抓取时刻」归属 Torn 日（与 saveSnapshot 同一条线）：页面常驻时 24h 内存缓存可能跨过日界，
      // 按 now 归属会把跨天前的旧数据当成跨天后，对比卡的「跨天后」就名不副实。
      const liveTs = d.fetchedAt || Date.now();
      const curKey = todayKey(new Date(liveTs));
      const pair = settlePair(snaps, curKey, d.employees, liveTs);
      const yRows = pair.before?.employees ?? null;
      diff.value = pair.diff
        ? {
          ...pair.diff, beforeTs: pair.beforeTs, afterTs: pair.afterTs,
          settleCount: pair.settleCount, settledAt: pair.settledAt, live: pair.live,
        }
        : null;
      yEmp.value = yRows ? new Map(yRows.map((y) => [Number(y.id), y])) : null;
      log.info(pair.diff
        ? `跨天前后对比：跨天前 ${pair.before?.date ?? '—'} → 跨天后（Torn 日 ${curKey}），跨 ${pair.settleCount} 次日界`
        : '跨天前后对比：没有更早的快照（首次积累）');
    } catch (e) { log.warn('跨天前后对比读取失败', e); }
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
   * 同行岗位基准调研（需求 §12.4 / §13.3）：同行业 + 同容量 + 星级口径 的周收入 Top 10，逐家拉岗位构成。
   * cacheOnly=true 时不发请求（进页先出上次的基准）；force=true 时无视缓存重采。
   * 结果按「行业 + 容量档 + 星级档」记键：换星级档不覆盖别档的结果。
   */
  async function surveyBench(opts: { cacheOnly?: boolean; force?: boolean } = {}): Promise<void> {
    const key = benchKey.value;
    if (!data.value || !benchCapacity.value || !typeId.value) return;
    if (benchLoading.value) return;
    if (opts.cacheOnly && benchByKey.value.has(key)) return;
    benchError.value = null;
    const star = benchStar.value;
    const run = ++benchRun;                 // 本轮令牌：换档后旧一轮的进度 / 收尾不再碰界面
    // 口径已算出来就按「池内取 Top 10」报进度；还没算出来先按固定样本量
    const pool = benchScope.value?.pool ?? 0;
    benchLoading.value = { done: 0, total: pool ? Math.max(1, Math.min(BENCH_SAMPLE, pool)) : BENCH_SAMPLE };
    benchController = new AbortController();
    try {
      const res = await surveyStaffing({
        typeId: typeId.value,
        capacity: benchCapacity.value,
        rating: star === 'all' ? null : star,
        excludeId: myCompanyId.value,
        force: !!opts.force,
        cacheOnly: !!opts.cacheOnly,
        signal: benchController.signal,
        onProgress: (p) => { if (run === benchRun) benchLoading.value = p; },
      });
      // 进页读缓存读不到样本就不落键：池里有公司却存了一份空结果，卡片会把「还没调研」说成「暂无其他公司可取」（与行业页同一口径）
      if (!opts.cacheOnly || res.sample.length || !res.pool || res.needSync) {
        benchByKey.value = new Map(benchByKey.value).set(key, res);
      }
      if (run !== benchRun) return;        // 换档期间的收尾：结果留在原键下，界面归新一轮管
      benchScope.value = res.scope;
      if (!opts.cacheOnly) {
        if (res.needSync) benchError.value = '本行业名录尚未同步：先到「行业分析」同步该行业，再回来调研';
        else if (!res.sample.length && !res.pool) benchError.value = `「${cohortScopeLabel(res.scope)}」里没有满编 + 正收入的其他公司：换一个星级档，或选「不限」`;
        else if (!res.sample.length) benchError.value = `${cohortScopeLabel(res.scope)}：池里有 ${res.pool} 家，但没有采到样本`;
        else log.info(`同行基准 OK：${cohortScopeLabel(res.scope)}，样本 ${res.sample.length} 家，失败 ${res.failed}`);
      }
    } catch (e) {
      if (run === benchRun) {
        benchError.value = e instanceof Error ? e.message : String(e);
        log.warn('同行基准调研失败', e);
      }
    } finally {
      if (run === benchRun) {
        benchLoading.value = null;
        benchController = null;
      }
    }
  }

  /** 星级档的池子与口径（0 请求，全部来自本地名录）：星级行按钮的「池 n」、调研按钮能不能点 */
  async function prepareBenchStars(): Promise<void> {
    const at = benchKey.value;
    const star = benchStar.value;
    if (!typeId.value || !benchCapacity.value) { benchStars.value = []; benchScope.value = null; return; }
    try {
      const res = await benchStarPools(typeId.value, benchCapacity.value, {
        rating: star === 'all' ? null : star,
        excludeId: myCompanyId.value,
      });
      if (benchKey.value !== at) return;                 // 期间档位变了：这份口径已过期，丢弃
      benchStars.value = res?.stars ?? [];
      benchScope.value = res?.scope ?? null;
    } catch (e) {
      log.warn('星级档读取失败', e);
    }
  }

  /** 切星级档（§13.3）：正在跑的调研中断（已采样本留在原档的结果里）；换档先吃 7 天缓存，0 请求 */
  function setBenchStar(star: number | 'all'): void {
    if (star === benchStar.value) return;
    benchController?.abort();
    benchLoading.value = null;             // 让新一轮能立刻起跑；旧一轮的收尾被令牌挡住
    seatingController?.abort();
    seatingLoading.value = null;
    seatingRun++;                          // 旧一轮的排班调研到此为止：结果留在原档，界面归新档管
    benchStarTouched = true;
    benchStar.value = star;
    benchError.value = null;
    seatingError.value = null;
    benchOpen.value = false;
    void prepareBenchStars();
    void surveyBench({ cacheOnly: true });
    void surveySeating({ cacheOnly: true });
  }

  /**
   * 同行排班调研（需求 §13.4）：与基准同一队列取周收入 Top 5，逐家名单 + 逐人属性总量 → 司内强弱档 → 逐岗强人率 → 优先岗。
   * cacheOnly=true 只读 7 天缓存（进页 / 换档先出上次的结果，0 请求）；force=true 无视缓存重采。
   * 没采完（中断 / 上限 / 被拒 / 连续取不到）不抛：已采的照常出结果，原因写进 seating.stopReason 由卡片显示。
   */
  async function surveySeating(opts: { cacheOnly?: boolean; force?: boolean } = {}): Promise<void> {
    const key = benchKey.value;
    if (!data.value || !benchCapacity.value || !typeId.value) return;
    if (seatingLoading.value) return;
    if (opts.cacheOnly && seatingByKey.value.has(key)) return;
    seatingError.value = null;
    const star = benchStar.value;
    const run = ++seatingRun;
    seatingLoading.value = { done: 0, total: seatingBudget.value };
    seatingController = new AbortController();
    try {
      const res = await runSeatingSurvey({
        typeId: typeId.value,
        capacity: benchCapacity.value,
        rating: star === 'all' ? null : star,
        excludeId: myCompanyId.value,
        force: !!opts.force,
        cacheOnly: !!opts.cacheOnly,
        level: seatingLevel.value,
        signal: seatingController.signal,
        onProgress: (p) => { if (run === seatingRun) seatingLoading.value = p; },
      });
      // 读缓存读不到东西就不落键（保持「还没调研」的样子）；真跑过一轮的结果（哪怕没采完）都留着，原因随结果走
      if (!opts.cacheOnly || res.companies) seatingByKey.value = new Map(seatingByKey.value).set(key, res);
      if (run !== seatingRun) return;       // 换档期间的收尾：结果留在原键下，界面归新一轮管
      if (!opts.cacheOnly) {
        if (res.needSync) seatingError.value = '本行业名录尚未同步：先到「行业分析」同步该行业，再回来调研排班';
        else if (!res.scope.pool) seatingError.value = `「${cohortScopeLabel(res.scope)}」里没有满编 + 正收入的其他公司，没有排班可看`;
        else if (res.companies) log.info(`同行排班 OK：${cohortScopeLabel(res.scope)}，样本 ${res.sample.length} 家，请求 ${res.requests} 次${res.truncated ? '（未采完）' : ''}`);
      }
    } catch (e) {
      if (run === seatingRun) {
        seatingError.value = e instanceof Error ? e.message : String(e);
        log.warn('同行排班调研失败', e);
      }
    } finally {
      if (run === seatingRun) {
        seatingLoading.value = null;
        seatingController = null;
      }
    }
  }

  /** 中断排班调研（已采到的属性总量逐公司落盘，下次只补没采的） */
  function seatingAbort(): void {
    seatingController?.abort();
  }

  /** 切换优先岗判定的宽严：只重算优先岗（纯本地，0 请求），不重采 */
  function setSeatingLevel(level: SeatingLevel): void {
    if (level === seatingLevel.value) return;
    seatingLevel.value = level;
    const s = seating.value;
    if (!s?.stats.length) return;
    seatingByKey.value = new Map(seatingByKey.value).set(benchKey.value, {
      ...s, level, priority: priorityPositions(s.stats, { level, baseRate: s.baseRate, sampleCompanies: s.companies }),
    });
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
    bench, benchLoading, benchError, benchOpen, benchBodyOpen, benchStar, benchByKey, benchStars, benchScope, benchPriority, benchCapacity, myCompanyId, myRating,
    seating, seatingByKey, seatingLoading, seatingError, seatingLevel, seatingBudget, mySeating,
    filters, sort, open, notes,
    // computed
    rows, plan, cellCtx, filtered, pages, benchDiff, benchChanges,
    // actions
    load, refresh, backfillXan, toggleRow, saveNote, saveStaffing, exportCsv, toggleSort, setFilterPos,
    surveyBench, benchAbort, applyBench, setBenchStar, surveySeating, seatingAbort, setSeatingLevel,
  };
});
