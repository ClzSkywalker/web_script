// 行业详情 · 容量档选择（需求 §12.10）：档位选项计数 / 默认档 / 我司编制读取与写入
// 纯函数部分不碰 I/O；读写链路用 fake-indexeddb 跑真实 DB（与 tests/employees.survey.test.ts 同套路）
import 'fake-indexeddb/auto';
import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import { DB, getSetting } from '../lib/core/db';
import { applyStaffingTargets, benchCapacityOptionsOf, myStaffingTargets, pickBenchCapacity } from '../lib/app/staffing';
import type { CohortCandidate } from '../lib/employees';

const co = (id: number, capacity: number, hired: number, incomeWeekly: number): CohortCandidate => ({
  id, name: `C${id}`, rating: 10, incomeWeekly, hired, capacity,
});

/** 矿业式名录：18 人档 5 家（4 家满编正收入 + 1 家未满编），20 人档 3 家全合格 */
const roster: CohortCandidate[] = [
  co(1, 18, 18, 900), co(2, 18, 18, 800), co(3, 18, 18, 700), co(4, 18, 18, 600),
  co(5, 18, 17, 999),
  co(6, 20, 20, 500), co(7, 20, 20, 400), co(8, 20, 20, 300),
];

beforeAll(async () => {
  await DB.init();
});

afterEach(async () => {
  const keys = ['staffing.38.18', 'staffing.38.20', 'staffing.38.1'];
  await DB.removeMany('settings', keys);
});

describe('benchCapacityOptionsOf', () => {
  it('逐档给出同容量 / 合格池 / 未满编 / 0 收入，升序，我司档打标', () => {
    const opts = benchCapacityOptionsOf({ companies: roster, ladder: [18, 20], myCapacity: 18 });
    expect(opts.map((o) => o.capacity)).toEqual([18, 20]);
    expect(opts[0]).toMatchObject({ capacity: 18, total: 5, pool: 4, unfilled: 1, zeroIncome: 0, mine: true });
    expect(opts[1]).toMatchObject({ capacity: 20, total: 3, pool: 3, unfilled: 0, zeroIncome: 0, mine: false });
  });

  it('阶梯里有、名录里没有的档也列出来（池 0），名录里多出来的档也补上', () => {
    const opts = benchCapacityOptionsOf({ companies: roster, ladder: [18, 19, 20, 21], myCapacity: null });
    expect(opts.map((o) => o.capacity)).toEqual([18, 19, 20, 21]);
    expect(opts.find((o) => o.capacity === 19)).toMatchObject({ total: 0, pool: 0, mine: false });
    const extra = benchCapacityOptionsOf({ companies: [...roster, co(9, 24, 24, 100)], ladder: [18, 20], myCapacity: null });
    expect(extra.map((o) => o.capacity)).toEqual([18, 20, 24]);
    expect(extra[2]).toMatchObject({ total: 1, pool: 1 });
  });

  it('0 收入的公司进 total 但不进池', () => {
    const opts = benchCapacityOptionsOf({ companies: [co(1, 18, 18, 0), co(2, 18, 18, 100)], ladder: [18], myCapacity: null });
    expect(opts[0]).toMatchObject({ total: 2, pool: 1, zeroIncome: 1 });
  });

  it('空名录 → 空选项', () => {
    expect(benchCapacityOptionsOf({ companies: [], ladder: [], myCapacity: 18 })).toEqual([]);
  });

  it('排除我司（需求 §13.3）：池少一家，同容量总数不变', () => {
    const opts = benchCapacityOptionsOf({ companies: roster, ladder: [18, 20], myCapacity: 18, excludeId: 1 });
    expect(opts[0]).toMatchObject({ capacity: 18, total: 5, pool: 3 });
    expect(opts[1]).toMatchObject({ capacity: 20, pool: 3 });
  });
});

describe('pickBenchCapacity', () => {
  const opts = benchCapacityOptionsOf({ companies: roster, ladder: [18, 20], myCapacity: 18 });

  it('我司档有合格样本时默认我司档（员工页口径的延伸）', () => {
    expect(pickBenchCapacity(opts)).toBe(18);
  });

  it('我司档池为 0 → 落到池最大的档', () => {
    const big = benchCapacityOptionsOf({ companies: [...roster, co(10, 20, 20, 200), co(11, 20, 20, 150)], ladder: [18, 20], myCapacity: 18 });
    const dead18 = big.map((o) => (o.capacity === 18 ? { ...o, mine: true, pool: 0 } : o));
    expect(pickBenchCapacity(dead18)).toBe(20);
  });

  it('池并列 → 同容量家数多的优先；再并列 → 小档优先（免得一上来就是极端容量）', () => {
    expect(pickBenchCapacity([
      { capacity: 18, total: 3, pool: 2, unfilled: 0, zeroIncome: 0, mine: false },
      { capacity: 20, total: 9, pool: 2, unfilled: 0, zeroIncome: 0, mine: false },
    ])).toBe(20);
    expect(pickBenchCapacity([
      { capacity: 22, total: 3, pool: 2, unfilled: 0, zeroIncome: 0, mine: false },
      { capacity: 18, total: 3, pool: 2, unfilled: 0, zeroIncome: 0, mine: false },
    ])).toBe(18);
  });

  it('没有选项 → 0（页面据此不渲染按钮）', () => {
    expect(pickBenchCapacity([])).toBe(0);
  });
});

describe('myStaffingTargets / applyStaffingTargets', () => {
  it('未自定义 → 读容量档预设（矿业 18 档 Σ = 18）', async () => {
    const t = await myStaffingTargets(38, 18);
    expect(t).toBeTruthy();
    expect(Object.values(t ?? {}).reduce((s, v) => s + v, 0)).toBe(18);
  });

  it('写入后读回同一份；超出容量不写', async () => {
    const targets = { 'Site Manager': 1, 'Mill Operator': 17 };
    expect(await applyStaffingTargets(38, 18, targets)).toBe(true);
    expect(await myStaffingTargets(38, 18)).toEqual(targets);
    expect(await getSetting('staffing.38.18', null)).toEqual(targets);
    expect(await applyStaffingTargets(38, 18, { 'Mill Operator': 19 })).toBe(false);
    expect(await applyStaffingTargets(38, 18, {})).toBe(false);
    expect(await applyStaffingTargets(38, 0, targets)).toBe(false);
  });

  it('未知类型 → null', async () => {
    expect(await myStaffingTargets(999999, 18)).toBeNull();
  });
});
