// 行业分析域 · 纯类型（无运行时依赖，Node 可测）
// 需求 docs/行业分析/需求文档.md v0.5 · 技术 docs/行业分析/技术文档.md §2
// 只放"数据长什么样"，不放算法（算法在 model.ts）与 IO（api/store/sync）。

/** 工作属性三元组（MAN / INT / END） */
export interface StatTriple {
  manual_labor: number;
  intelligence: number;
  endurance: number;
}

/** 岗位（一类公司一张，来自官方 company?selections=companies 的 positions） */
export interface PositionRow {
  name: string;
  description: string;
  /** 中文说明（catalog 由 scripts/company-i18n.json 合并；缺失时 UI 回退英文） */
  descriptionCN?: string;
  /** Manager / Marketer / Secretary / Cleaner / Trainer / None */
  ability: string;
  required: StatTriple;
  dailyGains: StatTriple;
}

/** 特殊能力（每类 5 档：1/3/5/7/10 星） */
export interface SpecialRow {
  rating: number;
  name: string;
  /** Job Points；被动型为 0 且 passive=true */
  cost: number;
  passive: boolean;
  description: string;
  /** 中文效果（同上） */
  effectCN?: string;
}

/** catalog 里的一类公司（静态资料整包） */
export interface IndustryType {
  id: number;
  name: string;
  nameCN?: string;
  cost: number;
  employees: number;
  positions: PositionRow[];
  specials: SpecialRow[];
}

/** 公司级快照行（industry_company / industry_prev 同构） */
export interface IndustryCompany {
  /** `${typeId}:${companyId}` */
  key: string;
  typeId: number;
  id: number;
  name: string;
  rating: number;
  incomeDaily: number;
  incomeWeekly: number;
  customersDaily: number;
  customersWeekly: number;
  hired: number;
  capacity: number;
  daysOld: number;
  directorId: number | null;
  directorName: string;
  applicationsAllowed: boolean;
  syncedAt: number;
}

/** 周聚合行（永久保留；同周幂等覆盖） */
export interface IndustryWeekRow {
  /** `${typeId}:${week}` */
  key: string;
  typeId: number;
  /** 'YYYY-MM-DD'，UTC 周一 */
  week: string;
  active: number;
  added: number;
  removed: number;
  directorChanges: number;
  avgRating: number;
  tenStar: number;
  incomeTotal: number;
  incomeAvg: number;
  /** 中位周收入：**只统计正收入公司**（0 收入公司见 zeroIncome），避免空壳公司把中位拉到 0 */
  incomeMedian: number;
  /** 周收入为 0 的公司数（官方记 0：未经营/空转，仍在活跃名录里） */
  zeroIncome: number;
  customersWeekly: number;
  hired: number;
  capacity: number;
  hiringCount: number;
  /** 评级缺失 / 收入非正 的行数（质量问题计数，不剔除） */
  dataQuality: number;
  /** 官方 companies_timestamp（秒 → ms） */
  companiesTimestamp: number;
  syncedAt: number;
}

/** 每类型元信息 */
export interface IndustryMeta {
  typeId: number;
  syncedAt: number;
  companiesTimestamp: number;
  total: number;
  weeks: number;
  lastError?: string;
}

/** 星级分布档 */
export interface StarBucket {
  star: number;
  count: number;
  share: number;
  minWeekly: number;
  maxWeekly: number;
  medianWeekly: number;
  minDaily: number;
  maxDaily: number;
  fill: number;
}

export type Credibility = 'high' | 'mid' | 'low';

/** 晋升门槛行（s → s+1） */
export interface ThresholdRow {
  fromStar: number;
  toStar: number;
  /** 目标档名额区间（排名，1 基） */
  quotaFrom: number;
  quotaTo: number;
  /** 区间内当前星级 < fromStar 的公司数（占位者） */
  blockers: number;
  /** 顺延后的分界排名；null = 无法估算 */
  thresholdRank: number | null;
  thresholdWeekly: number | null;
  thresholdDaily: number | null;
  credibility: Credibility;
  /** 触发降级的判定项（UI 悬停用） */
  credibilityReasons: string[];
}

/** 快照差分 */
export interface SnapshotDiff {
  added: number[];
  removed: number[];
  directorChanges: number[];
}

/** 行业聚合结果（详情页一次算完，视图只渲染） */
export interface IndustryAnalysis {
  n: number;
  distribution: StarBucket[];
  thresholds: ThresholdRow[];
  totalIncome: number;
  avgIncome: number;
  medianIncome: number;
  avgRating: number;
  tenStar: number;
  hired: number;
  capacity: number;
  hiringCount: number;
  dataQuality: number;
}

/** 计算器配置 */
export interface CostConfig {
  size: number;
  staff: number;
  wh: number;
  tgp: boolean;
  tcp: boolean;
  sys: boolean;
  eduDone: boolean;
}

/** 成本分项 */
export interface CostBreakdown {
  base: number;
  size: number;
  staff: number;
  wh: number;
  stocks: number;
  total: number;
}

/** 股票加成价格（null = 取不到） */
export interface StockPrices {
  TGP: number | null;
  TCP: number | null;
  SYS: number | null;
  ts: number;
}

/** 列表页一行（catalog 摘要 + 最新周聚合） */
export interface IndustryListRow {
  typeId: number;
  name: string;
  nameCN?: string;
  cost: number;
  employees: number;
  fullCost: number;
  week: IndustryWeekRow | null;
}

/**
 * 一个座位的排班明细（需求 §13.4）：「同行排班调研」写入；岗位构成调研重拉名单时保留同一个人的总量。
 * 他司员工的 id / 属性只存本机这一张表（不进备份、不导出），界面只出聚合表 + 样本公司清单。
 */
export interface StaffSeat {
  /** 员工 id */
  id: number;
  position: string;
  /** 属性总量（MAN + INT + END，来自 /user/{id}/hof）；null = 还没取到。三项分项对他人不可读 */
  total: number | null;
  /** 属性的抓取时间（ms）；按「公司 + 员工」缓存 7 天（CONFIG.TTL_STAFF_MS） */
  at: number;
  // ── 公司详情页扩展字段（需求 §6.2 / D8）：全部可选，旧样本缺字段时一律显示「—」 ──
  /** 员工名（名单骨架自带） */
  name?: string;
  /** 入职天数 days_in_company */
  days?: number | null;
  /** 最后动作 Unix 秒（last_action.timestamp）；相对时间在渲染时现算，避免缓存里的「5m 前」越放越旧 */
  last?: number | null;
  /** 官方 status.state（Online / Idle / Hospital / Traveling …） */
  state?: string | null;
  /** 官方 status.description，悬停用 */
  stateDesc?: string | null;
  /** 全服工作属性排名（hof.working_stats.rank，逐人取总量时顺带拿到，0 额外成本） */
  rank?: number | null;
  /** 三项分项：仅我司 Full 返回；他司字段不存在 */
  stats?: StatTriple | null;
  /** effectiveness.total：仅我司 */
  eff?: number | null;
  /** 效能负分量（drug_addiction / inactive … → 数值）：仅我司 */
  neg?: Record<string, number>;
  /** 日薪：仅我司 */
  wage?: number | null;
  /** 员工对公司价值：仅我司；0 与 null 都按「—」展示 */
  value?: number | null;
}

/**
 * 公司详情页 · /v2/company/{id}/profile 的单形态快照（需求 §3.6）。
 * 他司 public 只有 12 个基础字段；有权限的公司同一端点自动升级为 Extended（多 funds 等 8 项），
 * 所以 extended 为 null 就是他司，视图按「有就显示」渲染，不做两套代码路径。
 */
export interface CompanyProfileDetail {
  id: number;
  name: string;
  image: string | null;
  typeId: number;
  typeName: string;
  rating: number;
  daysOld: number;
  /** 官方 created_at（Unix 秒；缺失为 null） */
  createdAt: number | null;
  hired: number;
  capacity: number;
  incomeDaily: number | null;
  incomeWeekly: number | null;
  customersDaily: number | null;
  customersWeekly: number | null;
  applicationsAllowed: boolean;
  director: {
    id: number | null;
    name: string;
    status: string | null;
    lastAction: number | null;
  } | null;
  /** Extended 专属块：他司为 null（官方字段不存在，不是权限被拒） */
  extended: {
    funds: number | null;
    popularity: number | null;
    efficiency: number | null;
    environment: number | null;
    trains: number | null;
    advertisementBudget: number | null;
    upgrades: Record<string, number> | null;
    value: number | null;
  } | null;
  /** 本次抓取时间（ms），供「数据截至」与 6h TTL 判定 */
  fetchedAt: number;
}

/** 单公司岗位构成（需求 §12.4：/v2/company/{id}/employees 聚合，1 家 1 次请求） */
export interface CompanyStaff {
  /** `${typeId}:${companyId}` */
  key: string;
  typeId: number;
  companyId: number;
  /** 抓取时间（ms）；BENCH_TTL_MS = 7 天 */
  ts: number;
  capacity: number;
  /** 实测在职人数（= 返回的员工条数） */
  hired: number;
  /** 岗位名 → 在职人数 */
  positions: Record<string, number>;
  /** 逐人排班明细（可选；岗位构成统计不依赖它，旧样本没有这个字段） */
  seats?: StaffSeat[];
}
