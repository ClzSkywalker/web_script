// 挖人 · 页面状态与编排（视图只渲染；算一律走 lib/headhunt 纯函数）
// 数据流：条件（两档）→ runScan（池子 0 请求优先）→ 结果表 + 运行记录
import { computed, reactive, ref, watch } from 'vue';
import { defineStore } from 'pinia';
import { API } from '../core/api';
import { DB, setSetting } from '../core/db';
import { apiErrorText } from '../core/errors';
import { logger } from '../core/log';
import {
  SYSTEM_JOBS, diffRuns, emptyCompanyFilter, emptyCustom, emptySys, fetchRecentSends, filterCompanies,
  estimateScan, isSysEmpty, parseIdQuery, perPersonCost, runScan, toCsv, defaultDeps,
  dayStartMs, prunePitched,
  Pool, Runs,
  type CompanyFilter, type CompanyRef, type CustomFilter, type ResultRow, type RunDiff, type RunRow,
  type ScanLimits, type ScanProgress, type Source, type SysFilter,
} from '../headhunt';

const log = logger('headhunt');
/** 旧版把停止条件单独存过这两个键（v0.7.32 起只在共享键里存一份），载入时清掉 */
const K_LEGACY_MAX = 'headhunt.maxResults';
const K_LEGACY_DUR = 'headhunt.maxDurationMin';
const K_PASS = 'headhunt.passRate';
const K_PER_CO = 'headhunt.perCompany';
/** 当前窗口内的发信 map（playerId → 最后发信时刻 ms）：每轮现取，不落库（D18） */
const K_HITS = 'headhunt.hits';
const K_HITS_CAP = 'headhunt.hitsCap';
const K_FOLDED = 'headhunt.filtersFolded';   // 条件卡折叠（headhunt.* 键族已登记 local：本机屏幅/习惯偏好）
/** 「已点私信」标记（playerId → 点击时刻 ms）：当天有效、上限 500，纯视觉提示不进冷却期过滤（D14） */
const K_PITCHED = 'headhunt.pitched';
/** 命中清单默认上限（D20：清单上限，不是「最近 N 次运行」的历史上限） */
const HITS_CAP_DEFAULT = 300;

/** 本轮发信记录的读取结果（只用于展示：读了哪个窗口、多少条、是否走完） */
interface SendSyncInfo { at: number; sends: number; people: number; truncated: boolean; days: number }
/** 一档条件的落库形状：公司员工档存 company+custom，玩家搜索档存 sys+custom；at = 写入时刻 */
interface CondSnapshot { company?: CompanyFilter; sys?: SysFilter; custom: CustomFilter; at?: number }
interface ModeSnapshot { source?: Source; limits?: ScanLimits; at?: number }
/** 两档的条件各存各的键：公司员工档存 company+custom，玩家搜索档存 sys+custom，互不覆盖 */
const K_COND = (src: Source) => `headhunt.conditions.${src}`;
/** 跨档共用的一小块：上次用的档 + 停止条件（命中数 / 时长） */
const K_MODE = 'headhunt.conditions.shared';
/** 旧版把两档塞在一块的键，只在迁移时读一次 */
const K_COND_LEGACY = 'headhunt.conditions';

export const DURATIONS = [5, 10, 20, 30];

/** 扫描上限默认值（limits 初始化与折叠摘要 condChips「默认值不占位」判定共用，改默认两处同步） */
export const HEADHUNT_DEFAULT_LIMITS: ScanLimits = { maxResults: 10, maxDurationMs: 10 * 60_000 };

export const useHeadhuntStore = defineStore('headhunt', () => {
  // ── 条件 ──
  const source = ref<Source>('company');
  const sys = reactive<SysFilter>(emptySys());
  const custom = reactive<CustomFilter>(emptyCustom());
  const company = reactive<CompanyFilter>(emptyCompanyFilter());
  const limits = reactive<ScanLimits>({ ...HEADHUNT_DEFAULT_LIMITS });

  // ── 运行态 ──
  const progress = ref<ScanProgress | null>(null);
  const results = ref<ResultRow[]>([]);
  const running = ref(false);
  const paused = ref(false);
  const error = ref('');
  const lastStop = ref('');
  const searchTotal = ref<number | null>(null);
  /** 官方限速退避倒计时（秒）；>0 时页面提示「退避中，时间计入时长」 */
  const rateWait = ref<number | null>(null);
  /** 对比基线（上一次同类运行）；null = 不对比 */
  const diffBaseId = ref<string | null>(null);
  /** 上一次运行观测到的通过率 / 单公司产出（用于校准预估，§5.5） */
  const observed = reactive({ passRate: 0.2, perCompany: null as number | null });

  // ── 数据 ──
  const runs = ref<RunRow[]>([]);
  const poolStats = reactive({ people: 0, companies: 0 });
  /** 行业快照里的原始公司行（0 请求）；星级/范围筛选由 computed 派生 */
  const allCompanies = ref<{ id: number; name: string; rating: number; hired: number }[]>([]);
  /** 实时名录的获取时刻（null = 当前用的是行业快照，星级可能过期） */
  const rosterAt = ref<number | null>(null);
  const rosterLoading = ref(false);
  /** 行业快照的同步时刻（诊断用：快照星级可能已过期） */
  const snapshotAt = ref<number | null>(null);
  const mineIds = ref<number[]>([]);
  /** 命中清单（最近 N 个命中 playerId，默认上限 300）：「历史已挖到」的来源 */
  const hitIds = ref<number[]>([]);
  const hitIdsCap = ref<number>(HITS_CAP_DEFAULT);
  /** 今天点过「发私信」的人（playerId → 点击时刻 ms）：跨会话保留，零点过期；只做标记不进过滤 */
  const pitchedMap = ref<Record<number, number>>({});
  /** 本轮现取的发信记录：过滤与「已联系」badge 都读它（不落库） */
  const contactedMap = ref<Map<number, number>>(new Map());
  const industryTypes = ref<{ typeId: number; name: string; nameZh: string }[]>([]);
  /** 我所在公司的行业（快照 profile.company_type）；null = 不在玩家公司 */
  const myTypeId = ref<number | null>(null);

  let cancelled = false;
  /** 正在读盘 / 换档：期间的条件变化不写库，否则半新半旧的状态会盖掉另一档的条件 */
  let hydrating = false;

  const sysEmpty = computed(() => source.value === 'search' && isSysEmpty(sys));

  /** 「指定 UID」直查：一次 search 都不发，每人 2 次请求（hof + profile） */
  const idMode = computed(() => source.value === 'search' && parseIdQuery(sys.ids).length > 0);
  const idCount = computed(() => parseIdQuery(sys.ids).length);

  /** 当前生效的候选公司：任何星级 / 范围改动立刻反映，不需要再读 DB */
  const companies = computed<CompanyRef[]>(() => filterCompanies(allCompanies.value, company));

  /** 可作对比基线的历史运行（同来源，且不含本次） */
  const diffCandidates = computed(() => runs.value.filter((r) => r.source === source.value).slice(0, 5));

  /** 发信日志同步状态（页面上给一行"最近同步"）；`at` 同时是增量同步的水位线，落 settings 跨会话复用 */
  const sendSync = ref<SendSyncInfo | null>(null);
  const syncingSends = ref(false);
  /** 发信记录读取失败原因：不再静默（key 无 user→log 权限时，排除条件会形同虚设） */
  const sendError = ref('');

  /** 当前结果 vs 基线的差异（新人 / 消失 / WS 变化 / 已入职） */
  const diff = computed<RunDiff | null>(() => {
    const base = runs.value.find((r) => r.id === diffBaseId.value);
    if (!base) return null;
    return diffRuns(base.results, results.value, new Set(mineIds.value));
  });
  const perPerson = computed(() => (source.value === 'search' ? perPersonCost(sys, custom) : perPersonCost({ ...sys, company: 'any' }, custom)));

  /** 预计候选人数：公司档 = Σhired；直查档 = 填了几个 ID；搜索档 = 上次搜索拿到的 total */
  const candidateTotal = computed(() => {
    if (source.value === 'company') return companies.value.reduce((s, c) => s + (c.hired || 0), 0);
    if (idMode.value) return idCount.value;
    return searchTotal.value ?? 0;
  });

  const estimate = computed(() => estimateScan({
    total: candidateTotal.value,
    pooledCount: poolStats.people,
    perPerson: perPerson.value,
    // 直查档不受命中数上限截断：填了几个 ID 就核验几个
    maxResults: idMode.value ? idCount.value : limits.maxResults,
    companies: source.value === 'company' ? companies.value.length : 0,
    maxDurationMs: limits.maxDurationMs,
    passRate: observed.passRate,
    perCompany: observed.perCompany ?? undefined,
  }));

  /** 需求 §5.8.4：系统条件全空时拦下 */
  const canStart = computed(() => !running.value && !sysEmpty.value
    && (source.value === 'search' || companies.value.length > 0));

  // ── 读取 ──
  async function loadSettings(): Promise<void> {
    try {
      const pr = await DB.get<{ key: string; value: number }>('settings', K_PASS);
      const pc = await DB.get<{ key: string; value: number }>('settings', K_PER_CO);
      const hits = await DB.get<{ key: string; value: number[] }>('settings', K_HITS);
      const cap = await DB.get<{ key: string; value: number }>('settings', K_HITS_CAP);
      if (pr?.value) observed.passRate = Math.min(1, Math.max(0.02, Number(pr.value)));
      if (pc?.value) observed.perCompany = Number(pc.value) || null;
      if (cap?.value) hitIdsCap.value = Math.max(1, Math.floor(Number(cap.value)) || HITS_CAP_DEFAULT);
      if (Array.isArray(hits?.value)) hitIds.value = hits.value.slice(0, hitIdsCap.value);
    } catch { /* 设置读失败用默认值 */ }
  }

  /**
   * 当前档的条件快照：只含这一档页面上真正露出来的条件。
   * 公司员工档 = company + custom；玩家搜索档 = sys + custom（custom 两档都有，但各存各的）。
   */
  function conditionsSnapshot(src: Source): CondSnapshot {
    const own = { custom: { ...custom, banJobs: [...custom.banJobs] } };
    if (src === 'company') {
      return { ...own, company: { ...company, companyIds: [...company.companyIds], positions: [...company.positions] } };
    }
    return { ...own, sys: { ...sys, factionIds: [...sys.factionIds] } };
  }

  /** 上次条件成功写库的时刻（页面上一行「已保存」，用户能立刻看到自己的改动有没有落地） */
  const savedAt = ref(0);
  /** 写库失败的原因（成功了就清空）；有值才在页面上显示红字，不成功不装作成功 */
  const saveError = ref('');
  /** 条件卡折叠（2026-12-07，用户反馈「条件一大堆但列表很短」）：默认收起，摘要行上开始按钮常驻 */
  const filtersFolded = ref(true);

  /** 弹窗随时会被点走：chrome.storage.local 的写由浏览器进程完成，页面死掉也不会跟着回滚 */
  function mirrorSet(key: string, value: unknown): void {
    const store = (globalThis as { chrome?: { storage?: { local?: { set?: (o: Record<string, unknown>) => Promise<void> } } } })
      .chrome?.storage?.local;
    if (!store?.set) return;
    void store.set({ [key]: value }).catch(() => { /* 镜像只是兜底，失败不影响 IndexedDB 那条路 */ });
  }

  async function mirrorGet<T>(key: string): Promise<T | undefined> {
    const store = (globalThis as { chrome?: { storage?: { local?: { get?: (k: string) => Promise<Record<string, unknown>> } } } })
      .chrome?.storage?.local;
    if (!store?.get) return undefined;
    try {
      return (await store.get(key))?.[key] as T | undefined;
    } catch { return undefined; }
  }

  /**
   * IndexedDB 与 chrome.storage.local 各写一份（后者是浏览器进程写的，弹窗关闭时不会丢）。
   * 两份都带 at，读的时候取新的那份：任一条路失败，另一条还能把改动留住。
   */
  function saveConditions(src: Source = source.value): void {
    const at = Date.now();
    const value: CondSnapshot = { ...conditionsSnapshot(src), at };
    mirrorSet(K_COND(src), value);
    void setSetting(K_COND(src), value)
      .then(() => { savedAt.value = at; saveError.value = ''; })
      .catch((e: unknown) => { saveError.value = `条件没存进 IndexedDB（${(e as Error)?.name ?? e}），已用本地镜像兜底`; });
  }

  function saveMode(): void {
    const at = Date.now();
    const value: ModeSnapshot = { source: source.value, limits: { ...limits }, at };
    mirrorSet(K_MODE, value);
    void setSetting(K_MODE, value)
      .then(() => { savedAt.value = at; saveError.value = ''; })
      .catch(() => { /* 上面 saveConditions 会报错，这里不重复喊 */ });
  }

  /** 两份取新的：IndexedDB 往往慢一拍，镜像可能是唯一活下来的那份 */
  async function readNewest<T extends { at?: number }>(key: string): Promise<T | undefined> {
    const fromDb = await DB.get<{ key: string; value: T }>('settings', key).then((r) => r?.value).catch(() => undefined);
    const fromMirror = await mirrorGet<T>(key);
    const at = (v?: T) => v?.at ?? 0;
    if (!fromMirror) return fromDb;
    if (at(fromMirror) <= at(fromDb)) return fromDb;
    // 镜像是更新的那份：顺手补回 IndexedDB，两边收敛
    void setSetting(key, fromMirror).catch(() => {});
    return fromMirror;
  }

  /**
   * 把某一档自己的条件读出来顶到当前状态上（缺字段用默认值补齐，新增条件不会让整份作废）。
   * 这一档没存过就是默认值——不能把上一档的条件留在内存里，否则一换档就串味。
   */
  async function loadConditionsFor(src: Source): Promise<void> {
    const v = await readNewest<CondSnapshot>(K_COND(src));
    if (src === 'company') Object.assign(company, emptyCompanyFilter(), v?.company ?? {});
    else Object.assign(sys, emptySys(), v?.sys ?? {});
    Object.assign(custom, emptyCustom(), v?.custom ?? {});
  }

  /** 旧版单块快照 → 两档各自的键（升级后再也不用这块；迁移完删掉，避免每次都跑） */
  async function migrateLegacyConditions(): Promise<void> {
    try {
      const row = await DB.get<{ key: string; value: CondSnapshot & { source?: Source; limits?: ScanLimits } }>(
        'settings', K_COND_LEGACY,
      );
      const v = row?.value;
      if (!v) return;
      const [co, se, mode] = await Promise.all([
        DB.get('settings', K_COND('company')), DB.get('settings', K_COND('search')), DB.get('settings', K_MODE),
      ]);
      const seeds: { key: string; value: unknown }[] = [];
      if (!co) seeds.push({ key: K_COND('company'), value: { company: v.company, custom: v.custom } });
      if (!se) seeds.push({ key: K_COND('search'), value: { sys: v.sys, custom: v.custom } });
      if (!mode) seeds.push({ key: K_MODE, value: { source: v.source ?? 'company', limits: v.limits ?? { ...limits } } });
      for (const s of seeds) await setSetting(s.key, s.value);
      await DB.remove('settings', K_COND_LEGACY);
    } catch { /* 迁移失败就按默认条件走，旧数据留在库里 */ }
  }

  /** 先迁移旧版单块快照，再读共用小块（上次用的档 + 停止条件），最后把当前档自己的条件顶上来 */
  async function loadConditions(): Promise<void> {
    hydrating = true;
    try {
      await migrateLegacyConditions();
      // 旧版的停止条件键（K_LEGACY_MAX/DUR 是第二份真相，留着只会互相盖）
      await DB.remove('settings', K_LEGACY_MAX).catch(() => {});
      await DB.remove('settings', K_LEGACY_DUR).catch(() => {});
      const shared = await readNewest<ModeSnapshot>(K_MODE);
      if (shared?.source === 'company' || shared?.source === 'search') {
        source.value = shared.source;
      }
      if (shared?.limits) Object.assign(limits, shared.limits);
      await loadConditionsFor(source.value);
    } catch { /* 读失败用默认条件 */ } finally { hydrating = false; }
  }

  /** 我司员工 id（排除用）：取最近一次员工快照 */
  async function loadMineIds(): Promise<void> {
    try {
      const snaps = await DB.getAll<{ date: string; employees?: { id?: number }[] }>('snapshots');
      const latest = snaps.sort((a, b) => String(b.date).localeCompare(String(a.date)))[0];
      mineIds.value = (latest?.employees ?? [])
        .map((e) => Number(e?.id))
        .filter((n) => Number.isInteger(n) && n > 0);
    } catch { mineIds.value = []; }
  }

  /** 备注复用 employee_notes 表（{player_id, text, updated}），与员工管理同源 */
  async function loadNotes(ids: number[]): Promise<void> {
    if (!ids.length) return;
    try {
      const rows = await DB.getMany<{ player_id: number; text: string }>('employee_notes', ids);
      for (const r of results.value) {
        const hit = rows.get(r.playerId) as { text?: string } | undefined;
        if (hit?.text) r.note = hit.text;
      }
    } catch { /* 备注读失败不影响结果 */ }
  }

  async function loadPoolStats(): Promise<void> {
    // 顺手清掉 90 天没有任何新事实的行：此前写了 Pool.sweep 但没人调用，池子只进不出
    await Pool.sweep();
    const s = await Pool.stats();
    poolStats.people = s.people;
    poolStats.companies = s.companies;
  }

  /** 回到页面时刷新池子里的标记（私信关闭由 torn 内容脚本在后台判定并落库，回来要看得见） */
  async function refreshPoolFlags(): Promise<void> {
    await loadPoolStats();
  }

  async function loadRuns(): Promise<void> {
    runs.value = await Runs.list();
  }

  /** 命中清单上限（D20：默认 300，可调） */
  function setHitsCap(n: number): void {
    hitIdsCap.value = Math.max(1, Math.floor(Number(n)) || HITS_CAP_DEFAULT);
    hitIds.value = hitIds.value.slice(0, hitIdsCap.value);
    void setSetting(K_HITS, hitIds.value).catch(() => {});
    void setSetting(K_HITS_CAP, hitIdsCap.value).catch(() => {});
  }

  /** 记一次命中：并入清单头，按上限裁掉最老的（D20） */
  function rememberHits(ids: number[]): void {
    if (!ids.length) return;
    const merged = [...new Set([...ids, ...hitIds.value])].slice(0, hitIdsCap.value);
    hitIds.value = merged;
    void setSetting(K_HITS, merged).catch(() => {});
  }

  /**
   * 读「已点私信」标记：IndexedDB 与 chrome.storage.local 各一份、取新的那份（同条件快照的 readNewest）。
   * 当天有效：载入时把零点前的条目丢掉（写入时也会顺手清，这里兜底跨天打开的场景）。
   */
  async function loadPitched(): Promise<void> {
    try {
      const v = await readNewest<{ at?: number; m?: Record<number, number> }>(K_PITCHED);
      pitchedMap.value = prunePitched(v?.m ?? {}, dayStartMs());
    } catch { pitchedMap.value = {}; }
  }

  /**
   * 记「今天点过发私信」：双写（chrome.storage.local 由浏览器进程写，弹窗随时被点走也不丢）。
   * 标记语义是「我点过这个按钮」，不是「已发出」——后者以官方日志 Message send 的「已联系」为准（D14），
   * 所以这里绝不写进 contactedMap，也不参与「N 天内联系过」的过滤。
   */
  function markPitched(playerId: number): void {
    const now = Date.now();
    const m = prunePitched(pitchedMap.value, dayStartMs(now));
    m[playerId] = now;
    pitchedMap.value = m;
    const value = { at: now, m };
    mirrorSet(K_PITCHED, value);
    void setSetting(K_PITCHED, value).catch(() => { /* 镜像路已写，DB 失败只丢跨会话恢复 */ });
  }

  /**
   * 用实时名录校正星级（1 次 ≈ ⌈公司数/100⌉ 请求，1h 缓存）。
   * 星级每周结算，快照里的 rating 过期会让「设 7★ 却出 10★」——这是必须走实时的理由。
   */
  async function refreshRoster(force = false): Promise<number> {
    const typeId = company.typeId;
    if (typeId == null) return 0;
    rosterLoading.value = true;
    try {
      const { fetchIndustryRoster } = await import('../headhunt');
      const got = await fetchIndustryRoster(typeId, force);
      allCompanies.value = got.data;
      rosterAt.value = got.at ?? Date.now();
      return got.requests;
    } catch (e) {
      error.value = apiErrorText(e);
      return 0;
    } finally {
      rosterLoading.value = false;
    }
  }

  /** 读行业快照原始行（0 请求）；筛选交给 filterCompanies */
  async function loadCompanies(typeId: number | null): Promise<void> {
    if (typeId == null) { allCompanies.value = []; return; }
    try {
      const { loadCompanies: load, loadMeta } = await import('../industry');
      const [rows, meta] = await Promise.all([load(typeId), loadMeta(typeId)]);
      snapshotAt.value = meta?.syncedAt ?? null;
      allCompanies.value = rows.map((r) => ({ id: r.id, name: r.name, rating: r.rating, hired: r.hired ?? 0 }));
    } catch (e) {
      log.warn('读取行业快照失败', apiErrorText(e));
      allCompanies.value = [];
    }
  }

  /** 该行业可选的职位名（用于职位白名单，来自本地 catalog，0 请求） */
  const positionNames = ref<string[]>([]);

  async function loadPositions(typeId: number | null): Promise<void> {
    if (typeId == null) { positionNames.value = []; return; }
    try {
      const { industryType, loadIndustryCatalog } = await import('../industry');
      await loadIndustryCatalog();
      positionNames.value = (industryType(typeId)?.positions ?? []).map((p) => p.name);
    } catch { positionNames.value = []; }
  }

  /** 搜索档：花 1 次请求把「系统条件命中多少人」摸出来（只取 total，不核验） */
  async function probeSearchTotal(): Promise<void> {
    if (sysEmpty.value || idMode.value) return;   // 直查档没有 search 可探
    try {
      const { searchUsers } = await import('../headhunt');
      const page = await searchUsers({ ...sys }, null);
      searchTotal.value = page.data.total ?? page.data.users.length;
    } catch (e) {
      error.value = apiErrorText(e);
    }
  }

  async function loadTypes(): Promise<void> {
    try {
      const { industryTypes: types, loadIndustryCatalog } = await import('../industry');
      await loadIndustryCatalog();
      industryTypes.value = types()
        .map((x) => ({ typeId: x.id, name: x.name, nameZh: x.nameCN ?? x.name }))
        .sort((a, b) => a.typeId - b.typeId);
    } catch { industryTypes.value = []; }
  }

  /** 我司行业：读行业快照的 profile.company_type；不在玩家公司则为 null */
  async function resolveMyType(): Promise<number | null> {
    try {
      const { useIndustryStore } = await import('./industry');
      const ind = useIndustryStore();
      await ind.detectMyType();
      myTypeId.value = ind.myTypeId ?? null;
    } catch { myTypeId.value = null; }
    return myTypeId.value;
  }

  function hookRateLimit(): void {
    API.onRateLimit = (sec: number) => {
      rateWait.value = Math.max(1, Math.round(sec));
      window.setTimeout(() => { rateWait.value = null; }, Math.max(1, Math.round(sec)) * 1000);
    };
  }

  async function loadContext(): Promise<void> {
    hookRateLimit();
    // 条件先水合完，再并行读其它：反过来的话 loadSettings 的赋值会在 hydrating 落下后
    // 触发 watcher，把「读到一半」的条件写回库
    await loadConditions();
    await Promise.all([loadSettings(), loadMineIds(), loadPoolStats(), loadRuns(), loadTypes(), loadPitched()]);
    try {
      const folded = await DB.get<{ key: string; value: boolean }>('settings', K_FOLDED);
      filtersFolded.value = folded?.value !== false;   // 缺省（首次用）= 收起
    } catch { /* 读失败用默认值 */ }
    // 发信记录不在这里预取（D18）：每次「开始挖」之前现取一次就够，
    // 打开页面只是看看条件，没必要花最多 8 次 /user/log 翻页
    // 行业默认：我司行业 → 否则最小 typeId（花店）；上次选过的行业优先保留
    if (company.typeId == null && industryTypes.value.length) {
      company.typeId = (await resolveMyType()) ?? industryTypes.value[0].typeId;
    }
    await loadCompanies(company.typeId);
    await loadPositions(company.typeId);
  }

  /**
   * 读「最近 N 天我给谁发过消息」——**每轮扫描前现取，不落库、不留水位线**（D18）。
   * 为什么不信缓存：窗口会变（3 天 → 20 天），同窗口里也会变（这一小时又发过信）。
   * 结果只喂给本轮：过滤（冷却期）与结果行的「已联系」badge 都读这份 map。
   */
  async function syncSends(days = custom.contactedWithinDays ?? 3): Promise<void> {
    if (syncingSends.value) return;
    syncingSends.value = true;
    sendError.value = '';
    const startedAt = Date.now();
    try {
      const got = await fetchRecentSends(days, 8);
      contactedMap.value = got.data.byPlayer;
      sendSync.value = { at: startedAt, sends: got.data.sends, people: got.data.byPlayer.size, truncated: got.data.truncated, days };
      // 当前表里的行也同步刷新（上一轮留下的「已联系」不该继续显示）
      for (const r of results.value) r.contactedAt = got.data.byPlayer.get(r.playerId) ?? null;
    } catch (e) {
      const text = apiErrorText(e);
      // 权限错误要对得上设置页那句：Full Access + user → log，否则用户只看到「0 人」根本不知道哪里错
      sendError.value = /权限|NO_ACCESS|code 16|错误 16/i.test(text)
        ? '读取失败：需 Full Access key 且勾选 user → log'
        : `读取失败：${text}`;
      sendSync.value = null;
      contactedMap.value = new Map();
      log.warn('读取发信记录失败', text);
    } finally {
      syncingSends.value = false;
    }
  }

  // ── 运行 ──
  // 条件改动立刻落库：只写当前这一档的键（另一档的原样躺在自己键里，不会被带着覆盖）；
  // 停止条件与「上次用的档」写共用键。不做防抖：弹窗一关未触发的定时器就没了，最后几次编辑会丢。
  watch(
    () => [source.value, JSON.stringify(company), JSON.stringify(custom), JSON.stringify(sys), JSON.stringify(limits)],
    () => {
      if (hydrating) return;
      saveConditions();
      saveMode();
    },
  );

  function onProgress(p: ScanProgress): void { progress.value = p; }

  /** 折叠开关（持久化：重开页面保持上次的展开/收起选择） */
  async function setFiltersFolded(on: boolean): Promise<void> {
    filtersFolded.value = on;
    try { await setSetting(K_FOLDED, on); } catch { /* 存不上仅影响下次的默认态 */ }
  }

  async function start(): Promise<void> {
    if (!canStart.value) return;
    running.value = true;
    paused.value = false;
    cancelled = false;
    error.value = '';
    lastStop.value = '';
    results.value = [];
    progress.value = null;
    // 条件区自动收起：扫描期间用户盯的是进度与结果（展开态已落库，跑完不自动展开）
    void setFiltersFolded(true);

    const input = {
      source: source.value,
      sys: { ...sys },
      custom: { ...custom, banJobs: [...custom.banJobs] },
      company: { ...company },
      limits: { ...limits },
      companies: filterCompanies(allCompanies.value, company),
      mine: mineIds.value.slice(),
      history: hitIds.value.slice(),
      contacted: undefined as Map<number, number> | undefined,
    };

    // 扫描前现取一次发信记录（D18）：不缓存、不看「刚才同步过没有」，每轮都是最新窗口
    if (custom.contactedWithinDays != null) {
      await syncSends();
      // 读不到就不能静默跑：否则「排除最近 N 天发过消息」形同虚设，结果全是错的
      if (sendError.value) {
        running.value = false;
        error.value = `发信记录读取失败，已停止（否则排除条件失效）：${sendError.value}`;
        return;
      }
      input.contacted = contactedMap.value;
    }

    // 扫描前校正星级：星级每周日 18:00 UTC 才变，只在「上一次结算之后还没取过」时才重拉
    let rosterRequests = 0;
    if (source.value === 'company') {
      const { lastRatingSettlement } = await import('../headhunt');
      const stale = rosterAt.value == null || rosterAt.value < lastRatingSettlement();
      if (stale) rosterRequests = await refreshRoster(true);
      // 名录更新后重算候选，避免用旧星级排队
      input.companies = filterCompanies(allCompanies.value, company);
    }

    try {
      const outcome = await runScan(input, defaultDeps, {
        onProgress,
        // 命中即出表：100 个命中的长跑不用等到跑完才看见前几个
        onHit: (row) => { results.value.push(row); },
        isPaused: () => paused.value,
        isCancelled: () => cancelled,
      });
      results.value = outcome.results;
      await loadNotes(outcome.results.map((r) => r.playerId));
      rememberHits(outcome.results.map((r) => r.playerId));
      if (outcome.error) error.value = apiErrorText(outcome.error);

      const stats = outcome.stats;
      stats.requests += rosterRequests;      // 名录请求也算进本次消耗
      lastStop.value = stopText(stats.stopReason);

      // 用本轮观测校准下一次的预估：通过率 + 单公司产出
      if (stats.verifiedPlayers >= 5) {
        observed.passRate = Math.min(1, Math.max(0.02, outcome.results.length / stats.verifiedPlayers));
        void setSetting(K_PASS, observed.passRate);
      }
      if (input.source === 'company' && stats.scannedCompanies > 0) {
        observed.perCompany = Math.max(1, Math.round(stats.verifiedPlayers / stats.scannedCompanies));
        void setSetting(K_PER_CO, observed.perCompany);
      }
      if (source.value === 'search' && stats.totalPlayers) searchTotal.value = stats.totalPlayers;

      const run: RunRow = {
        id: `${input.source}:${Date.now()}`,
        ts: Date.now(),
        source: input.source,
        sys: input.source === 'search' ? input.sys : null,
        company: input.company,
        custom: input.custom,
        limits: input.limits,
        results: outcome.results,
        stats,
      };
      await Runs.save(run);
      const previous = runs.value.find((x) => x.source === input.source);
      await Promise.all([loadRuns(), loadPoolStats()]);
      diffBaseId.value = previous?.id ?? null;
    } catch (e) {
      error.value = apiErrorText(e);
    } finally {
      running.value = false;
      paused.value = false;
    }
  }

  function pause(): void { if (running.value) paused.value = true; }
  function resume(): void { paused.value = false; }
  function cancel(): void { cancelled = true; paused.value = false; }

  function stopText(reason: string): string {
    switch (reason) {
      case 'hit': return '命中达标';
      case 'timeup': return '时长耗尽';
      case 'exhausted': return '全量扫完（覆盖 100%）';
      case 'cancelled': return '用户取消';
      default: return '出错中止';
    }
  }

  function setSource(next: Source): void {
    if (running.value || next === source.value) return;
    // 换档前先把这一档的条件写死；换档后读另一档自己的那份（期间的 watch 由 hydrating 拦住）
    saveConditions(source.value);
    hydrating = true;
    source.value = next;
    results.value = [];
    progress.value = null;
    lastStop.value = '';
    saveMode();
    void loadConditionsFor(next)
      .then(async () => {
        if (next !== 'company') return;
        // 这一档记的行业可能和启动时载入的不是同一个：名录与职位表要跟着换（都读本地快照，0 请求）
        await loadCompanies(company.typeId);
        await loadPositions(company.typeId);
      })
      .finally(() => { hydrating = false; });
  }

  async function clearPool(): Promise<void> {
    await Pool.clearAll();
    sendSync.value = null;
    sendError.value = '';
    contactedMap.value = new Map();
    await loadPoolStats();
    await loadCompanies(company.typeId);
    await loadPositions(company.typeId);
  }

  function exportCsv(): void {
    if (!results.value.length) return;
    const blob = new Blob([toCsv(results.value)], { type: 'text/csv;charset=utf-8' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = `headhunt-${Date.now()}.csv`;
    a.click();
    URL.revokeObjectURL(a.href);
  }

  function setNote(playerId: number, note: string): void {
    const row = results.value.find((r) => r.playerId === playerId);
    if (row) row.note = note;
    const run = runs.value.find((r) => r.results.some((x) => x.playerId === playerId));
    const target = run?.results.find((x) => x.playerId === playerId);
    if (run && target) { target.note = note; void Runs.save(run); }
    // 与员工管理共用一张表：在任一页面写的备注两边都看得到
    void DB.put('employee_notes', { player_id: playerId, text: note, updated: Date.now() });
  }

  /** 按行业清池：把当前行业所有公司的池子行与名单缓存一起清掉 */
  async function clearPoolByIndustry(): Promise<void> {
    for (const c of companies.value) await Pool.clearByCompany(c.id);
    await loadPoolStats();
  }

  /** 星级 → 建议 WS 门槛（实测：10★ 员工 60–90 万、8★ 13–80 万，用小门槛等于不筛） */
  function suggestWsMin(): number | null {
    if (source.value !== 'company') return null;
    const map: Record<number, number> = { 10: 300_000, 9: 200_000, 8: 120_000, 7: 80_000 };
    return map[Math.min(company.starsMin, company.starsMax)] ?? null;
  }

  return {
    // state
    source, sys, custom, company, limits, progress, results, running, paused, error, lastStop, filtersFolded,
    runs, poolStats, companies, mineIds, industryTypes, myTypeId, searchTotal, positionNames, rateWait, diffBaseId,
    hitIds, hitIdsCap, contactedMap, pitchedMap,
    refreshPoolFlags, syncSends, sendSync, sendError, syncingSends, markPitched,
    rosterAt, rosterLoading, snapshotAt,
    // computed
    sysEmpty, canStart, estimate, perPerson, candidateTotal, diffCandidates, diff, idMode, idCount,
    // actions
    savedAt, saveError,
    loadContext, loadCompanies, loadPositions, refreshRoster, probeSearchTotal, start, pause, resume, cancel, setSource, clearPool, clearPoolByIndustry, exportCsv, suggestWsMin,
    setNote, setHitsCap, setFiltersFolded,
    systemJobs: SYSTEM_JOBS,
  };
});
