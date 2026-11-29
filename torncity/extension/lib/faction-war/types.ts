// 帮派战目标看板 · 领域类型（需求 docs/帮派战目标看板/需求文档.md）
// 分层：本目录 = 帮派战域（纯函数 + I/O 编排，禁 DOM）；UI 状态在 lib/stores/factionWar.ts

/** 在线状态（v2 last_action.status 透传） */
export type OnlineState = 'Online' | 'Idle' | 'Offline';

/** 位置归类（冰蛙口径）：城内 = Okay/Hospital/Jail 等；城外 = Abroad/Traveling（含海外住院） */
export type Location = 'town' | 'outside';

/** ffscouter get-stats 单人结果（解析后统一时间戳为 ms） */
export interface FfStat {
  playerId: number;
  fairFight: number | null;
  bsEstimate: number | null;
  bsHuman: string | null;
  lastUpdated: number | null;      // unix ms
  noData: boolean;                 // ffscouter 未收录该玩家
}

/** 看板成员行 = v2 FactionMember 归一化 + ffscouter 合并结果 */
export interface FactionMemberRow {
  xid: number;
  name: string;
  level: number;
  position: string;
  daysInFaction: number;
  lastActionTs: number;            // unix s
  online: string;
  state: string;                   // Okay/Hospital/Abroad/Traveling/Jail…（透传字符串）
  statusDesc: string;
  details: string;
  hospital: boolean;               // 住院中（state=Hospital 或 details 含 hospital）
  hospitalUntil: number;           // 出院时间戳（unix s；不在院 = 0）
  location: Location;
  revivable: boolean;              // v2 is_revivable
  earlyDischarge: boolean;         // v2 has_early_discharge
  noData: boolean;                 // 无 ffscouter 数据（未阅兵或未收录）
  bs: number | null;               // bs_estimate
  bsHuman: string | null;          // bs_estimate_human
  ff: number | null;               // fair_fight（服务端按 key 持有者计算）
  ffUpdatedAt: number | null;      // last_updated（unix ms）
}

/** 帮派快照（faction_targets store 一行，keyPath factionId） */
export interface FactionSnapshot {
  factionId: number;
  factionName: string;
  tag: string;
  tagImage: string;                // factiontags.torn.com 图片（展示用）
  membersScannedAt: number;        // 成员列表拉取时间（ms）
  ffScannedAt: number | null;      // 最近一次 ffscouter 阅兵完成时间（ms）
  members: FactionMemberRow[];
}

/**
 * 过滤器（需求 §4，可叠加）。
 * 住院剩余过滤语义与冰蛙宝鉴一致：hospMin>0 时仅显示「住院中」且剩余时间满足比较的成员
 *（不在院的成员被该过滤隐藏）；hospMin=0 表示不启用。
 */
export interface TargetsFilters {
  q: string;                       // 名字 / XID 关键词
  online: OnlineState[];           // 空 = 不限
  locations: Location[];           // 空 = 不限
  hospOp: '>' | '<';               // '>' = 还要躺很久；'<' = 即将出院
  hospMin: number;                 // 分钟阈值；0 = 不过滤
  ffMin: number | null;
  ffMax: number | null;
  levelMin: number | null;
  levelMax: number | null;
  bsMin: number | null;
  bsMax: number | null;
  revivableOnly: boolean;
  showNoData: boolean;             // 是否显示未收录成员
}

export type SortKey = 'hospitalUntil' | 'bs' | 'ff' | 'level' | 'lastActionTs' | 'name' | 'online';
/** 0=默认 1=升 2=降（与 tableShell 三态契约一致） */
export type SortDir = 0 | 1 | 2;

export const DEFAULT_FILTERS: TargetsFilters = {
  q: '',
  online: [],
  locations: [],
  hospOp: '<',
  hospMin: 0,
  ffMin: null,
  ffMax: null,
  levelMin: null,
  levelMax: null,
  bsMin: null,
  bsMax: null,
  revivableOnly: false,
  showNoData: false,
};

/** 默认过滤器（深拷贝工厂：reactive 复用时避免共享数组引用） */
export function makeDefaultFilters(): TargetsFilters {
  return { ...DEFAULT_FILTERS, online: [], locations: [] };
}
