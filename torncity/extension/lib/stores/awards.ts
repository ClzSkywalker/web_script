// 荣誉奖项页状态：目录/词典加载 + 清单/进度缓存编排 + 视图模型（筛选/分组/排序）
// 业务口径见 docs/荣誉奖项/需求文档.md（D1 刷新策略 / D3 排序 / D8 类别按钮条）；
// 数据流：lib/awards（域）→ 本 store → views/AwardsView.vue。
import { computed, reactive, ref } from 'vue';
import { defineStore } from 'pinia';
import { toast } from '../../components/toast';
import {
  buildBlocks, buildViews, catsOf, displayCats as displayCatsOf, fetchRosterAll, filterAwards,
  loadCatalog, loadDict, loadProgressCached, lookupName, peekProgress, progressToMap, retryFailed,
  type AwardKind, type AwardState, type AwardsCatalog, type AwardsDict, type CategoryBlock,
  type ProgressData, type RosterData,
} from '../awards';

const DAY_MS = 24 * 60 * 60 * 1000;

/** AwardsCatalog 按类型取列表（目录键是复数 honors/medals，AwardKind 是单数） */
const catList = (c: AwardsCatalog, k: AwardKind) => (k === 'honor' ? c.honors : c.medals);

export const useAwardsStore = defineStore('awards', () => {
  // ── 视图状态 ──
  const kind = ref<AwardKind>('honor');
  const cat = ref<string>('all');
  const sortMode = ref<'group' | 'rarity'>('group');
  const filters = reactive({
    states: new Set<AwardState>(),
    rarities: new Set<number>(),
    q: '',
  });

  // ── 数据 ──
  const catalog = ref<AwardsCatalog | null>(null);
  const catalogError = ref<string | null>(null);
  const dict = ref<AwardsDict>({});
  const dictFailed = ref(false);
  const roster = ref<RosterData | null>(null);
  /** roster 拉取失败标记（2026-12-07：原实现静默吞错 → 汇总全 0 且无任何提示，用户实测反馈） */
  const rosterFailed = ref(false);
  const progress = reactive<Record<AwardKind, ProgressData | null>>({ honor: null, medal: null });

  // ── 刷新状态（I6：n/25 动画 + 可取消；I8 首次建档不阻塞交互） ──
  const refreshing = ref(false);
  const step = reactive({ done: 0, total: 0 });
  let cancelFlag = false;

  // ── 视图模型（computed 纯派生，零请求） ──
  const views = computed(() => {
    if (!catalog.value || !roster.value) return [];
    const p = progress[kind.value];
    return buildViews(kind.value, catList(catalog.value, kind.value), rosterMap(), progressToMap(p), dict.value);
  });
  const filtered = computed(() => filterAwards(views.value, filters));
  // 展示类别（目录枚举）——按钮条与区块用它；进度拉取类别（user 端点枚举）只在 api.ts 里用
  const displayCats = computed<string[]>(() =>
    catalog.value ? displayCatsOf(kind.value, catList(catalog.value, kind.value)) : []);
  const blocks = computed<CategoryBlock[]>(() => {
    const cats = cat.value === 'all' ? displayCats.value : [cat.value];
    return buildBlocks(kind.value, filtered.value, cats, sortMode.value);
  });

  function rosterMap(): Map<number, number> {
    const m = new Map<number, number>();
    if (roster.value) for (const r of roster.value[kind.value]) m.set(r.id, r.ts);
    return m;
  }

  /** 单类型已解锁并集：roster（权威解锁时间）∪ 进度缓存 unlocked（roster 拉挂时兜底，2026-12-07 修正）。
   *  卡片解锁态 = 这两个来源的并集（buildViews），汇总/切换按钮必须同源——否则 roster 请求失败时
   *  会出现「卡片一堆已解锁、汇总全 0」的自相矛盾（用户实测反馈）。返回 目录内命中数 + 并集 id→ts。 */
  function unlockedUnion(kind: AwardKind): { count: number; tsById: Map<number, number> } {
    const tsById = new Map<number, number>();
    if (roster.value) for (const r of roster.value[kind]) tsById.set(r.id, r.ts);
    const p = progress[kind];
    if (p) {
      for (const d of Object.values(p.items)) {
        if (d.unlocked && d.ts != null && !tsById.has(d.id)) tsById.set(d.id, d.ts);
      }
    }
    const list = catalog.value ? catList(catalog.value, kind) : [];
    let count = 0;
    for (const e of list) if (tsById.has(e.id)) count++;
    return { count, tsById };
  }

  /** 汇总条（精简版 D8）：两类型完成度 = 解锁并集对目录计数（与卡片同源）；最近解锁跨类型取最大 ts */
  const summary = computed(() => {
    const c = catalog.value;
    const honor = unlockedUnion('honor');
    const medal = unlockedUnion('medal');
    let recent: { id: number; kind: AwardKind; ts: number; nameZh: string } | null = null;
    if (c) {
      for (const [k, tsById] of [['honor', honor.tsById], ['medal', medal.tsById]] as const) {
        for (const [id, ts] of tsById) {
          if (!recent || ts > recent.ts) {
            const entry = catList(c, k).find((e) => e.id === id);
            recent = { id, kind: k, ts, nameZh: entry ? lookupName(dict.value, k, entry.id, entry.name).zh : `#${id}` };
          }
        }
      }
    }
    const honorAll = c?.honors.length ?? 0;
    const medalAll = c?.medals.length ?? 0;
    const total = honorAll + medalAll;
    return {
      honorGot: honor.count, honorAll, medalGot: medal.count, medalAll,
      pctTotal: total ? Math.round(((honor.count + medal.count) / total) * 1000) / 10 : 0,
      recent,
    };
  });

  /** 进度新鲜度与状态（实机核对选择器 data-state） */
  const lastFullAt = computed(() => progress[kind.value]?.at ?? 0);
  const failedCats = computed(() => progress[kind.value]?.failed ?? []);
  const dataState = computed<'idle' | 'loading' | 'partial' | 'done' | 'error'>(() => {
    if (catalogError.value) return 'error';
    if (refreshing.value) return 'loading';
    if (failedCats.value.length) return 'partial';
    if (progress[kind.value]) return 'done';
    return 'idle';
  });

  // ── actions ──

  /** roster 兜底重试：init 拉挂后，切类型 / 进度刷新完成时补一枪（cache 单飞防重复发车） */
  async function ensureRoster() {
    if (roster.value) return;
    const prev = roster.value;
    try {
      roster.value = await fetchRosterAll();
      rosterFailed.value = false;
    } catch {
      roster.value = prev;
      rosterFailed.value = true;
    }
  }

  /** 页面初始化（I8）：目录/词典（打包）→ 清单缓存 → 进度缓存 → >24h 静默补刷。
   *  目录加载失败时允许重试（构建产物补齐后点「重试加载」），成功后幂等返回。 */
  async function init() {
    if (catalog.value && roster.value) return;
    try {
      catalog.value = await loadCatalog();
      catalogError.value = null;
    } catch (e) {
      catalogError.value = e instanceof Error ? e.message : String(e);
      return;   // 目录是骨架：缺失即整页不可用（构建错误，需求 §8.2）
    }
    dict.value = await loadDict().then((d) => { dictFailed.value = false; return d; })
      .catch(() => { dictFailed.value = true; return {}; });
    // 清单（2 次；30min 缓存）：先拿旧值，刷新后 diff 出「新解锁」提示（I7）
    const prev = roster.value;
    try {
      roster.value = await fetchRosterAll();
      rosterFailed.value = false;
    } catch {
      roster.value = prev;
      rosterFailed.value = true;
      if (!prev) toast('已解锁清单获取失败：汇总计数暂不可用（切一下类型或刷新进度可重试）', 'warning');
    }
    if (prev && roster.value) {
      const prevIds = new Set(prev.honor.map((r) => r.id).concat(prev.medal.map((r) => r.id)));
      const nowIds = new Set(roster.value.honor.map((r) => r.id).concat(roster.value.medal.map((r) => r.id)));
      const gained = [...nowIds].filter((id) => !prevIds.has(id)).length;
      if (gained > 0) toast(`新解锁 ${gained} 个奖项`, 'success');
    }
    // 进度（24h 缓存直读，不触发请求）
    progress.honor = await peekProgress('honor');
    progress.medal = await peekProgress('medal');
    // 自动补刷（D1：距上次全量 >24h 且停留页面 → 后台静默，不打断浏览）
    const at = progress[kind.value]?.at;
    if (!at || Date.now() - at > DAY_MS) void refreshProgress({ silent: true });
  }

  /** 手动全量刷新（I6）：force 绕过 24h 新鲜期；期间 n/25；可再次点击取消 */
  async function refreshProgress(opts: { silent?: boolean } = {}) {
    if (refreshing.value) { cancelFlag = true; return; }   // 第二次点击 = 取消
    refreshing.value = true;
    cancelFlag = false;
    step.done = 0;
    step.total = catsOf(kind.value).length;
    try {
      const data = await loadProgressCached(kind.value, {
        force: true,
        onStep: (done, total) => { step.done = done; step.total = total; },
        isCancelled: () => cancelFlag,
      });
      progress[kind.value] = data;
      if (!roster.value) void ensureRoster();   // roster 拉挂过：借这次成功窗口补齐汇总分子
      if (opts.silent !== true) toast(data.failed.length
        ? `已刷新，${data.failed.length} 个类别失败（可重试）`
        : '已刷新 · 进度为最新', data.failed.length ? 'warning' : 'success');
    } catch (e) {
      if (!(e instanceof Error && e.name === 'ProgressCancelledError')) {
        toast(`刷新失败：${e instanceof Error ? e.message : '未知错误'}`, 'error');
      } else if (opts.silent !== true) {
        toast('已取消刷新');
      }
    } finally {
      refreshing.value = false;
    }
  }

  /** 重试失败类别（I2 逐类别容错）：只补 failed 档，结果合并回缓存 */
  async function retryFailedCats() {
    const failed = failedCats.value;
    if (!failed.length || refreshing.value) return;
    refreshing.value = true;
    step.done = 0;
    step.total = failed.length;
    try {
      const p = await retryFailed(kind.value, failed, {
        onStep: (done, total) => { step.done = done; step.total = total; },
        isCancelled: () => cancelFlag,
      });
      progress[kind.value] = p;
      toast(p.failed.length
        ? `仍有 ${p.failed.length} 个类别失败`
        : '重试成功 · 数据已补齐', p.failed.length ? 'warning' : 'success');
    } catch (e) {
      if (!(e instanceof Error && e.name === 'ProgressCancelledError')) {
        toast(`重试失败：${e instanceof Error ? e.message : '未知错误'}`, 'error');
      }
    } finally {
      refreshing.value = false;
    }
  }

  function setKind(k: AwardKind) {
    if (kind.value === k) return;
    kind.value = k;
    cat.value = 'all';                 // I1：切类型回「全部」，避免停在不存在于新类型的类别
    if (!roster.value) void ensureRoster();   // roster 拉挂过：切类型顺手补一枪
    // 若新类型进度从未拉过且已过新鲜期 → 顺带静默补（与 init 同语义）
    const at = progress[k]?.at;
    if ((!at || Date.now() - at > DAY_MS) && !refreshing.value) void refreshProgress({ silent: true });
  }

  function setCat(c: string) { cat.value = c; }
  function setSort(m: 'group' | 'rarity') { sortMode.value = m; }
  function clearFilters() {
    filters.states.clear();
    filters.rarities.clear();
    filters.q = '';
    cat.value = 'all';                 // 类别也是筛选的一部分：空态「清空筛选」要能把人带回「全部」
  }

  return {
    kind, cat, sortMode, filters,
    catalog, catalogError, dict, dictFailed, roster, rosterFailed, progress,
    refreshing, step, views, filtered, blocks, displayCats, summary,
    lastFullAt, failedCats, dataState,
    init, refreshProgress, retryFailedCats, setKind, setCat, setSort, clearFilters,
  };
});
