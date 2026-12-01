// 经济收益模块 · 日志覆盖区间（纯函数，Node 可测）
// 日志是追加型的（同一条永不变更），所以「哪些时间段已经完整抓到」可以永久信任。
// 覆盖表 = 一组互不重叠的闭区间（秒级）；抓取与查询都只针对缺口，抓过的区间不再重抓。
// 依据 docs/经济收益/技术文档.md §9。

export interface Coverage {
  from: number;
  to: number;
  /** 该区间抓取完成的时刻（诊断用） */
  ts?: number;
}

/** 相邻区间间隔 ≤ 1 秒视为连续（官方分页是纳秒级游标，秒级边界可能切在多条日志中间） */
const TOUCH_TOLERANCE = 1;

/** 排序 + 合并重叠 / 相邻区间 */
export function normalizeCoverage(list: Coverage[]): Coverage[] {
  const sorted = list
    .filter((c) => c && Number.isFinite(c.from) && Number.isFinite(c.to) && c.to >= c.from)
    .sort((a, b) => a.from - b.from);
  const out: Coverage[] = [];
  for (const c of sorted) {
    const last = out[out.length - 1];
    if (last && c.from <= last.to + TOUCH_TOLERANCE) {
      last.to = Math.max(last.to, c.to);
      last.ts = Math.max(last.ts ?? 0, c.ts ?? 0) || undefined;
    } else {
      out.push({ ...c });
    }
  }
  return out;
}

/** 记入一段已完整抓取的区间（自动合并相邻段） */
export function addCoverage(list: Coverage[], add: Coverage): Coverage[] {
  return normalizeCoverage([...list, add]);
}

/** target 中尚未被覆盖的缺口（从新到旧返回，抓取时先补最新的） */
export function coverageGaps(list: Coverage[], target: { from: number; to: number }): { from: number; to: number }[] {
  const { from, to } = target;
  if (!(to >= from)) return [];
  const gaps: { from: number; to: number }[] = [];
  let cursor = from;
  for (const c of normalizeCoverage(list)) {
    if (c.to < cursor) continue;
    if (c.from > to) break;
    if (c.from > cursor) gaps.push({ from: cursor, to: Math.min(c.from - TOUCH_TOLERANCE, to) });
    cursor = Math.max(cursor, c.to + TOUCH_TOLERANCE);
    if (cursor > to) break;
  }
  if (cursor <= to) gaps.push({ from: cursor, to });
  return gaps
    .filter((g) => g.to >= g.from)
    .sort((a, b) => b.from - a.from);
}

/** 覆盖比例（0~1），用于工具条显示「缓存 100%」 */
export function coverageRatio(list: Coverage[], target: { from: number; to: number }): number {
  const span = target.to - target.from;
  if (span <= 0) return 1;
  const missing = coverageGaps(list, target).reduce((s, g) => s + (g.to - g.from + 1), 0);
  return Math.max(0, Math.min(1, 1 - missing / (span + 1)));
}

/**
 * 串行执行器：同一个队列上的任务按提交顺序串行执行，前一个结束才开下一个。
 * 覆盖表是「读 → 改 → 写」，并发补抓各自持一份旧快照、后写的会把先记的区间吞掉，
 * 所以所有写入必须排进同一条队列。
 */
export function createSerialQueue(): <T>(fn: () => Promise<T>) => Promise<T> {
  let tail: Promise<unknown> = Promise.resolve();
  return <T>(fn: () => Promise<T>): Promise<T> => {
    const run = tail.then(fn, fn);
    tail = run.then(() => undefined, () => undefined);
    return run;
  };
}
