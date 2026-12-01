// 昨日快照对比（纯函数，Node 可测）：今日 vs 昨日 company_employees → 结构化 diff
// 与旧 js/modules/snapshot.js 逐行为等价。输入为 API 原始员工对象（含 id/name/position/days_in_company/effectiveness）

// 快照差值只消费这几个字段：用域内最小契约，避免与 types.ts 的同名 SnapshotEmployee 撞车（已发布接口只留后者）
export interface SnapshotEmployee {
  id: number;
  name?: string;
  position?: string | null;
  days_in_company?: number;
  /** 官方 employee.effectiveness（字段名稳定、取值可能是字符串/缺省，读取处一律 Number() 化） */
  effectiveness?: Record<string, unknown> | null;
}

export interface SnapshotLike {
  date: string;
  ts?: number;
  employees?: SnapshotEmployee[];
  [k: string]: unknown;
}

/** 从快照记录里取最近一条早于今天的（快照按本地日期键存储）；泛型保留调用方的行类型 */
export function pickYesterday<T extends SnapshotLike>(snapshots: T[] | null | undefined, todayKeyStr: string): T | null {
  const older = (snapshots || [])
    .filter((s) => s && s.date && s.date < todayKeyStr && Array.isArray(s.employees))
    .sort((a, b) => (a.date < b.date ? -1 : 1));
  return older.length ? (older[older.length - 1] ?? null) : null;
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
}

const strPos = (v: unknown) => String(v ?? '—');

/** 员工 diff（全编制口径 + 同人口径） */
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
    });
  }
  stayed.sort((a, b) => (Number(b.moved) - Number(a.moved)) || (Math.abs(b.totalAfter - b.totalBefore) - Math.abs(a.totalAfter - a.totalBefore)));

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
  };
}
