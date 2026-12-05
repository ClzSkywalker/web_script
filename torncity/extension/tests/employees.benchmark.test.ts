// 同行岗位基准（需求 §12）：队列筛选 / 逐岗统计 / 共识编制 / 差异
// 锚点全部来自 2026-12-03 真实 key 实测（矿业 18 档与 20 档各 Top 10 家），断言与文档 §12.2/§12.7.7 同源
import { describe, it, expect } from 'vitest';
import * as B from '../lib/employees';
import { must } from './must';

/** 实测的逐岗人数序列（10 家 × 8 岗）→ 10 个样本 */
function buildSamples(vals: Record<string, number[]>, capacity = 18): B.BenchSample[] {
  const first = must(Object.values(vals)[0]);
  return first.map((_, i) => ({
    id: 1000 + i,
    name: `Peer ${i + 1}`,
    rating: 10,
    incomeWeekly: 600_000_000 - i * 1_000_000,
    hired: capacity,
    capacity,
    positions: Object.fromEntries(Object.entries(vals).map(([n, arr]) => [n, arr[i] ?? 0])),
  }));
}

const stat = (stats: B.BenchStat[], name: string): B.BenchStat => must(stats.find((s) => s.name === name));

/** 矿业 18 档 Top 10 实测（§12.2-c） */
const VALS_18: Record<string, number[]> = {
  'Mill Operator': [7, 8, 8, 8, 8, 8, 8, 8, 8, 9],
  'Sales Executive': [3, 3, 3, 3, 3, 3, 3, 3, 3, 4],
  'Secretary': [2, 2, 2, 2, 2, 2, 2, 2, 2, 2],
  'Site Manager': [1, 1, 1, 1, 1, 1, 1, 1, 1, 1],
  'Safety Inspector': [1, 1, 1, 1, 1, 1, 1, 1, 1, 1],
  'Production Foreman': [1, 1, 1, 1, 1, 1, 1, 1, 1, 1],
  'Mine Engineer': [0, 1, 1, 1, 1, 1, 1, 1, 1, 1],
  'Electrician': [0, 1, 1, 1, 1, 1, 1, 1, 1, 1],
};

/** 矿业 20 档 Top 10 实测（§12.7.7 示例 B） */
const VALS_20: Record<string, number[]> = {
  'Mill Operator': [7, 8, 8, 9, 9, 9, 9, 9, 10, 10],
  'Sales Executive': [3, 4, 4, 4, 4, 4, 4, 4, 5, 6],
  'Secretary': [2, 2, 2, 2, 2, 2, 2, 2, 2, 2],
  'Site Manager': [1, 1, 1, 1, 1, 1, 1, 1, 1, 1],
  'Safety Inspector': [1, 1, 1, 1, 1, 1, 1, 1, 1, 1],
  'Production Foreman': [1, 1, 1, 1, 1, 1, 1, 1, 1, 1],
  'Mine Engineer': [1, 1, 1, 1, 1, 1, 1, 1, 1, 1],
  'Electrician': [0, 1, 1, 1, 1, 1, 1, 1, 1, 1],
};

const NAMES = Object.keys(VALS_18);

describe('队列筛选', () => {
  const list: B.CohortCandidate[] = [
    ...Array.from({ length: 12 }, (_, i) => ({
      id: i + 1, name: `C${i + 1}`, rating: 5, incomeWeekly: (i + 1) * 1000, hired: 18, capacity: 18,
    })),
    { id: 90, name: 'Zero', rating: 10, incomeWeekly: 0, hired: 18, capacity: 18 },
    { id: 91, name: 'Big', rating: 10, incomeWeekly: 999_999, hired: 20, capacity: 20 },
  ];

  it('同容量 + 正收入，按周收入降序取前 10（固定，不按比例）', () => {
    const cohort = B.selectCohort(list, 18);
    expect(cohort).toHaveLength(10);
    expect(cohort[0]?.id).toBe(12);
    expect(cohort.at(-1)?.id).toBe(3);
    expect(cohort.some((c) => c.name === 'Zero')).toBe(false);   // 0 收入（空壳）排除
    expect(cohort.some((c) => c.capacity === 20)).toBe(false);   // 容量不同不混
  });

  it('队列不足 10 家时按实际取，容量为 0 直接空', () => {
    expect(B.selectCohort(list, 20)).toHaveLength(1);
    expect(B.selectCohort(list, 0)).toHaveLength(0);
    expect(B.countZeroIncome(list, 18)).toBe(1);
  });
});

describe('逐岗统计（矿业 18 档实测锚点）', () => {
  const stats = B.aggregateStaff(buildSamples(VALS_18, 18), NAMES);

  it('中位 / 众数 / 共识度与实测一致', () => {
    const mill = stat(stats, 'Mill Operator');
    expect(mill.median).toBe(8);
    expect(mill.mode).toBe(8);
    expect(mill.agree).toBe(8);          // 8/10 家是 8 人（另有 7、9 各一家）
    expect(mill.vals).toHaveLength(10);

    const sales = stat(stats, 'Sales Executive');
    expect(sales.median).toBe(3);
    expect(sales.agree).toBe(9);

    expect(stat(stats, 'Secretary').agree).toBe(10);
    expect(stat(stats, 'Mine Engineer').median).toBe(1);
    expect(stat(stats, 'Mine Engineer').agree).toBe(9);   // 一家没配
  });

  it('先筛池再取 Top N：未满编的高收入公司不会挤掉合格样本', () => {
    const short: B.CohortCandidate[] = Array.from({ length: 5 }, (_, i) => ({
      id: 100 + i, name: `Short${i}`, rating: 10, incomeWeekly: 9000 - i, hired: 17, capacity: 18,
    }));
    const full: B.CohortCandidate[] = Array.from({ length: 12 }, (_, i) => ({
      id: 200 + i, name: `Full${i}`, rating: 10, incomeWeekly: 5000 - i, hired: 18, capacity: 18,
    }));
    const list = [...short, ...full];
    expect(B.qualifiedPool(list, 18)).toHaveLength(12);            // 池 = 12 家合格
    const cohort = B.selectCohort(list, 18);
    expect(cohort).toHaveLength(10);                               // 池够 10 家就一定是 10 家
    expect(cohort.every((c) => c.hired >= c.capacity)).toBe(true); // 且全是满编
    expect(cohort[0]?.name).toBe('Full0');                         // 池内按收入降序，未满编的不占位
    expect(cohort.at(-1)?.name).toBe('Full9');
  });

  it('未满编的公司不进队列（只看到残缺编制，不折算）', () => {
    const list: B.CohortCandidate[] = [
      { id: 1, name: 'Full', rating: 10, incomeWeekly: 900, hired: 18, capacity: 18 },
      { id: 2, name: 'Short', rating: 10, incomeWeekly: 800, hired: 17, capacity: 18 },
      { id: 3, name: 'Empty', rating: 10, incomeWeekly: 700, hired: 0, capacity: 18 },
    ];
    expect(B.selectCohort(list, 18).map((c) => c.name)).toEqual(['Full']);
    expect(B.countUnfilled(list, 18)).toBe(2);
  });
});

describe('共识编制', () => {
  it('矿业 18 档 → 8/3/2/1/1/1/1/1 = 18（与 §2.4 实测模板一致）', () => {
    const stats = B.aggregateStaff(buildSamples(VALS_18, 18), NAMES);
    const targets = B.buildTargets(stats, 18);
    expect(targets['Mill Operator']).toBe(8);
    expect(targets['Sales Executive']).toBe(3);
    expect(targets['Secretary']).toBe(2);
    expect(targets['Site Manager']).toBe(1);
    expect(targets['Safety Inspector']).toBe(1);
    expect(targets['Production Foreman']).toBe(1);
    expect(targets['Mine Engineer']).toBe(1);
    expect(targets['Electrician']).toBe(1);
    expect(Object.values(targets).reduce((a, b) => a + b, 0)).toBe(18);
  });

  it('矿业 20 档 → 9/4/2/1/1/1/1/1 = 20，且 Mill 掉到 5/10 共识', () => {
    const stats = B.aggregateStaff(buildSamples(VALS_20, 20), NAMES);
    const targets = B.buildTargets(stats, 20);
    expect(targets['Mill Operator']).toBe(9);
    expect(targets['Sales Executive']).toBe(4);
    expect(Object.values(targets).reduce((a, b) => a + b, 0)).toBe(20);
    expect(stat(stats, 'Mill Operator').agree).toBe(5);
    expect(B.benchConfidence(stats).level).toBe('mid');
  });

  it('中位 0 的岗位不硬塞；余量按小数部分给最接近的岗', () => {
    const zero: B.BenchStat[] = [
      { name: 'A', median: 0, mean: 0, mode: 0, agree: 10, n: 10, vals: [] },
      { name: 'B', median: 3, mean: 3, mode: 3, agree: 10, n: 10, vals: [] },
    ];
    const t0 = B.buildTargets(zero, 4);
    expect(t0.A).toBe(0);
    expect(t0.B).toBe(4);

    const half: B.BenchStat[] = [
      { name: 'A', median: 0.4, mean: 0.4, mode: 0, agree: 6, n: 10, vals: [] },
      { name: 'B', median: 3, mean: 3, mode: 3, agree: 10, n: 10, vals: [] },
    ];
    const t1 = B.buildTargets(half, 4);       // A 的小数部分最大 → 余量那 1 个给 A
    expect(t1.A).toBe(1);
    expect(t1.B).toBe(3);
  });

  it('18 档 → 20 档只差 Mill +1、Sales +1（§12.7.7 示例 B）', () => {
    const s18 = B.aggregateStaff(buildSamples(VALS_18, 18), NAMES);
    const s20 = B.aggregateStaff(buildSamples(VALS_20, 20), NAMES);
    const cur = B.buildTargets(s18, 18);
    const next = B.buildTargets(s20, 20);
    const diff = B.diffTargets(next, cur, NAMES);
    const changed = diff.filter((d) => d.delta !== 0);
    expect(changed.map((d) => [d.name, d.delta])).toEqual([
      ['Mill Operator', 1],
      ['Sales Executive', 1],
    ]);
  });

  it('相同编制 → 0 处差异（示例 A：我司 18/18 已是共识）', () => {
    const stats = B.aggregateStaff(buildSamples(VALS_18, 18), NAMES);
    const targets = B.buildTargets(stats, 18);
    const diff = B.diffTargets(targets, targets, NAMES);
    expect(diff.every((d) => d.delta === 0)).toBe(true);
  });
});

describe('可信度与覆盖率', () => {
  it('全部岗位 ≥8/10 → 高；样本 <5 → 低', () => {
    const stats18 = B.aggregateStaff(buildSamples(VALS_18, 18), NAMES);
    expect(B.benchConfidence(stats18).level).toBe('high');
    const few = B.aggregateStaff(buildSamples({
      'Mill Operator': [8, 8, 8],
      'Sales Executive': [3, 3, 3],
    }, 18), ['Mill Operator', 'Sales Executive']);
    expect(B.benchConfidence(few).level).toBe('low');
    expect(B.benchConfidence(few).reason).toContain('样本仅 3 家');
  });

  it('覆盖率 = 样本 ÷ 同容量队列', () => {
    expect(B.coverageOf(10, 240)).toBeCloseTo(10 / 240, 6);
    expect(B.coverageOf(10, 0)).toBe(null);
  });
});

describe('队列按星级（需求 §13.3，2026-12-05 用户裁定）', () => {
  const co = (id: number, rating: number, weekly: number, hired = 18): B.CohortCandidate =>
    ({ id, name: `R${id}`, rating, incomeWeekly: weekly, hired, capacity: 18 });
  /** 7★ 2 家、8★ 3 家、9★ 4 家、10★ 6 家，另有 1 家未满编（不进任何池） */
  const list: B.CohortCandidate[] = [
    co(1, 8, 500), co(2, 8, 400), co(3, 8, 300),
    co(4, 9, 900), co(5, 9, 800), co(6, 9, 700), co(7, 9, 600),
    co(8, 7, 250), co(9, 7, 200),
    co(10, 10, 9999), co(11, 10, 9998), co(12, 10, 9997), co(13, 10, 9996), co(14, 10, 9995), co(15, 10, 9994),
    co(16, 8, 99_999, 17),
  ];

  it('每档池子按星级分桶、升序，未满编不计', () => {
    expect(B.starPoolCounts(list, 18)).toEqual([
      { rating: 7, pool: 2 }, { rating: 8, pool: 3 }, { rating: 9, pool: 4 }, { rating: 10, pool: 6 },
    ]);
  });

  it('同星池够 5 家：只用同星，按周收入取 Top N，不放宽', () => {
    const scope = B.resolveCohortScope(list, 18, { rating: 10 });
    expect(scope).toEqual({ rating: 10, widen: 0, excludeId: null, widened: false, sameStar: 6, pool: 6 });
    expect(B.selectCohort(list, 18, 5, scope).map((c) => c.id)).toEqual([10, 11, 12, 13, 14]);
    expect(B.cohortScopeLabel(scope)).toBe('同星 10★');
  });

  it('同星池不足 5 家：放宽到相邻 1 星并标注；同星优先，再用相邻星按周收入补', () => {
    const scope = B.resolveCohortScope(list, 18, { rating: 8 });
    expect(scope).toEqual({ rating: 8, widen: 1, excludeId: null, widened: true, sameStar: 3, pool: 9 });
    // 8★ 三家先（500 / 400 / 300），再 9★、7★ 一起按周收入：900 / 800
    expect(B.selectCohort(list, 18, 5, scope).map((c) => c.id)).toEqual([1, 2, 3, 4, 5]);
    expect(B.cohortScopeLabel(scope)).toBe('放宽到相邻 1 星（7–9★）');
    expect(B.selectCohort(list, 18, 10, scope)).toHaveLength(9);          // 放宽后池就 9 家，全取
  });

  it('边缘星级：10★ 只放宽到 9–10★，1★ 只放宽到 1–2★', () => {
    const top = [co(1, 10, 90), co(2, 10, 80), co(3, 9, 70), co(4, 9, 60), co(5, 9, 50)];
    const s10 = B.resolveCohortScope(top, 18, { rating: 10 });
    expect(s10).toMatchObject({ widened: true, sameStar: 2, pool: 5 });
    expect(B.cohortScopeLabel(s10)).toBe('放宽到相邻 1 星（9–10★）');
    const low = [co(1, 1, 90), co(2, 1, 80), co(3, 2, 70), co(4, 2, 60), co(5, 2, 50)];
    expect(B.cohortScopeLabel(B.resolveCohortScope(low, 18, { rating: 1 }))).toBe('放宽到相邻 1 星（1–2★）');
  });

  it('相邻星一家都没有：放宽等于没放宽，不标 widened', () => {
    const only = [co(1, 8, 90), co(2, 8, 80)];
    expect(B.resolveCohortScope(only, 18, { rating: 8 }))
      .toEqual({ rating: 8, widen: 0, excludeId: null, widened: false, sameStar: 2, pool: 2 });
  });

  it('我司不进自己的基准：池与样本都不含我司', () => {
    const scope = B.resolveCohortScope(list, 18, { rating: 9, excludeId: 4 });   // 排除收入最高的那家 9★
    expect(scope).toEqual({ rating: 9, widen: 1, excludeId: 4, widened: true, sameStar: 3, pool: 12 });
    expect(B.selectCohort(list, 18, 10, scope).map((c) => c.id)).not.toContain(4);
    expect(B.starPoolCounts(list, 18, 4).find((s) => s.rating === 9)?.pool).toBe(3);
  });

  it('不给星级 = 不限星级（§12.3 原口径），与旧结果逐家一致', () => {
    const scope = B.resolveCohortScope(list, 18, {});
    expect(scope).toEqual({ rating: null, widen: 0, excludeId: null, widened: false, sameStar: 15, pool: 15 });
    expect(B.selectCohort(list, 18, 10, scope).map((c) => c.id)).toEqual(B.selectCohort(list, 18, 10).map((c) => c.id));
    expect(B.cohortScopeLabel(scope)).toBe('不限星级');
  });
});
