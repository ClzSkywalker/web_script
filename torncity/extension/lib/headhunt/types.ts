// 挖人域 · 类型（唯一来源；视图与 store 只从 '<path>/lib/headhunt' 导入）
// 需求：docs/挖人/需求文档.md v0.10；设计：docs/挖人/技术文档.md §2 / §5

export type Source = 'company' | 'search';

/** 在职形态：无工作 / 系统职业（Army…）/ 玩家公司 */
export type JobKind = 'none' | 'system' | 'company';

export type StopReason = 'hit' | 'timeup' | 'exhausted' | 'cancelled' | 'error';

/** 官方 lastAction* 七档（search 专用） */
export type ActiveWindow = 'any' | 'now' | 'recent' | 'hour' | 'day' | 'week' | 'month';

export const SYSTEM_JOBS = ['Army', 'Casino', 'Grocer', 'Medical', 'Law', 'Education'] as const;
export type SystemJob = (typeof SYSTEM_JOBS)[number];

export interface IconRef {
  id: number;
  title: string;
  /** 官方 description（如「To St1ckmanStory」「Sexpert of X」），只用于 hover */
  description?: string | null;
}

/** 三态：任意 / 是 / 否 */
export type Tri = 'any' | 'yes' | 'no';

/** 系统条件 = 下推给 /user/search 的那一半（§5.8.1） */
export interface SysFilter {
  name: string;
  /**
   * 指定 UID 直查（逗号 / 空格 / 换行分隔）：非空时**不发 search**，逐个 `/user/{id}` 直查。
   * 为什么单独留一个入口：名字框是 `/user/search?name=` 的**子串匹配**，把 UID 填进去能查出人
   * 靠的是站内搜索把纯数字当 ID 解析（未写进官方文档），一旦行为变化就静默查不到人。
   */
  ids: string;
  company: 'any' | 'not' | 'none' | 'job' | 'in';
  faction: 'any' | 'in' | 'out' | 'ids';
  factionIds: number[];
  gender: 'any' | 'male' | 'female' | 'enby';
  married: 'any' | 'yes' | 'no';
  /** 三个状态各自三态；官方一次只能下推一个旗标，其余本地判（§5.8.1） */
  travel: Tri;
  hospital: Tri;
  jail: Tri;
  active: ActiveWindow;
  levelMin: number | null;
  levelMax: number | null;
  ageMin: number | null;
  ageMax: number | null;
  offencesMin: number | null;
  offencesMax: number | null;
  sort: 'asc' | 'desc';
}

/** 自定义条件 = 本地层，两档共用（§5.8.2） */
export interface CustomFilter {
  wsMin: number | null;
  wsMax: number | null;
  /** 日均 Xan 区间；null = 不限 */
  xanMin: number | null;
  xanMax: number | null;
  /** 连续活跃天数区间；null = 不限 */
  streakMin: number | null;
  streakMax: number | null;
  banJobs: string[];
  /** 排除「最近 N 天内联系过」的人（我们自己的记录；官方 API 没有这个字段）；null = 不限 */
  contactedWithinDays: number | null;
  excludeMine: boolean;
  excludeHistory: boolean;
}

/** 公司员工档的「公司层 + 免费员工层」条件 */
export interface CompanyFilter {
  typeId: number | null;
  /** industry = 全行业；picked = 只在 companyIds 里挑 */
  scope: 'industry' | 'picked';
  companyIds: number[];
  starsMin: number;
  starsMax: number;
  tenureMin: number | null;
  tenureMax: number | null;
  lastActiveHours: number | null;
  /** 职位白名单（空 = 不限），按员工名单里的 position.name 精确匹配 */
  positions: string[];
}

export interface ScanLimits {
  maxResults: number;
  maxDurationMs: number;
}

/** 统一候选人：两种数据源映射到同一形状（§5.1） */
/** 候选人的来源：company = 员工名单；search = /user/search；ids = 用户指定 UID 直查（§5.8.3） */
export type CandidateSource = Source | 'ids';

export interface Candidate {
  playerId: number;
  name: string;
  source: CandidateSource;
  // 免费字段
  companyId?: number | null;
  companyName?: string | null;
  rating?: number | null;
  position?: string | null;
  tenureDays?: number | null;
  lastActive?: number | null;
  /** 这份名单是什么时候取的（ms）：任职天数与活跃值的时点都按它算 */
  listAt?: number;
  level?: number | null;
  online?: string | null;
  factionId?: number | null;
  icons?: IconRef[];
  /** 池内已有可用事实（0 请求） */
  inPool: boolean;
}

export interface Employee {
  id: number;
  name: string;
  positionName: string;
  daysInCompany: number;
  lastActionTs: number;
  /** 名单里的 last_action.status：Online / Idle / Offline（秒级，只用当轮，不落库） */
  lastStatus: string;
  statusState: string;
}

export interface SearchUser {
  id: number;
  name: string;
  level: number;
  online: string;
  factionId: number;
  icons: IconRef[];
}

export interface CompanyRef {
  id: number;
  name: string;
  rating: number;
  hired: number;
}

export interface JobInfo {
  kind: JobKind;
  name: string;
  companyId: number | null;
  position: string | null;
  daysInCompany: number | null;
}

/** 池子行 = 事实表（§2.2）；字段级时点决定过期粒度 */
export interface PoolRow {
  playerId: number;
  name: string;
  companyId: number | null;
  companyName: string | null;
  rating: number | null;
  position: string | null;
  tenureDaysAtFetch: number | null;
  jobKind: JobKind | null;
  jobName: string | null;
  listAt: number;
  ws: number | null;
  wsAt: number;
  age: number | null;
  xantaken: number | null;
  activestreak: number | null;
  profileAt: number | null;
  /** v1 profile 顺带回来的状态图标与最新活跃 */
  icons: IconRef[] | null;
  lastActiveTs: number | null;
  lastStat: 'ok' | 'fail' | null;
  createdAt: number;
  updatedAt: number;
}

export interface ResultRow {
  playerId: number;
  name: string;
  ws: number;
  wsAt: number;
  icons: IconRef[];
  jobKind: JobKind | null;
  jobName: string | null;
  companyId: number | null;
  companyName: string | null;
  rating: number | null;
  position: string | null;
  tenure: number | null;
  level: number | null;
  age: number | null;
  xan: number | null;
  /** 连续活跃天数：官方 `personalstats.activestreak` 原值，本模块不做任何换算 */
  streak: number | null;
  /** 最后活跃的绝对时刻（unix 秒）；null = 这轮没取到 */
  lastActiveTs: number | null;
  /** 这个活跃值是什么时候取的（ms）：界面靠它标「数据时点」，不把旧值当现在 */
  lastActiveAt: number | null;
  /** 在线状态（Online / Idle / Offline），只来自当轮数据 */
  online: string | null;
  note: string;
  /** 最后一次联系时刻（0 请求，来自池子的人工记录）；不在 ResultRow 里存「已联系」布尔，只存时刻 */
  contactedAt: number | null;
  /** 人工标记：私信已关闭 */
}

export interface ScanStats {
  requests: number;
  durationMs: number;
  stopReason: StopReason;
  scannedCompanies: number;
  totalCompanies: number;
  verifiedPlayers: number;
  totalPlayers: number;
}

export interface RunRow {
  id: string;
  ts: number;
  source: Source;
  sys: SysFilter | null;
  company: CompanyFilter;
  custom: CustomFilter;
  limits: ScanLimits;
  results: ResultRow[];
  stats: ScanStats;
}

export function emptySys(): SysFilter {
  return {
    name: '', ids: '', company: 'any', faction: 'any', factionIds: [], gender: 'any', married: 'any',
    travel: 'any', hospital: 'any', jail: 'any', active: 'any', levelMin: null, levelMax: null, ageMin: null, ageMax: null,
    offencesMin: null, offencesMax: null, sort: 'desc',
  };
}

export function emptyCustom(): CustomFilter {
  return {
    wsMin: null, wsMax: null, xanMin: null, xanMax: null, streakMin: null, streakMax: null,
    banJobs: [], contactedWithinDays: 3, excludeMine: false, excludeHistory: false,
  };
}

export function emptyCompanyFilter(): CompanyFilter {
  return {
    typeId: null, scope: 'industry', companyIds: [],
    starsMin: 9, starsMax: 10, tenureMin: null, tenureMax: null, lastActiveHours: 24,
    positions: [],
  };
}
