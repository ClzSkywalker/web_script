// 悬赏域 · 排序（纯函数，零 I/O）——展示层三态排序的取值与比较（作用于合并后的行）
import type { MergedBountyRow } from './merge';

/** 可排序的列（操作列不可排）；状态与出院时间分两列（与帮派战看板同口径） */
export type BountySortKey = 'target' | 'reward' | 'quantity' | 'reason' | 'lister' | 'until' | 'bs' | 'ff' | 'state' | 'discharge';

/** 状态列分组序：可行动 → 住院 → 监狱 → 飞行中 → 海外 → 未知（未核验恒沉底） */
const STATE_ORDER: Record<string, number> = { okay: 0, hospital: 1, jail: 2, traveling: 3, abroad: 4, unknown: 5 };

/** 数值比较：无数据（null/undefined/非有限）永远沉底，不随升降翻转 */
function cmpNum(a: number | null | undefined, b: number | null | undefined, dir: 1 | 2): number {
  const an = a == null || !Number.isFinite(a);
  const bn = b == null || !Number.isFinite(b);
  if (an && bn) return 0;
  if (an) return 1;
  if (bn) return -1;
  return dir === 1 ? a - b : b - a;
}

/** 字符串比较：空 / 匿名永远沉底 */
function cmpStr(a: string | null | undefined, b: string | null | undefined, dir: 1 | 2): number {
  const as = (a ?? '').trim();
  const bs = (b ?? '').trim();
  if (!as && !bs) return 0;
  if (!as) return 1;
  if (!bs) return -1;
  return as.localeCompare(bs, 'zh') * (dir === 1 ? 1 : -1);
}

/** 出院列排序（用户口径：按住院时间顺序排，没住院的放前面，住院的按出院倒计时排）：
 *  升序 = 未住院（可行动/监狱/飞行/海外）→ 住院且剩余时间从短到长（无 until 视为最久）；
 *  降序 = 住院从长到短 → 未住院；未核验（无状态数据）恒沉底；同组内保持原顺序（稳定排序）。
 */
function cmpDischarge(a: MergedBountyRow, b: MergedBountyRow, dir: 1 | 2): number {
  const sa = a.st;
  const sb = b.st;
  if (!sa && !sb) return 0;
  if (!sa) return 1;
  if (!sb) return -1;
  const ah = sa.hospital;
  const bh = sb.hospital;
  if (ah !== bh) {
    // 升序：未住院在前；降序：住院在前
    return dir === 1 ? (ah ? 1 : -1) : (ah ? -1 : 1);
  }
  if (!ah) return 0;                               // 都没住院：保持原序
  const ar = a.remain ?? Number.POSITIVE_INFINITY; // 无到期时刻（until=0）当作最久
  const br = b.remain ?? Number.POSITIVE_INFINITY;
  if (ar === br) return 0;
  return dir === 1 ? ar - br : br - ar;
}

/** 状态列：按状态分组（可行动 → 住院 → 监狱 → 飞行中 → 海外 → 未知）；未核验恒沉底 */
function cmpState(a: MergedBountyRow, b: MergedBountyRow, dir: 1 | 2): number {
  const sa = a.st;
  const sb = b.st;
  if (!sa && !sb) return 0;
  if (!sa) return 1;
  if (!sb) return -1;
  const ar = STATE_ORDER[sa.state] ?? 99;
  const br = STATE_ORDER[sb.state] ?? 99;
  if (ar === br) return 0;
  return dir === 1 ? ar - br : br - ar;
}

export function compareBountyRows(a: MergedBountyRow, b: MergedBountyRow, key: BountySortKey, dir: 1 | 2): number {
  switch (key) {
    case 'target':
      return cmpNum(a.b.targetLevel, b.b.targetLevel, dir);
    case 'reward':
      return cmpNum(a.maxReward, b.maxReward, dir);
    case 'quantity':
      return cmpNum(a.totalQuantity, b.totalQuantity, dir);
    case 'reason':
      return cmpStr(a.reasonText, b.reasonText, dir);
    case 'lister':
      return cmpStr(a.listerSort, b.listerSort, dir);
    case 'until':
      return cmpNum(a.earliestUntil > 0 ? a.earliestUntil : null, b.earliestUntil > 0 ? b.earliestUntil : null, dir);
    case 'bs':
      return cmpNum(a.ff && !a.ff.noData ? a.ff.bsEstimate : null, b.ff && !b.ff.noData ? b.ff.bsEstimate : null, dir);
    case 'ff':
      return cmpNum(a.ff && !a.ff.noData ? a.ff.fairFight : null, b.ff && !b.ff.noData ? b.ff.fairFight : null, dir);
    case 'state':
      return cmpState(a, b, dir);
    case 'discharge':
      return cmpDischarge(a, b, dir);
    default:
      return 0;
  }
}

/** 按排序键排序（不改原数组）；key 为空 / dir=0 → 原样返回（合并行的默认序 = 最高单条赏金降序） */
export function sortBountyRows<T extends MergedBountyRow>(
  rows: T[], key: string | null | undefined, dir: number | undefined,
): T[] {
  if (!key || (dir !== 1 && dir !== 2)) return rows;
  const k = key as BountySortKey;
  return [...rows].sort((a, b) => compareBountyRows(a, b, k, dir));
}
