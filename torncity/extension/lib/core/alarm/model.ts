// 提醒闹钟模块 · 纯函数层（类型 / 触发时刻计算 / 调度判定）。
// 禁 DOM / 存储 / 网络 / 定时器（分层纪律，见 eslint PURE_LAYER_FILES）。
// 口径：triggerAt = fireAt - leadSeconds*1000；真正到点由 chrome.alarms 触发（最低 30s 下限，
// 见 docs/common/提醒闹钟模块-调研与方案.md §3）。本文件只做纯计算，副作用在 registry/scheduler/ring。

export interface AlarmSound {
  /** 是否响铃（缺省按开） */
  enabled: boolean;
  /** 相对扩展根的音频路径（缺省 DEFAULT_RING_FILE） */
  file?: string;
  /** 是否循环（缺省 true） */
  loop?: boolean;
  /** 自动停止秒数（缺省 DEFAULT_AUTO_STOP_SEC；0 = 只能手动停） */
  autoStopSec?: number;
  /** 音量 0–1（缺省 DEFAULT_VOLUME） */
  volume?: number;
}

export interface AlarmAction {
  /** 点通知要打开的扩展页路由，如 '#/travel' */
  popup?: string;
  /** 完整外链（如 Torn 页面 gym.php / item.php），优先于 popup */
  url?: string;
}

export interface AlarmSpec {
  /** 命名空间:业务键，天然去重，如 'travel:arrive'、'drug:ready' */
  id: string;
  /** 目标时刻（epoch 毫秒） */
  fireAt: number;
  /** 提前秒数（缺省 DEFAULT_LEAD_SECONDS） */
  leadSeconds?: number;
  title: string;
  message: string;
  sound?: AlarmSound;
  onClick?: AlarmAction | 'none';
  /** 通知上是否带「停止闹钟」按钮（缺省 true） */
  showStopButton?: boolean;
}

export interface AlarmRecord extends AlarmSpec {
  triggerAt: number;
  createdAt: number;
  firedAt?: number;
}

export const DEFAULT_LEAD_SECONDS = 30;
/** 内置默认铃声：CC0「Ambient Bird Sounds」by isaiah658（OpenGameArt.org），30.7s 鸟鸣环境声 */
export const DEFAULT_RING_FILE = 'audio/birds-ambience.ogg';
export const DEFAULT_AUTO_STOP_SEC = 60;
export const DEFAULT_VOLUME = 0.9;
export const MAX_LEAD_SECONDS = 3600;
/** 用户上传铃声的最大体积（IndexedDB rings 表；防爆配额） */
export const MAX_USER_RING_BYTES = 3 * 1024 * 1024;
/** 已进入/越过提醒窗口时，chrome.alarms 的 when 至少推后这么多（配合 alarms 自身 30s 下限） */
export const MIN_SCHEDULE_DELAY_MS = 1500;

export function clampLeadSeconds(value: unknown): number {
  const n = Number(value);
  if (!Number.isFinite(n) || n < 0) return DEFAULT_LEAD_SECONDS;
  return Math.min(Math.floor(n), MAX_LEAD_SECONDS);
}

export function clampAutoStopSec(value: unknown): number {
  const n = Number(value);
  if (!Number.isFinite(n) || n < 0) return DEFAULT_AUTO_STOP_SEC;
  return Math.min(Math.floor(n), 3600);
}

/** 计划的提前触发时刻（可能已过去；真正排程用 scheduleWhen 夹到未来） */
export function computedTriggerAt(fireAt: number, leadSeconds?: number): number {
  return fireAt - clampLeadSeconds(leadSeconds) * 1000;
}

/** chrome.alarms 的 when：正常按 triggerAt；已进入提醒窗口时不得早于 now+最小间隔（alarms 自身 30s 下限） */
export function scheduleWhen(fireAt: number, leadSeconds: number | undefined, now: number): number {
  return Math.max(computedTriggerAt(fireAt, leadSeconds), now + MIN_SCHEDULE_DELAY_MS);
}

export function isSameFlight(record: Pick<AlarmRecord, 'fireAt'> | null, spec: Pick<AlarmSpec, 'fireAt'>): boolean {
  return !!record && record.fireAt === spec.fireAt;
}

/** 同一航班已提醒过（fireAt 相同且 firedAt 有值）→ 扫描不要重复调度，避免一分钟一响 */
export function shouldSkipReschedule(existing: AlarmRecord | null, spec: AlarmSpec): boolean {
  return !!existing && existing.fireAt === spec.fireAt && existing.firedAt != null;
}

/** 测试预演的业务 id（registry 临时行，触发后即清；通知 id = alarm:test:preview:<now>） */
export const TEST_ALARM_ID = 'test:preview';

/** 测试预演 record：文案明确标「测试」防误认真实航班；声音/自动停/铃声/音量透传设置；点卡片不跳页（onClick 'none'）。
 *  与真实触发同一套消费路径（fireAlarm → 响铃 + 通知 + 停止按钮路由），只是不建 chrome.alarms。 */
export function testAlarmRecord(input: { soundEnabled: boolean; autoStopSec: number; now: number; file?: string; volume?: number }): AlarmRecord {
  const stop = input.autoStopSec > 0 ? ` ${input.autoStopSec} 秒后自动停` : '，需手动停止';
  return {
    id: TEST_ALARM_ID,
    fireAt: input.now,
    leadSeconds: 0,
    triggerAt: input.now,
    createdAt: input.now,
    title: '🔔 测试通知 · 闹钟效果预演',
    message: `这是一次测试触发（非真实航班）：循环铃声${stop}；点「停止闹钟」按钮或本卡片即停`,
    sound: { enabled: input.soundEnabled, loop: true, autoStopSec: input.autoStopSec, volume: input.volume ?? DEFAULT_VOLUME, file: input.file },
    onClick: 'none',
    showStopButton: true,
  };
}

// ── CD / 资源满类（drug,medical,booster / energy,nerve）的去重状态机 ──
// 这类业务与 travel 不同：官方值随时间递减但 fireAt≈常量（fullAt = server_time + fulltime 稳定），
// 「已响过」不能靠 fireAt 相同判定（速率变化会让 fireAt 漂移重排清掉 firedAt → 一分钟一响）。
// 语义是状态翻转：同一轮就绪只响一次，状态离开（消耗/进新 CD）后重排自动重置。

/** 同轮容忍：新 fireAt 与已排 fireAt 差在此之内视为同一轮，不动（保 firedAt） */
export const READY_DRIFT_TOLERANCE_MS = 120_000;

/** 音量钳制：非法值回落默认，范围 0–1（一位小数精度） */
export function clampVolume(value: unknown): number {
  const n = Number(value);
  if (!Number.isFinite(n)) return DEFAULT_VOLUME;
  return Math.round(Math.max(0, Math.min(1, n)) * 10) / 10;
}

/** 多闹钟同时到点的通知文案合并（P1「后到合并进当前通知文案，不叠通知」）：
 *  标题用首个 + 计数，正文逐条列出。合并上限 6 条防通知卡过长（超过 6 条只展示前 6 条，标题计数封顶 6）。 */
export const MERGE_MAX_ALARMS = 6;

export function mergeAlarmText(curTitle: string, curMessage: string, count: number, nextTitle: string, nextMessage: string): { title: string; message: string } {
  const n = Math.min(count + 1, MERGE_MAX_ALARMS);
  const lines = curMessage.split('\n').filter((l) => l.trim());
  if (count === 1 && lines.length) {
    // 首次合并：把首条正文改写为列表项，再加新条
    lines[0] = `· ${lines[0]}`;
  }
  if (count < MERGE_MAX_ALARMS && lines.length < MERGE_MAX_ALARMS) lines.push(`· ${nextTitle} ${nextMessage}`);
  return { title: `🔔 ${n} 个提醒同时到点`, message: lines.join('\n') };
}

export type ReadyAction = 'skip' | 'seed' | 'reschedule' | 'fire-now';

/** CD / 资源满类的每 tick 决策：
 *  - 未就绪（fullInSec > 0）：已有同轮排程（fireAt 差 ≤ 容忍）→ skip；否则 reschedule（新轮/漂移大，覆盖 firedAt）
 *  - 已就绪（readyNow）：
 *      · 本轮已响过（firedAt 有值）→ skip
 *      · 首次观测（existing == null，无基线）→ seed（只记基线不响，避免刚开启提醒就把已就绪的全员立刻响一遍）
 *      · 已排程未响（existing 有、firedAt 无）→ fire-now（含「排了闹钟没到点但实际已就绪」的提前响） */
export function readyAction(
  existing: AlarmRecord | null,
  newFireAt: number,
  readyNow: boolean,
  toleranceMs: number = READY_DRIFT_TOLERANCE_MS,
): ReadyAction {
  if (readyNow) {
    if (existing?.firedAt != null) return 'skip';
    if (!existing) return 'seed';
    return 'fire-now';
  }
  if (existing && Math.abs(existing.fireAt - newFireAt) <= toleranceMs) return 'skip';
  return 'reschedule';
}

// ── 后台扫描实时快照（app 层 scanAlarms 每轮落一份到 chrome.storage.local，弹出窗打开时秒上屏） ──

export interface AlarmLiveTravel {
  destination: string | null;
  method: string | null;
  /** 落地时刻 ms（只认未来时刻；不在飞为 null） */
  arrivalAt: number | null;
  timeLeft: number | null;
}

export interface AlarmLiveBar { cur: number; max: number; fullSec: number }

export interface AlarmLiveSnapshot {
  fetchedAt: number;
  serverTimeSec: number;
  travel: AlarmLiveTravel | null;
  /** 最近一次扫到 cooldowns 的结果；null = 从未扫过（该域提醒关闭或从未成功）——不能当 0 用（0 会被显示成「就绪」） */
  cds: { medical: number; drug: number; booster: number } | null;
  /** 最近一次扫到 bars 的结果；null = 从未扫过（不能当全零用，否则能量条显示「已满」） */
  bars: { energy: AlarmLiveBar; nerve: AlarmLiveBar; happy: AlarmLiveBar } | null;
}

/** 由本轮扫描结果合并出实时快照。undefined = 本轮没扫这个域（保留上一份）；
 *  travel 显式 null = 本轮扫了且不在飞（清掉旧飞行，不能拿上一次的飞行冒充现在）；
 *  cds / bars 从未扫过时保持 null（不写零值冒充数据）。 */
export function buildLiveSnapshot(input: {
  prev: AlarmLiveSnapshot | null;
  now: number;
  serverTimeSec: number;
  travel?: AlarmLiveTravel | null;
  cds?: { medical: number; drug: number; booster: number };
  bars?: { energy: AlarmLiveBar; nerve: AlarmLiveBar; happy: AlarmLiveBar };
}): AlarmLiveSnapshot {
  const p = input.prev;
  return {
    fetchedAt: input.now,
    serverTimeSec: input.serverTimeSec,
    travel: input.travel !== undefined ? input.travel : (p?.travel ?? null),
    cds: input.cds !== undefined ? input.cds : (p?.cds ?? null),
    bars: input.bars !== undefined ? input.bars : (p?.bars ?? null),
  };
}
