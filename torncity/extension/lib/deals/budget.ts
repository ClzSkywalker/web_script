// 扫货域 · 额度与周期（纯函数）
// 需求 §5「额度紧张时自动拉长轮询周期至额度内」：池子装不进 filler 额度时拉长周期，而不是跳过本轮。
// 稳态下 60s 滚动窗口内的 filler 请求数 = 池内物品数 × 60 / 周期；不超过「可用吞吐」：
// v0.19 起可用吞吐 = min(自压额度 × QUOTA_SAFE_RATIO, 节拍器吞吐)——pacer 封顶了瞬时速率
// （匿名 240/min、带 key 600/min），纯按额度算出的周期会把批次排得比 pacer 实际发得完的还快，
// 名义周期够、实际批次被 pacer 拖长、到期物品堆积。
import { fillerGapFor } from './types';

/** 稳态占用超过额度的这个比例就拉长周期（留出抖动与 429 的余量） */
export const QUOTA_SAFE_RATIO = 0.8;

export interface FillerRatePlan {
  poolSize: number;
  fillerCap: number;
  /** 实际轮询周期（秒）；额度够时等于配置值 */
  effectiveInterval: number;
  /** 每件物品每分钟被扫几次（filler） */
  perItemPerMin: number;
  /** 稳态 60s 窗口内的 filler 请求数 */
  steadyPerMin: number;
  /** 周期是否因额度被拉长 */
  stretched: boolean;
}

export interface PlanFillerRateOpts {
  /** 是否带注册 key（节拍与额度都分档）；缺省按匿名档 */
  hasKey?: boolean;
}

export function planFillerRate(poolSize: number, baseIntervalSec: number, fillerCap: number, opts: PlanFillerRateOpts = {}): FillerRatePlan {
  const base = Math.max(1, baseIntervalSec);
  if (poolSize <= 0 || fillerCap <= 0) {
    return { poolSize, fillerCap, effectiveInterval: base, perItemPerMin: 0, steadyPerMin: 0, stretched: false };
  }
  const pacedPerMin = 60_000 / fillerGapFor(opts.hasKey ?? false);
  const usablePerMin = Math.min(fillerCap * QUOTA_SAFE_RATIO, pacedPerMin);
  const effectiveInterval = Math.max(base, Math.ceil((poolSize * 60) / usablePerMin));
  return {
    poolSize,
    fillerCap,
    effectiveInterval,
    perItemPerMin: 60 / effectiveInterval,
    steadyPerMin: (poolSize * 60) / effectiveInterval,
    stretched: effectiveInterval > base,
  };
}

/**
 * 挑出到期的物品（最久没扫的排前面）。lastScannedAt 缺失/0 视为从未扫过。
 * 纯函数：调度状态全部在 deals_meta，页面/后台切换不靠内存。
 */
export function dueItemIds(
  itemIds: number[],
  lastScannedAt: Record<number, number>,
  now: number,
  intervalMs: number,
): number[] {
  const interval = Math.max(1, intervalMs);
  return itemIds
    .filter((id) => now - (lastScannedAt[id] ?? 0) >= interval)
    .sort((a, b) => (lastScannedAt[a] ?? 0) - (lastScannedAt[b] ?? 0));
}
