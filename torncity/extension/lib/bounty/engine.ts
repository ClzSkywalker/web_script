// 悬赏域 · 纯计算（零 I/O）：分页阈值判定 / 倒计时 / 刷新调度 / 状态复核判定
import type { BountyStatusInfo } from './types';
export const PAGE_SIZE = 100;

/**
 * 某目标的状态是否需要重新核验（逐人 profile 的「到期」判定）：
 * - force：强制复核（手动刷新）
 * - 从未核验 → 需要
 * - 距上次核验 ≥ staleMs（statusInterval）→ 需要
 * - 住院/监狱的 until 时刻已到但状态还是到点前取的（界面显示「已到达」）→ 需要（不用等整轮周期）
 */
export function isStatusDue(
  st: BountyStatusInfo | undefined, nowMs: number, nowSec: number, staleMs: number, force = false,
): boolean {
  if (force || !st) return true;
  if (nowMs - st.at >= staleMs) return true;
  return st.until > 0 && st.until <= nowSec && st.at < st.until * 1000;
}

/** 是否存在「出院/出狱时刻已到、但还没复核过」的状态（用于到点自动补一轮核验） */
export function hasArrivedUnrefreshed(statusMap: Record<number, BountyStatusInfo>, nowSec: number): boolean {
  for (const st of Object.values(statusMap)) {
    if (st.until > 0 && st.until <= nowSec && st.at < st.until * 1000) return true;
  }
  return false;
}

/** 服务器快照到期后再等 1 秒去拉（用户口径：服务器下发时间 + 1s） */
export const SNAPSHOT_GRACE_MS = 1000;
/** 快照已过期时的最短重试等待（避免目标时刻已过就立刻连发） */
export const SNAPSHOT_RETRY_MS = 2000;

export interface NextListPlan {
  /** 服务器下发的快照时点（秒）；0/缺失 = 未知 */
  timestampSec: number;
  /** 服务器下发的缓存时长（秒）；0/缺失 = 未知 */
  delaySec: number;
  nowMs: number;
  /** 上一轮拿到的快照时点（秒）；null = 首次。用于识别「服务器还没出新快照」 */
  lastTimestampSec: number | null;
  /** 服务器没给时点 / 快照未推进时的本地兜底周期（ms） */
  fallbackMs: number;
}

/**
 * 下一次拉列表的等待毫秒数（按服务器下发的快照时点 + 缓存时长调度，不再用本地固定周期）。
 * 目标时刻 = `timestamp + delay + 1s`（快照到期那一刻之后 1 秒）。
 * - 目标在未来 → 等到目标时刻
 * - 目标已过且时点有推进（或首次见到）→ 快照已到期，短暂等待后重拉一次拿新快照
 * - 目标已过且时点没变（服务器仍发同一份旧快照）→ 退回本地兜底周期，避免对着旧快照连环请求
 * - 服务器没给 timestamp / delay → 兜底周期
 */
export function planNextListDelay(p: NextListPlan): number {
  const fallback = Math.max(1000, Math.floor(p.fallbackMs));
  const ts = Math.floor(p.timestampSec);
  const delay = Math.floor(p.delaySec);
  if (!(ts > 0) || !(delay > 0)) return fallback;
  const target = ts * 1000 + delay * 1000 + SNAPSHOT_GRACE_MS;
  const left = target - p.nowMs;
  if (left > 0) return left;
  if (p.lastTimestampSec === ts) return fallback;
  return SNAPSHOT_RETRY_MS;
}

/**
 * 官方 /torn/bounties 按 reward 降序（实测）。某页里出现低于阈值的金额，
 * 说明后续页只会更小 → 不必再翻。
 */
export function crossedThreshold(rewards: number[], amountMin: number | null): boolean {
  if (amountMin == null || rewards.length === 0) return false;
  let min = rewards[0];
  for (const r of rewards) if (r < min) min = r;
  return min < amountMin;
}

/** 住院/监狱剩余秒；until 为 0 → null（无到期时刻） */
export function remainSec(until: number, nowSec: number): number | null {
  if (!until) return null;
  return Math.max(0, until - nowSec);
}

/**
 * 本轮可用请求预算（方案 2「窗口余量自适应」的核心）。
 *
 * 背景（2026-12-20 用户反馈）：原先 `maxPages`（10 页）与 `statusCap`（20 人/轮）是两把**固定**闸，
 * 各管各的、互不相干。结果一轮满配 = 10 + 20 = 30 次，而真正的硬上限是**滚动 60 秒窗口 60 次**
 * ——用户主动放弃了一半额度，且放弃的恰是最有价值的部分（更多候选、更快核验）。
 *
 * 现在的口径：**总请求数贴着窗口余量跑，但不超**。
 * - `windowUsed`：近 60 秒已发请求数（跨上下文共享口径，与闸门同一份数据）
 * - `windowCap`：窗口硬上限（自压 60，官方 100）
 * - `reserve`：留给其它模块（帮派战/公司/扫货等）的余量，避免悬赏把窗口吃干、把别人饿死
 *
 * 返回本轮「还能发几次」；已用满则 0。
 */
export function planBudget(windowUsed: number, windowCap: number, reserve = 0): number {
  const free = windowCap - Math.max(0, windowUsed) - Math.max(0, reserve);
  return free > 0 ? Math.floor(free) : 0;
}

/**
 * 在总预算内分配「翻页」与「状态核验」的份额。
 *
 * 分配策略：**先保翻页，再给核验**。
 * - 翻页决定「能看到多少候选」，是后续一切过滤的前提；翻不到就没得筛。
 * - 核验只是给已有候选补状态，晚一轮还能补（轮转机制保证不会饿死）。
 * - 但翻页本身受阈值/总量约束，`pagesWanted` 是「阈值没提前停时最多想翻几页」。
 *
 * @param budget      本轮总预算（planBudget 的结果）
 * @param pagesWanted 想翻的页数上限（= maxPages，仍作为单轮安全护栏）
 * @param statusWanted 想核验的人数上限（= 候选里到期的数量）
 */
export function splitBudget(budget: number, pagesWanted: number, statusWanted: number): { pages: number; status: number } {
  const b = Math.max(0, Math.floor(budget));
  const pages = Math.min(Math.max(0, Math.floor(pagesWanted)), b);
  const status = Math.min(Math.max(0, Math.floor(statusWanted)), b - pages);
  return { pages, status };
}
