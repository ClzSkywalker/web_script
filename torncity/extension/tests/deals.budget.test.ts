// 扫货域 · 额度与周期（纯函数）
// 需求 §5「额度紧张时自动拉长轮询周期至额度内」：池子不设上限，装不进 filler 额度时拉长周期而不是跳过本轮。
// v0.19：可用吞吐 = min(自压额度 × 80%, pacer 吞吐)——pacer 封顶瞬时速率（匿名 240/min、key 600/min），
// 大池子的周期按 pacer 吞吐拉长，稳态占用远低于自压额度。
import { describe, expect, it } from 'vitest';
import { dueItemIds, planFillerRate } from '../lib/deals';

const ANON = 540;   // 官方 600 的 90%
const KEY = 1800;   // 官方 2000 的 90%
const PACED_ANON = 240; // 60000ms / 250ms 匿名节拍
const PACED_KEY = 600;   // 60000ms / 100ms key 节拍（100ms 内最多 1 次）

describe('planFillerRate（池子规模 ↔ 轮询周期，v0.19 pacer 口径）', () => {
  it('空池 / 零额度：周期保持配置值，不拉长', () => {
    expect(planFillerRate(0, 60, ANON)).toMatchObject({ effectiveInterval: 60, stretched: false, perItemPerMin: 0 });
    expect(planFillerRate(100, 60, 0)).toMatchObject({ effectiveInterval: 60, stretched: false });
  });

  it('额度与节拍都装得下：周期 = 配置值', () => {
    const p = planFillerRate(200, 60, ANON);
    expect(p.effectiveInterval).toBe(60);
    expect(p.stretched).toBe(false);
    expect(p.perItemPerMin).toBe(1);
    expect(p.steadyPerMin).toBe(200);
  });

  it('池子装不下：拉长周期，稳态 ≤ min(额度 × 安全比例, pacer 吞吐)', () => {
    const p = planFillerRate(1000, 60, ANON);
    expect(p.stretched).toBe(true);
    expect(p.effectiveInterval).toBe(250);            // ceil(1000×60/240)
    expect(p.steadyPerMin).toBe(PACED_ANON);          // pacer 成为瓶颈，远低于 432
    expect(p.perItemPerMin).toBeCloseTo(60 / p.effectiveInterval);
  });

  it('注册 key 节拍更高（600/min）：600 件不拉长，1000 件拉长到 100s', () => {
    expect(planFillerRate(600, 60, KEY, { hasKey: true }).stretched).toBe(false);
    expect(planFillerRate(1000, 60, KEY, { hasKey: true }).stretched).toBe(true);
    expect(planFillerRate(1000, 60, KEY, { hasKey: true }).effectiveInterval).toBe(100); // ceil(1000×60/600)
    expect(planFillerRate(5000, 60, KEY, { hasKey: true }).stretched).toBe(true);
    expect(planFillerRate(5000, 60, KEY, { hasKey: true }).effectiveInterval).toBe(500); // ceil(5000×60/600)
  });

  it('节拍封顶：匿名稳态 ≤ 240/min，key 稳态 ≤ 600/min（不论额度多高）', () => {
    expect(planFillerRate(100_000, 60, ANON).steadyPerMin).toBeLessThanOrEqual(PACED_ANON);
    expect(planFillerRate(100_000, 60, KEY, { hasKey: true }).steadyPerMin).toBeLessThanOrEqual(PACED_KEY);
  });

  it('拉长后的周期不会短于用户配置（配置更保守时以配置为准）', () => {
    const p = planFillerRate(10, 600, ANON);
    expect(p.effectiveInterval).toBe(600);
    expect(p.stretched).toBe(false);
  });

  it('匿名满池 540 件：稳态 = pacer 240/min（远低于 80% 安全线）', () => {
    const p = planFillerRate(540, 60, ANON);
    expect(p.steadyPerMin).toBeLessThanOrEqual(ANON * 0.8 + 1e-9);
    expect(p.effectiveInterval).toBe(135);            // ceil(540×60/240)
  });

  it('150 件带 key 的 15s 档：额度与节拍都不拉长，每件每分钟 4 轮', () => {
    const p = planFillerRate(150, 15, KEY, { hasKey: true });
    expect(p.effectiveInterval).toBe(15);
    expect(p.stretched).toBe(false);
    expect(p.perItemPerMin).toBe(4);
    expect(p.steadyPerMin).toBe(600);
  });

  it('250 件带 key 的 15s 档：节拍（600/min）不够，拉长到 25s', () => {
    const p = planFillerRate(250, 15, KEY, { hasKey: true });
    expect(p.effectiveInterval).toBe(25);             // ceil(250×60/600)
    expect(p.stretched).toBe(true);
    expect(p.steadyPerMin).toBe(PACED_KEY);
  });

  it('250 件匿名的 15s 档：pacer 240/min 不够，拉长到 63s', () => {
    const p = planFillerRate(250, 15, ANON);
    expect(p.effectiveInterval).toBe(63);             // ceil(250×60/240)
    expect(p.stretched).toBe(true);
    expect(p.steadyPerMin).toBeCloseTo(250 * 60 / 63, 5);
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
