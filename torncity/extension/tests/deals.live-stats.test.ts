import { describe, expect, it } from 'vitest';
import { lampOf, withLiveUsage, type DealsStats } from '../lib/deals';

const NOW = 1_800_000_000_000;

function stats(): DealsStats {
  return {
    pool: 250, hits: 0,
    fillerUsed: 0, fillerCap: 1800, fullUsed: 0, fullCap: 108, hasKey: true,
    targetInterval: 15, effectiveInterval: 15, perItemPerMin: 4,
    lamp: 'degraded', lastRoundAt: NOW - 5_000, round: 3, lastError: null,
    quotaStretched: false, suspendedMs: 23_000, suppressedCount: 0,
  };
}

function usage(patch: Partial<{ filler: number; full: number; suspendedUntil: number }> = {}) {
  return {
    filler: 676, full: 0, fillerCap: 1800, fullCap: 108, hasKey: true,
    suspendedUntil: NOW + 23_000,
    ...patch,
  };
}

describe('状态行实时字段', () => {
  it('429 倒计时按注入时间递减，窗口计数同步更新', () => {
    const a = withLiveUsage(stats(), usage({ filler: 676 }), 0, NOW);
    const b = withLiveUsage(stats(), usage({ filler: 700, full: 2 }), 0, NOW + 3_000);

    expect(a.suspendedMs).toBe(23_000);
    expect(b.suspendedMs).toBe(20_000);
    expect(b.fillerUsed).toBe(700);
    expect(b.fullUsed).toBe(2);
    expect(b.pool).toBe(250);
    expect(b.round).toBe(3);
  });

  it('挂起到期且额度回落 → 倒计时归零、灯转绿', () => {
    const r = withLiveUsage(stats(), usage({ suspendedUntil: NOW - 1 }), 0, NOW);
    expect(r.suspendedMs).toBe(0);
    expect(r.lamp).toBe('ok');
    expect(r.quotaStretched).toBe(false);
  });

  it('挂起中即使额度没满也是降级灯', () => {
    expect(lampOf(0, true, false)).toBe('degraded');
    expect(withLiveUsage(stats(), usage(), 0, NOW).lamp).toBe('degraded');
  });

  it('连续失败 ≥3 保持红灯，不被实时刷新冲掉', () => {
    expect(lampOf(3, false, false)).toBe('down');
    expect(withLiveUsage(stats(), usage({ suspendedUntil: 0 }), 3, NOW).lamp).toBe('down');
  });

  it('filler 用到安全线（80%）即标记额度紧张并降级', () => {
    const r = withLiveUsage(stats(), usage({ filler: 1440, suspendedUntil: 0 }), 0, NOW);
    expect(r.quotaStretched).toBe(true);
    expect(r.lamp).toBe('degraded');
  });
});
