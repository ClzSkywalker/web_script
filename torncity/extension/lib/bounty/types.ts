// 悬赏域 · 类型（唯一来源；视图与 store 只从 '<path>/lib/bounty' 导入）
// 需求：docs/悬赏/需求文档.md；官方字段见 docs/torn-openapi.json Bounty / TornBountiesResponse

/** 单条悬赏（/torn/bounties 与 /user/{id}/bounties 同结构） */
export interface Bounty {
  targetId: number;
  targetName: string;
  targetLevel: number;
  listerId: number | null;
  listerName: string | null;
  isAnonymous: boolean;
  /** 单条赏金金额（官方 int64） */
  reward: number;
  /** 数量（份数 / 次数） */
  quantity: number;
  reason: string | null;
  /** 游戏内到期时刻（Unix 秒）；0 / 缺失 = 未知 */
  validUntil: number;
}

/** 目标状态（来自 v1 user profile 的 status.state 归一化） */
export type BountyState = 'okay' | 'hospital' | 'jail' | 'traveling' | 'abroad' | 'unknown';

/**
 * 位置归类（与帮派战同口径，见 lib/faction-war/members.ts locationOf）：
 * town = 城内（含城内医院/监狱）；flying = 在飞机上；abroad = 已落地海外（含海外医院）
 */
export type BountyLocation = 'town' | 'flying' | 'abroad';

/** 目标状态核验结果（额外 1 请求/候选得到） */
export interface BountyStatusInfo {
  state: BountyState;
  /** 官方原文（Hospital / Jail / Federal / Traveling / Abroad / Okay …） */
  raw: string;
  /** 人类可读描述（如 "In hospital and will be discharged in 1 hr"） */
  description: string;
  /** 状态详情（住院原因 / 肇事者等；官方 status.details） */
  details: string;
  /** 位置归类：城内 / 飞行中 / 海外 */
  location: BountyLocation;
  /** 所在 / 正飞往的目的地（地区表 12 项；null = 海外但认不出国家） */
  region: string | null;
  /** 飞行出发地（仅 Traveling 有；null = 未知 / 非飞行） */
  origin: string | null;
  /** 是否住院（含海外医院：state=Hospital 或 details 含 hospital） */
  hospital: boolean;
  /** 出院 / 出狱时刻（Unix 秒）；0 = 无（飞行中 / Okay） */
  until: number;
  online: string;
  lastActionTs: number;
  /** 这份状态是什么时候取的（ms），用于「核验于 X」与过期判断 */
  at: number;
}

/** 列表缓存元信息（官方是整表统一 5 分钟快照，见需求 §Q1） */
export interface BountyListMeta {
  total: number | null;
  /** 官方快照生成时刻（Unix 秒） */
  timestamp: number;
  /** 官方最短刷新间隔（秒），实测 300 */
  delay: number;
  pagesFetched: number;
  /** 本次拉取完成时刻（ms） */
  at: number;
  /** 因命中金额阈值提前停止翻页 */
  stoppedByThreshold: boolean;
  /** 撞到最大页数安全上限（未拉全） */
  hitPageCap: boolean;
  /** 因 60 秒窗口预算不足而少翻了页（adaptive 模式；既非阈值停，也非撞 maxPages） */
  stoppedByBudget: boolean;
}

export type Anonymity = 'any' | 'named' | 'anon';
/** 状态维度过滤（依赖状态核验） */
export type StatusFilter = 'any' | 'attackable' | 'excludeHospital' | 'hospitalSoon';
/** 位置维度过滤：不限 / 城内 / 飞行中 / 海外 */
export type LocationFilter = 'any' | 'town' | 'flying' | 'abroad';
/** FF 维度过滤：不限 / 有数据 / 未收录 */
export type FfFilter = 'any' | 'has' | 'none';

/** 过滤条件（全部本地谓词；服务端没有任何过滤/排序参数） */
export interface BountyFilter {
  amountMin: number | null;
  amountMax: number | null;
  levelMin: number | null;
  levelMax: number | null;
  reasonKeyword: string;
  anonymity: Anonymity;
  excludeMine: boolean;
  excludeExpired: boolean;
  statusFilter: StatusFilter;
  /** statusFilter === 'hospitalSoon' 时生效：住院剩余 ≤ N 分钟 */
  hospitalWithinMin: number | null;
  /** 位置：不限 / 城内 / 飞行中 / 海外 */
  locationFilter: LocationFilter;
  /** 城市（目的地）白名单；空 = 不限。取 REGIONS 里的英文名，'unknown' = 认不出国家 */
  regions: string[];
  /** FF 范围下限（fair_fight ≥ N）；null = 不限。与 ffMax 组成闭区间 */
  ffMin: number | null;
  /** FF 范围上限（fair_fight ≤ N）；null = 不限 */
  ffMax: number | null;
  /** 战力范围下限（bs_estimate ≥ N）；null = 不限 */
  bsMin: number | null;
  /** 战力范围上限（bs_estimate ≤ N）；null = 不限 */
  bsMax: number | null;
  /** 是否要求有 FF 数据 */
  ffFilter: FfFilter;
}

export interface BountySettings {
  /**
   * 列表刷新的**兜底周期**（秒）：正常按服务器快照时点 + `bounties_delay` + 1s 排期，
   * 仅服务器没给时点/时长、或一直发同一份旧快照时退回这个周期
   */
  listInterval: number;
  /** 状态核验周期（秒），可短于列表（状态比悬赏快照更新） */
  statusInterval: number;
  /** 单次状态核验最多查多少人（请求保护） */
  statusCap: number;
  /** 分页最大页数（安全护栏；阈值驱动通常会提前停） */
  maxPages: number;
  /**
   * 请求预算模式（v1.3）：
   * - `adaptive`（默认）：总请求贴着「60 秒窗口余量」跑，用满但不超
   * - `fixed`：退回旧口径——每轮固定 maxPages 页 + statusCap 人，互不相干
   */
  budgetMode: 'adaptive' | 'fixed';
  /** adaptive 模式下留给其它模块的窗口余量（次/分），避免悬赏把窗口吃干 */
  windowReserve: number;
  /** 自动刷新开关（= 暂停/恢复的落点） */
  autoRefresh: boolean;
  /** 自己 id（排除我挂的用）；null = 未设置，此时 excludeMine 不生效 */
  myId: number | null;
}

export interface BountyPreset {
  id: string;
  name: string;
  filter: BountyFilter;
}

export const LIST_INTERVAL_OPTIONS = [300, 600, 900] as const;
export const STATUS_INTERVAL_OPTIONS = [60, 120, 300] as const;

export function emptyFilter(): BountyFilter {
  return {
    amountMin: null, amountMax: null, levelMin: null, levelMax: null,
    reasonKeyword: '', anonymity: 'any', excludeMine: false, excludeExpired: true,
    statusFilter: 'any', hospitalWithinMin: null,
    locationFilter: 'any', regions: [],
    ffMin: null, ffMax: null, bsMin: null, bsMax: null, ffFilter: 'any',
  };
}

export function defaultSettings(): BountySettings {
  return {
    listInterval: 300, statusInterval: 120, statusCap: 40, maxPages: 20,
    budgetMode: 'adaptive', windowReserve: 10,
    autoRefresh: true, myId: null,
  };
}

export function cloneFilter(f: BountyFilter): BountyFilter { return { ...f }; }
