// 监视域 · 预算与周期（纯函数）
// 需求 §4.1（v0.7.23 压缩后）：
//   每次快车道请求 = 1 次 HTTP（profile 与 bazaar 合并，见 §2.4 实测）；
//   悬赏只能走 v2 独立端点，且官方缓存 300s，按 slowInterval 单独发。
// 每分钟请求 = 快车道 60/interval × N + 悬赏 60/slowInterval × N（只有勾了悬赏的目标才发）。
// 超预算时先压慢车道（最多占 30%），剩下的全给快车道；还不够就拉长快车道周期。

export interface RatePlan {
  n: number;
  fastPerMin: number;
  slowPerMin: number;
  totalPerMin: number;
  /** 实际快车道周期（秒）；预算够时等于配置值 */
  effectiveInterval: number;
  /** 实际悬赏周期（秒）：目标多到慢车道吃不下时会被放慢 */
  bountyEffective: number;
  overBudget: boolean;
}

/** 慢车道最多占用预算的比例：剩下的留给快车道，避免「盯 50 个人时状态一次都刷不出来」 */
const SLOW_SHARE = 0.3;

export function planRate(n: number, interval: number, bountyInterval: number, cap: number): RatePlan {
  const bo = Math.max(1, bountyInterval);
  if (n <= 0 || interval <= 0 || cap <= 0) {
    return { n, fastPerMin: 0, slowPerMin: 0, totalPerMin: 0, effectiveInterval: interval, bountyEffective: bo, overBudget: false };
  }

  const slowDemand = (60 / bo) * n;
  const slowCap = cap * SLOW_SHARE;
  let bountyEffective = bo;
  if (slowDemand > slowCap) bountyEffective = Math.max(bo, Math.round((60 * n) / slowCap));
  const slowPerMin = (60 / bountyEffective) * n;

  const fastPerMin = (60 / interval) * n;
  const totalPerMin = fastPerMin + slowPerMin;
  if (totalPerMin <= cap + 1e-9) {
    return { n, fastPerMin, slowPerMin, totalPerMin, effectiveInterval: interval, bountyEffective, overBudget: false };
  }

  const room = cap - slowPerMin;
  if (room <= 0.01) {
    return { n, fastPerMin: 0, slowPerMin: cap, totalPerMin: cap, effectiveInterval: Number.POSITIVE_INFINITY, bountyEffective, overBudget: true };
  }
  const effectiveInterval = Math.max(1, Math.round((60 * n) / room));
  return { n, fastPerMin, slowPerMin, totalPerMin: cap, effectiveInterval, bountyEffective, overBudget: true };
}

/** 每拍（tickMs 毫秒）最多发几个请求：预算按分钟折算后向下取整，至少 1 个 */
export function perTickBudget(cap: number, tickMs: number): number {
  return Math.max(1, Math.floor((cap * tickMs) / 60_000));
}
