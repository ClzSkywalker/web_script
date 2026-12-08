// 扫货域 · 额度与周期（纯函数）
// 需求 §5「额度紧张时自动拉长轮询周期至额度内」：池子不设上限，装不进 filler 额度时拉长周期而不是跳过本轮。
import { describe, expect, it } from 'vitest';
import { QUOTA_SAFE_RATIO, dueItemIds, planFillerRate } from '../lib/deals';

const ANON = 540;   // 官方 600 的 90%
const KEY = 1800;   // 官方 2000 的 90%

describe('planFillerRate（池子规模 ↔ 轮询周期）', () => {
  it('空池 / 零额度：周期保持配置值，不拉长', () => {
    expect(planFillerRate(0, 60, ANON)).toMatchObject({ effectiveInterval: 60, stretched: false, perItemPerMin: 0 });
    expect(planFillerRate(100, 60, 0)).toMatchObject({ effectiveInterval: 60, stretched: false });
  });

  it('额度装得下：周期 = 配置值', () => {
    const p = planFillerRate(200, 60, ANON);
    expect(p.effectiveInterval).toBe(60);
    expect(p.stretched).toBe(false);
    expect(p.perItemPerMin).toBe(1);
    expect(p.steadyPerMin).toBe(200);
  });

  it('池子装不下：拉长周期到稳态占用 ≤ 额度 × 安全比例', () => {
    const p = planFillerRate(1000, 60, ANON);
    expect(p.stretched).toBe(true);
    expect(p.effectiveInterval).toBeGreaterThan(60);
    expect(p.steadyPerMin).toBeLessThanOrEqual(ANON * QUOTA_SAFE_RATIO + 1e-9);
    expect(p.perItemPerMin).toBeCloseTo(60 / p.effectiveInterval);
  });

  it('注册 key 额度更高：同样池子不必拉长', () => {
    expect(planFillerRate(1000, 60, KEY).stretched).toBe(false);
    expect(planFillerRate(5000, 60, KEY).stretched).toBe(true);
  });

  it('拉长后的周期不会短于用户配置（配置更保守时以配置为准）', () => {
    const p = planFillerRate(10, 600, ANON);
    expect(p.effectiveInterval).toBe(600);
    expect(p.stretched).toBe(false);
  });

  it('匿名满池 540 件：稳态不超安全线（否则每轮都踩 80% 兜底）', () => {
    const p = planFillerRate(540, 60, ANON);
    expect(p.steadyPerMin).toBeLessThanOrEqual(ANON * QUOTA_SAFE_RATIO + 1e-9);
  });

  it('250 件带 key 的 15s 档：额度不拉长，每件每分钟 4 轮', () => {
    const p = planFillerRate(250, 15, KEY);
    expect(p.effectiveInterval).toBe(15);
    expect(p.stretched).toBe(false);
    expect(p.perItemPerMin).toBe(4);
    expect(p.steadyPerMin).toBe(1000);
  });

  it('250 件匿名的 15s 档：额度不够，拉长到 35s', () => {
    const p = planFillerRate(250, 15, ANON);
    expect(p.effectiveInterval).toBe(35);
    expect(p.stretched).toBe(true);
    expect(p.steadyPerMin).toBeLessThanOrEqual(ANON * QUOTA_SAFE_RATIO + 1e-9);
  });
});

describe('dueItemIds（到期分片）', () => {
  const now = 1_000_000;

  it('从未扫过的物品全部到期，且按最久没扫排前', () => {
    expect(dueItemIds([1, 2, 3], {}, now, 15_000)).toEqual([1, 2, 3]);
    expect(dueItemIds([1, 2, 3], { 1: now - 5_000, 2: now - 30_000 }, now, 15_000)).toEqual([3, 2]);
  });

  it('没到间隔的不选；边界值算到期', () => {
    expect(dueItemIds([1, 2], { 1: now - 14_999, 2: now - 15_000 }, now, 15_000)).toEqual([2]);
  });

  it('空池返回空', () => {
    expect(dueItemIds([], {}, now, 15_000)).toEqual([]);
  });
});
