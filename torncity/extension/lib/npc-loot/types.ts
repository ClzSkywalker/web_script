// NPC Loot 域 · 类型与常量（纯函数层：零 DOM / 存储 / 网络；docs/npc-loot/技术文档.md §2）

export type LootLevel = 1 | 2 | 3 | 4 | 5;
export type DataSource = 'lzpt' | 'official';
export type LootPhase = 'scheduled' | 'attack' | 'idle' | 'paused' | 'fallback';

/** 等级阈值（分钟，从 hosp_out 起算；区间上界见 levelAtElapsedMin） */
export const LOOT_OFFSETS_MIN: Readonly<Record<LootLevel, number>> = { 1: 0, 2: 30, 3: 90, 4: 210, 5: 450 };
export const TARGET_LEVEL: LootLevel = 4;
/** 距阈值 ≤ 10 分钟进入高频轮询 / 行强调窗口（秒） */
export const NEAR_WINDOW_SEC = 600;
/** 排期卡 / 行动提示的分段阈值（秒） */
export const HINT_JOIN_WINDOW_SEC = 180;
export const HINT_HOLD_WINDOW_SEC = 300;
export const HINT_PREP_WINDOW_SEC = 600;

export const POLL_IDLE_MS = 30_000;
export const POLL_NEAR_MS = 10_000;
export const POLL_ATTACK_MS = 5_000;
export const POLL_BACKOFF_MS = [15_000, 30_000, 60_000] as const;
export const POLL_OFFICIAL_MS = 30_000;
/** 官方降级每轮最多查几只（需求 §5.4：常驻 5 只 + 当月季节 1 只 = 6；超出的不查） */
export const MAX_OFFICIAL_NPCS = 6;
export const MANUAL_MIN_GAP_MS = 3_000;
export interface ScheduleSlotDef {
  /** TCT（= UTC）的 HH:mm 展示文本（约数带 ~） */
  tct: string;
  /** 当天 UTC 分钟数（用于换算本地时区与估算下一场） */
  minutesOfDayUtc: number;
  /** 社区惯例的约数时段（17:30 为约数） */
  approximate: boolean;
}
export const SCHEDULE_SLOT_DEFS: readonly ScheduleSlotDef[] = [
  { tct: '06:00', minutesOfDayUtc: 6 * 60, approximate: false },
  { tct: '12:00', minutesOfDayUtc: 12 * 60, approximate: false },
  { tct: '17:30', minutesOfDayUtc: 17 * 60 + 30, approximate: true },
  { tct: '23:00', minutesOfDayUtc: 23 * 60, approximate: false },
];
export const SCHEDULE_SLOTS_TCT: readonly string[] = SCHEDULE_SLOT_DEFS.map((d) => (d.approximate ? `~${d.tct}` : d.tct));
/** 社区惯例场次换算到展示时区后的结果（估算用；非官方排期） */
export interface RoutineSlot {
  tct: string;              // 06:00 / 12:00 / 17:30 / 23:00（UTC 墙钟）
  ts: number;               // 该惯例场次的下一个 UTC 绝对时刻（Unix 秒）
  localLabel: string;       // 展示时区：14:00 / 次日 01:30 / MM-DD HH:mm
  localClock: string;       // 展示时区 MM-DD HH:mm
  dayLabel: 'same' | 'next' | 'other';
  approximate: boolean;
}

// ── LZPT 原始响应（GET https://api.lzpt.io/loot）──
export interface LzptTime {
  clear: number;      // 计划清怪时刻（Unix 秒）；0 = 未排期 / 正在开打 / 暂停
  current: number;    // 服务器当前时间（Unix 秒）
  attack: boolean;
  reason?: string;
}
export interface LzptNpc {
  id: number;
  name: string;
  hospOut: number;    // 离开医院的时刻：已出院为过去 / 住院中为未来（Unix 秒）
  next: boolean;      // 本轮是否参战
  lifeCurrent: number;
  lifeMax: number;
}
export interface LzptLoot {
  time: LzptTime;
  npcs: Record<number, LzptNpc>;
  order: number[];
}

// ── 官方降级响应（GET /v2/user/{id}/basic）──
export interface OfficialNpc {
  id: number;
  name: string;
  state: string;         // 'Hospital' | 'Okay' | 其他
  details: string | null; // 住院：'Defeated by X'；出院：'Loot level I' | null（非活动期）
  description: string;
  until: number | null;  // 住院预计出院时刻（Unix 秒）；出院为 null
}

// ── 派生（model.buildView 输出；组件只读这些，不自行算口径）──
export interface RowHint {
  text: string;
  warn: boolean;
}
export interface NpcRow {
  id: number;
  name: string;
  seasonLabel: string | null;
  orderIndex: number;            // 1-based（order 中的位置）
  hospOut: number;
  inHospital: boolean;
  level: 0 | LootLevel;          // 0 = 住院中不可用
  elapsedMin: number;
  nextLevel: LootLevel | null;
  toNextSec: number | null;
  l4At: number;
  toL4Sec: number | null;        // 带符号：>0 未到；<=0 已过；住院 = null
  sinceL4Sec: number | null;
  sinceL5Sec: number | null;
  lifeCurrent: number | null;
  lifeMax: number | null;
  lifePct: number | null;
  next: boolean;
  hot: boolean;                  // 本轮 + 已出院 + 等级>=4 +（开打中 或 距 clear<=10 分钟）
  liveCandidate: boolean;        // 开打中启发式「可能正在打」
  hints: RowHint[];
}
export interface OrderChip {
  id: number;
  name: string;
  tone: 'off' | 'hosp' | 'low' | 'ok' | 'hot' | 'live';
  label: string;
}
export interface ClearWarning {
  id: number;
  name: string;
  kind: 'below-iv' | 'hospital';
  level?: LootLevel;
}
export interface ActionHint {
  tone: 'off' | 'prep' | 'go' | 'live';
  label: string;
  text: string;
}
export interface OfficialRow {
  id: number;
  name: string;
  seasonLabel: string | null;
  available: boolean;
  state: string;
  inHospital: boolean;
  levelText: string | null;      // 出院：官方 details 原文（'Loot level I' | null）
  defeatedBy: string | null;     // 住院：官方 details（'Defeated by X'）
  until: number | null;
  remainSec: number | null;
}
export interface NpcLootView {
  phase: LootPhase;
  source: DataSource;
  nowSec: number;
  clearAt: number | null;
  clearRemainSec: number | null;
  reason: string | null;          // 暂停原因（time.reason）
  clearAtLevelWarnings: ClearWarning[];
  rows: NpcRow[];                // 按 order 排序
  orderChips: OrderChip[];
  liveTargetId: number | null;
  nearestL4: { atL4: string[]; nextUp: { name: string; remainSec: number } | null } | null;
  /** 仅 idle 态：四个社区惯例场次的下一次出现（换算到展示时区；估算） */
  routineSlots: RoutineSlot[] | null;
  /** 仅 idle 态：下一场惯例场次估算（含剩余秒数） */
  nextRoutine: (RoutineSlot & { remainSec: number }) | null;
  hint: ActionHint;
  officialRows: OfficialRow[] | null;
}
export interface BuildViewInput {
  lzpt: LzptLoot | null;
  official: Record<number, OfficialNpc | null> | null;
  officialIds: number[];
  source: DataSource;
  nowSec: number;
}

export interface PollRow {
  next: boolean;
  inHospital: boolean;
  hospOut: number;
  level: 0 | LootLevel;
  toL4Sec: number | null;
}
export interface PollContext {
  phase: LootPhase;
  source: DataSource;
  failCount: number;
  clearRemainSec: number | null;
  rows: PollRow[];
  nowSec: number;
}
