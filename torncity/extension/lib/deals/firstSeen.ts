// 扫货域 · 首次命中时点（纯函数，Node 可测）
// 背景：挂单的 checkedAt 来自上游 last_checked（最近一次核实时间），每轮完整查询都会刷新。

// 列表「新买点优先」若按它排序，同一卖家的老机会会每扫一次就被顶到第一位。
// 本模块把「首次扫到该卖家的时刻」单独钉在快照上：重复扫描沿用旧值，只有卖家消失后重现才重置。
// checkedAt 保持本轮原值，过期灰显 / 去重 / 事件数据流仍按它判定，不受这里影响。
export interface FirstSeenRow {
  sellerId: number | null;
  checkedAt: number;
  firstSeenAt?: number;
}

/**
 * 给本轮挂单打上首次命中时点：
 * - 上一轮快照里同一卖家仍在 → 沿用它的 firstSeenAt；旧快照没这个字段时退回它的 checkedAt（兼容迁移）；
 * - 上一轮没有该卖家（首次扫到 / 消失后重现）→ 用本轮扫描时刻 nowSec（Unix 秒）；
 * - 卖家 id 为空的行各自按本轮时刻计（本来就不参与卖家聚合）。
 *
 * 返回新对象，不改入参；checkedAt 等原有字段原样保留。
 */
export function stampFirstSeen<P extends FirstSeenRow, N extends FirstSeenRow>(
  prev: ReadonlyArray<P>,
  next: ReadonlyArray<N>,
  nowSec: number,
): Array<N & { firstSeenAt: number }> {
  const first = new Map<number, number>();
  for (const l of prev) {
    if (l.sellerId == null) continue;
    const v = l.firstSeenAt ?? l.checkedAt;
    const cur = first.get(l.sellerId);
    if (cur == null || v < cur) first.set(l.sellerId, v);
  }
  return next.map((l) => ({
    ...l,
    firstSeenAt: l.sellerId != null ? (first.get(l.sellerId) ?? nowSec) : nowSec,
  }));
}

/** 一组挂单的首次命中时点 = 组内最早的那个；旧数据无字段时退回该行 checkedAt */
export function groupFirstSeen(rows: ReadonlyArray<{ firstSeenAt?: number; checkedAt: number }>, fallback: number): number {
  let min = Infinity;
  for (const r of rows) {
    const v = r.firstSeenAt ?? r.checkedAt;
    if (v < min) min = v;
  }
  return Number.isFinite(min) ? min : fallback;
}
