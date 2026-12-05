// 结算前后对比（纯函数，Node 可测）：结算前 vs 结算后的 company_employees → 结构化 diff
// 口径（v0.15.10，用户 2026-12-05 裁定「对比时间改成公司结算前后」）：
//   公司日 = Torn 时间 18:00 结算划分（lib/utils/date.ts todayKey，与经营数据的日报归属是同一条线）
//   结算前 = 上个公司日结算前的最后一次加载 —— 能拿到的最贴近结算的状态
//   结算后 = 本公司日结算后的首次加载，落盘即冻结 —— 同日再加载只刷新「最后一次」，不改写它
// 与旧 js/modules/snapshot.js 逐行为等价的只有 diffEmployees 的总量口径；分量归因（compDelta）与取数为新增。
import { todayKey } from '../utils/date';

// 快照差值只消费这几个字段：用域内最小契约，避免与 types.ts 的同名 SnapshotEmployee 撞车（已发布接口只留后者）
export interface SnapshotEmployee {
  id: number;
  name?: string;
  position?: string | null;
  days_in_company?: number;
  /** 官方 employee.effectiveness（字段名稳定、取值可能是字符串/缺省，读取处一律 Number() 化） */
  effectiveness?: Record<string, unknown> | null;
}

/** 冻结的「结算后」快照：本公司日首次加载 */
export interface SettledCapture {
  ts?: number;
  employees?: SnapshotEmployee[];
}

export interface SnapshotLike {
  date: string;
  ts?: number;
  employees?: SnapshotEmployee[];
  settled?: SettledCapture | null;
  [k: string]: unknown;
}

/** 从快照记录里取最近一条早于今天的（快照按公司日键存储）；泛型保留调用方的行类型 */
export function pickYesterday<T extends SnapshotLike>(snapshots: T[] | null | undefined, todayKeyStr: string): T | null {
  const older = (snapshots || [])
    .filter((s) => s && s.date && s.date < todayKeyStr && Array.isArray(s.employees))
    .sort((a, b) => (a.date < b.date ? -1 : 1));
  return older.length ? (older[older.length - 1] ?? null) : null;
}

/** 官方九分量，顺序同官方 breakdown；label 用于汇总行，short 同主表列名 */
export const COMPONENTS = [
  { key: 'working_stats', label: '工作属性', short: '属' },
  { key: 'settled_in', label: '安定', short: '安' },
  { key: 'book', label: '读书', short: '书' },
  { key: 'merits', label: 'Merit', short: '点' },
  { key: 'director_education', label: '董事教育', short: '课' },
  { key: 'management', label: '管理补效', short: '理' },
  { key: 'wrong_gender', label: '性别', short: '性' },
  { key: 'addiction', label: '毒瘾', short: '药' },
  { key: 'inactivity', label: '不活跃', short: '离' },
] as const;
export type CompKey = (typeof COMPONENTS)[number]['key'];
export type CompValues = Record<CompKey, number>;

/** 九分量取值：缺失按 0，与 total 的读法一致，不做 Number() 以外的猜测 */
export function compsOf(e: SnapshotEmployee | null | undefined): CompValues {
  const c = e?.effectiveness || {};
  const out = {} as CompValues;
  for (const { key } of COMPONENTS) out[key] = Number(c[key]) || 0;
  return out;
}

export interface StayedRow {
  id: number;
  name: string;
  posBefore: string;
  posAfter: string;
  moved: boolean;
  totalBefore: number;
  totalAfter: number;
  wsBefore: number;
  wsAfter: number;
  daysBefore: number;
  daysAfter: number;
  /** 九分量逐项取值（归因用：谁的哪一项变了） */
  compBefore: CompValues;
  compAfter: CompValues;
}

/** 单个分量的同人口径合计变化 */
export interface CompDelta {
  key: CompKey;
  label: string;
  before: number;
  after: number;
  delta: number;
}

export interface EmployeeDiff {
  joined: { id: number; name: string; position: string }[];
  departed: { id: number; name: string; position: string; total: number }[];
  movedCount: number;
  totalBefore: number;
  totalAfter: number;
  totalDelta: number;
  stayedDelta: number;
  stayed: StayedRow[];
  /** 同人变化按九分量拆开（顺序同 COMPONENTS；合计 = stayedDelta，官方 total 允许 ±1 舍入差） */
  compDelta: CompDelta[];
}

const strPos = (v: unknown) => String(v ?? '—');

/** 员工 diff（全编制口径 + 同人口径 + 分量归因） */
export function diffEmployees(today: SnapshotEmployee[] | null, yesterday: SnapshotEmployee[] | null): EmployeeDiff {
  const yMap = new Map((yesterday || []).map((e) => [e.id, e]));
  const tMap = new Map((today || []).map((e) => [e.id, e]));
  const total = (e: SnapshotEmployee | undefined) => Number(e?.effectiveness?.total) || 0;
  const ws = (e: SnapshotEmployee | undefined) => Number(e?.effectiveness?.working_stats) || 0;

  const joined = (today || []).filter((e) => !yMap.has(e.id))
    .map((e) => ({ id: e.id, name: e.name ?? '', position: strPos(e.position) }));
  const departed = (yesterday || []).filter((e) => !tMap.has(e.id))
    .map((e) => ({ id: e.id, name: e.name ?? '', position: strPos(e.position), total: total(e) }));

  const stayed: StayedRow[] = [];
  let movedCount = 0, stayedBefore = 0, stayedAfter = 0;
  for (const t of today || []) {
    const y = yMap.get(t.id);
    if (!y) continue;
    stayedBefore += total(y);
    stayedAfter += total(t);
    const moved = strPos(y.position) !== strPos(t.position);
    if (moved) movedCount++;
    stayed.push({
      id: t.id, name: t.name ?? '',
      posBefore: strPos(y.position), posAfter: strPos(t.position), moved,
      totalBefore: total(y), totalAfter: total(t),
      wsBefore: ws(y), wsAfter: ws(t),
      daysBefore: Number(y.days_in_company) || 0, daysAfter: Number(t.days_in_company) || 0,
      compBefore: compsOf(y), compAfter: compsOf(t),
    });
  }
  stayed.sort((a, b) => (Number(b.moved) - Number(a.moved)) || (Math.abs(b.totalAfter - b.totalBefore) - Math.abs(a.totalAfter - a.totalBefore)));

  const compDelta = COMPONENTS.map(({ key, label }) => {
    const before = stayed.reduce((s, r) => s + r.compBefore[key], 0);
    const after = stayed.reduce((s, r) => s + r.compAfter[key], 0);
    return { key, label, before, after, delta: after - before };
  });

  // 全编制口径（含入职/离职对总盘的影响）+ 同人口径（纯表现变化）
  const totalBefore = (yesterday || []).reduce((s, e) => s + total(e), 0);
  const totalAfter = (today || []).reduce((s, e) => s + total(e), 0);

  return {
    joined,
    departed,
    movedCount,
    totalBefore,
    totalAfter,
    totalDelta: totalAfter - totalBefore,
    stayedDelta: stayedAfter - stayedBefore,
    stayed,
    compDelta,
  };
}

const DAY_MS = 86_400_000;

/** 公司日 key（= 下次结算日）→ 那次结算的时刻：当日 UTC 18:00 */
export function settleEndOf(dayKey: string): number {
  return Date.parse(`${dayKey}T18:00:00Z`);
}

/**
 * (from, to] 内跨过的结算次数与最近一次结算时刻。
 * from 之后（不含）的第一次结算 = from 所在公司日的收尾结算；to 早于它则一次也没跨过。
 */
export function settlementsBetween(from: number | null, to: number | null): { count: number; last: number | null } {
  if (from == null || to == null || !(to > from)) return { count: 0, last: null };
  const first = settleEndOf(todayKey(new Date(from)));
  if (to < first) return { count: 0, last: null };
  const count = Math.floor((to - first) / DAY_MS) + 1;
  return { count, last: first + (count - 1) * DAY_MS };
}

export interface SettlePair<T extends SnapshotLike = SnapshotLike> {
  /** 结算前：上个公司日的最后一次加载（没有更早的快照时 null）；泛型保留调用方的行类型 */
  before: T | null;
  /** 结算前 / 结算后两端时刻（ms） */
  beforeTs: number | null;
  afterTs: number | null;
  /** 结算前 → 结算后 跨过的结算次数与最近一次结算时刻 */
  settleCount: number;
  settledAt: number | null;
  /** 结算前 → 结算后 */
  diff: (EmployeeDiff & { date: string }) | null;
  /** 结算后 → 现在；无可见变化或没有冻结快照时 null */
  live: EmployeeDiff | null;
}

/** diff 里是否有任何可见变化（总量相抵的逐人变化也算） */
function hasChange(d: EmployeeDiff): boolean {
  return d.joined.length > 0 || d.departed.length > 0 || d.movedCount > 0
    || d.stayed.some((r) => r.totalAfter !== r.totalBefore);
}

/**
 * 结算前后对比取数：curKey = 当前数据所属公司日（按抓取时刻归属）。
 * 「结算后」取本公司日已冻结的首次加载；旧行没有冻结快照时退回当前数据（升级当天的降级口径）。
 */
export function settlePair<T extends SnapshotLike>(
  snaps: T[] | null | undefined,
  curKey: string,
  live: SnapshotEmployee[],
  liveTs: number | null,
): SettlePair<T> {
  const before = pickYesterday(snaps, curKey);
  const cur = (snaps || []).find((s) => s && s.date === curKey) ?? null;
  const frozen = cur?.settled && Array.isArray(cur.settled.employees) ? cur.settled : null;
  const afterEmps: SnapshotEmployee[] = frozen?.employees ?? live;
  const afterTs = frozen?.ts ?? liveTs;
  // 旧快照缺 ts：按该公司日收尾结算的前一刻计（那是它最晚可能的时刻，且仍算在结算之前）
  const beforeTs = before
    ? (typeof before.ts === 'number' && Number.isFinite(before.ts) ? before.ts : settleEndOf(before.date) - 1)
    : null;
  const { count, last } = settlementsBetween(beforeTs, afterTs);
  const diff = before ? { date: before.date, ...diffEmployees(afterEmps, before.employees ?? null) } : null;
  let liveDiff: EmployeeDiff | null = null;
  if (frozen) {
    const d = diffEmployees(live, afterEmps);
    liveDiff = hasChange(d) ? d : null;
  }
  return { before, beforeTs, afterTs, settleCount: count, settledAt: last, diff, live: liveDiff };
}
