// 悬赏域 · 过滤谓词（纯函数，零 I/O）——服务端无过滤，全部本地判
//
// 过滤优先级（按数据成本从低到高；低成本的先筛，把昂贵的逐人请求只花在筛剩的候选上）：
//   L1 列表字段：翻页时一次拿到（0 额外请求）→ 金额 / 等级 / 事由 / 匿名 / 排除我挂 / 未过期（passBaseFilter）
//   L2 批量数据：ffscouter 一次批量取（1 请求 / 200 人，不占 Torn 窗口）→ FF / 战力（passFfFilter）
//   L3 逐人数据：profile 1 请求 / 人（占 Torn 窗口，最贵）→ 状态 / 位置 / 城市（passStatusFilter / passLocationFilter）
// 展示用 passFilter 按 L1 → L2 → L3 短路；逐人核验候选池用 selectStatusCandidates 先过 L1 + L2。
import type { Bounty, BountyFilter, BountyStatusInfo } from './types';
import type { FfStat } from '../utils/ffstats';

export interface FilterContext {
  /** 自己 id（排除我挂的）；null = 未知，excludeMine 不生效 */
  myId: number | null;
  /** 当前时刻（Unix 秒），用于到期判断 */
  nowSec: number;
}

/** 金额/等级/事由/匿名/排除我挂/未过期 —— 不含状态（状态需额外核验） */
export function passBaseFilter(b: Bounty, f: BountyFilter, ctx: FilterContext): boolean {
  if (f.amountMin != null && b.reward < f.amountMin) return false;
  if (f.amountMax != null && b.reward > f.amountMax) return false;
  if (f.levelMin != null && b.targetLevel < f.levelMin) return false;
  if (f.levelMax != null && b.targetLevel > f.levelMax) return false;
  const kw = f.reasonKeyword.trim().toLowerCase();
  if (kw && !(b.reason ?? '').toLowerCase().includes(kw)) return false;
  if (f.anonymity === 'named' && b.isAnonymous) return false;
  if (f.anonymity === 'anon' && !b.isAnonymous) return false;
  if (f.excludeMine && ctx.myId != null && b.listerId === ctx.myId) return false;
  if (f.excludeExpired && b.validUntil > 0 && b.validUntil <= ctx.nowSec) return false;
  return true;
}

export function hasStatusFilter(f: BountyFilter): boolean {
  return f.statusFilter !== 'any';
}

/** 是否设了位置 / 城市条件（这两项也依赖状态核验） */
export function hasLocationFilter(f: BountyFilter): boolean {
  return f.locationFilter !== 'any' || f.regions.length > 0;
}

/** 是否设了 FF / 战力条件（依赖 ffscouter 数据） */
export function hasFfFilter(f: BountyFilter): boolean {
  return f.ffMin != null || f.ffMax != null || f.bsMin != null || f.bsMax != null || f.ffFilter !== 'any';
}

/** 数值是否落在闭区间内；两端为 null 表示该端不限。`v == null`（无数据）不算命中 */
export function inRange(v: number | null | undefined, min: number | null, max: number | null): boolean {
  if (v == null) return false;
  if (min != null && v < min) return false;
  if (max != null && v > max) return false;
  return true;
}

/** 是否任何需要状态核验的条件（决定要不要花请求） */
export function needsStatus(f: BountyFilter): boolean {
  return hasStatusFilter(f) || hasLocationFilter(f);
}

/**
 * FF / 战力维度。数据来自 ffscouter（未收录 = noData / undefined）。
 * 未取到（undefined）时：只有「没有 FF 条件」才放行。
 */
export function passFfFilter(st: FfStat | undefined, f: BountyFilter): boolean {
  if (!hasFfFilter(f)) return true;
  if (f.ffFilter === 'none') return !st || st.noData || st.fairFight == null;
  if (!st || st.noData) return false;
  if (f.ffFilter === 'has' && st.fairFight == null) return false;
  // FF / 战力都是**范围**（任一端为 null 即该端不限）
  if ((f.ffMin != null || f.ffMax != null) && !inRange(st.fairFight, f.ffMin, f.ffMax)) return false;
  if ((f.bsMin != null || f.bsMax != null) && !inRange(st.bsEstimate, f.bsMin, f.bsMax)) return false;
  return true;
}

/**
 * 状态维度：需 statusInfo。
 * 未核验（undefined）时，只有在「没有状态条件」时放行；有状态条件则等核验后再判（返回 false）。
 *
 * statusFilter 语义：
 * - attackable   ：可行动（Okay）
 * - excludeHospital：排除住院中
 * - hospitalSoon ：住院且剩余 ≤ hospitalWithinMin 分钟
 */
export function passStatusFilter(st: BountyStatusInfo | undefined, f: BountyFilter, nowSec: number): boolean {
  if (!hasStatusFilter(f)) return true;
  if (!st) return false;
  switch (f.statusFilter) {
    case 'attackable':
      return st.state === 'okay';
    case 'excludeHospital':
      return !st.hospital;
    case 'hospitalSoon': {
      if (!st.hospital) return false;
      const remain = st.until > 0 ? st.until - nowSec : Number.POSITIVE_INFINITY;
      const limit = (f.hospitalWithinMin ?? 10) * 60;
      return remain <= limit;
    }
    default:
      return true;
  }
}

/**
 * 位置维度（城内 / 飞行中 / 海外）与城市（目的地）维度。
 * 未核验时同样：没有位置/城市条件才放行。
 */
export function passLocationFilter(st: BountyStatusInfo | undefined, f: BountyFilter): boolean {
  if (!hasLocationFilter(f)) return true;
  if (!st) return false;
  if (f.locationFilter !== 'any' && st.location !== f.locationFilter) return false;
  if (f.regions.length > 0) {
    const key = st.region ?? 'unknown';   // 海外但认不出国家 → 'unknown' 这一档
    if (!f.regions.includes(key)) return false;
  }
  return true;
}

/**
 * 逐人状态核验的候选池（去重后的 targetId 列表）。
 *
 * 优先级口径：只把「一次性/批量拿到的数据」筛剩的候选交给逐人 profile 请求——
 * 1. L1 passBaseFilter（列表字段，零请求）
 * 2. L2 有 FF / 战力条件时：用已取到的批量 FF 结果判 passFfFilter；**未取到（undefined）的不进池**，
 *    等批量请求覆盖后下一轮再判（不拿逐人请求去赌「可能符合」）
 * 3. 同一目标挂多条悬赏只核验一次（statusMap 按 targetId 存，重复请求纯浪费）
 *
 * 没有任何 FF 条件时 L2 跳过，FF 数据缺失不影响候选池。
 */
export function selectStatusCandidates(
  bounties: Bounty[],
  f: BountyFilter,
  ctx: FilterContext,
  ffOf: (targetId: number) => FfStat | undefined,
): number[] {
  const needFf = hasFfFilter(f);
  const seen = new Set<number>();
  const ids: number[] = [];
  for (const b of bounties) {
    if (seen.has(b.targetId)) continue;
    if (!passBaseFilter(b, f, ctx)) continue;
    if (needFf) {
      const ff = ffOf(b.targetId);
      if (!ff) continue;                // 批量 FF 还没覆盖到 → 本轮不花逐人请求
      if (!passFfFilter(ff, f)) continue;
    }
    seen.add(b.targetId);
    ids.push(b.targetId);
  }
  return ids;
}

/** 完整判定（含状态 + 位置），按数据成本从低到高短路：L1 列表 → L2 批量 FF → L3 逐人状态/位置 */
export function passFilter(
  b: Bounty, st: BountyStatusInfo | undefined, f: BountyFilter, ctx: FilterContext, ff?: FfStat,
): boolean {
  return passBaseFilter(b, f, ctx)
    && passFfFilter(ff, f)
    && passStatusFilter(st, f, ctx.nowSec)
    && passLocationFilter(st, f);
}

/** 过滤条件是否为空（空 = 全量，提醒用户加金额阈值） */
export function isFilterEmpty(f: BountyFilter): boolean {
  return f.amountMin == null && f.amountMax == null && f.levelMin == null && f.levelMax == null
    && !f.reasonKeyword.trim() && f.anonymity === 'any' && !f.excludeMine
    && f.statusFilter === 'any' && f.locationFilter === 'any' && f.regions.length === 0
    && f.ffMin == null && f.ffMax == null && f.bsMin == null && f.bsMax == null && f.ffFilter === 'any';
}
