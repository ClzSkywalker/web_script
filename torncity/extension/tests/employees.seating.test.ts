// 同行排班基准（需求 §13.5–13.6）：属性总量 / 司内强弱档 / 逐岗强人率 / 必然不足 / 优先岗排序
// 岗位要求取矿业适配器（Sales Executive = INT 83k + END 41.5k = 124.5k 等），断言全部按适配器数值手算
import { describe, it, expect } from 'vitest';
import * as P from '../lib/employees';
import { mergePositions, mining } from '../lib/employees';
import { must } from './must';

const posMap = mergePositions(mining, {});
const NAMES = Object.keys(posMap);

/** 一个座位：某岗位 + 属性总量 + 已排好的司内强弱档 */
const seat = (position: string, total: number | null, strength: P.Strength | null = null): P.SeatStrength =>
  ({ position, total, strength });
const co = (id: number, seats: P.SeatStrength[]): P.SeatingSample =>
  ({ id, rating: 10, incomeWeekly: 1000 * id, customersDaily: 100 * id, seats });
const stat = (stats: P.SeatStat[], name: string): P.SeatStat => must(stats.find((s) => s.name === name));

describe('属性总量', () => {
  it('workTotalOf = MAN + INT + END；三项缺任一项 → null（算没数据，不当 0）', () => {
    expect(P.workTotalOf({ MAN: 75_000, INT: 1_500, END: 37_500 })).toBe(114_000);
    expect(P.workTotalOf({ MAN: 0, INT: 0, END: 0 })).toBe(0);
    expect(P.workTotalOf({ MAN: 75_000, INT: 1_500 })).toBeNull();
    expect(P.workTotalOf({})).toBeNull();
    expect(P.workTotalOf(null)).toBeNull();
    expect(P.workTotalOf(undefined)).toBeNull();
  });

  it('reqSumOf = 主 + 副两项要求之和；岗位不在岗位表 → null', () => {
    expect(P.reqSumOf(posMap['Sales Executive'])).toBe(124_500);
    expect(P.reqSumOf(posMap['Site Manager'])).toBe(145_750);
    expect(P.reqSumOf(posMap['Mill Operator'])).toBe(112_500);
    expect(P.reqSumOf(undefined)).toBeNull();
    expect(P.reqSumOf(null)).toBeNull();
  });
});

describe('司内强弱档（前 1/3 强 / 后 1/3 弱）', () => {
  it('6 个人 → 2 强 2 中 2 弱，按总量降序排，结果与入参同序', () => {
    // 降序：300(idx2) 250(idx4) | 200(idx5) 180(idx3) | 100(idx0) 60(idx1)
    expect(P.strengthTiers([100, 60, 300, 180, 250, 200])).toEqual(['low', 'low', 'high', 'mid', 'high', 'mid']);
  });

  it('人数不能被 3 整除：⌈n/3⌉ 个强、⌈n/3⌉ 个弱，剩下的是中', () => {
    expect(P.strengthTiers([50, 40, 30, 20, 10])).toEqual(['high', 'high', 'mid', 'low', 'low']);     // n=5 → 2/1/2
    expect(P.strengthTiers([40, 30, 20, 10])).toEqual(['high', 'high', 'low', 'low']);                 // n=4 → 2/0/2
    expect(P.strengthTiers([30, 20, 10])).toEqual(['high', 'mid', 'low']);
    expect(P.strengthTiers([20, 10])).toEqual(['high', 'low']);
    expect(P.strengthTiers([10])).toEqual(['high']);
  });

  it('没总量的人不参与分档、位置留 null；总量相同按原顺序切分（结果稳定）', () => {
    // 有总量的三个人：100(idx1) 100(idx3) 50(idx4) → n=3、k=1：idx1 强、idx3 中、idx4 弱
    expect(P.strengthTiers([null, 100, undefined, 100, 50])).toEqual([null, 'high', null, 'mid', 'low']);
    expect(P.strengthTiers([100, 100, 50])).toEqual(['high', 'mid', 'low']);
    expect(P.strengthTiers([null, null])).toEqual([null, null]);
    expect(P.strengthTiers([])).toEqual([]);
  });

  it('buildSeats：名单 + 总量表 → 排班，强弱档在这家公司内部排', () => {
    const seats = P.buildSeats(
      [{ position: 'Site Manager' }, { position: 'Mill Operator' }, { position: 'Mill Operator' }, { position: 'Ghost' }],
      (i) => [300_000, 100_000, 60_000, null][i],
    );
    expect(seats).toEqual([
      { position: 'Site Manager', total: 300_000, strength: 'high' },
      { position: 'Mill Operator', total: 100_000, strength: 'mid' },
      { position: 'Mill Operator', total: 60_000, strength: 'low' },
      { position: 'Ghost', total: null, strength: null },
    ]);
  });

  it('seatedCompanyCount：至少一个有总量的座位才算有排班数据', () => {
    const withData = co(1, [seat('Mill Operator', 100_000, 'high'), seat('Mill Operator', null)]);
    const bare = co(2, [seat('Mill Operator', null)]);
    expect(P.seatedCompanyCount([withData, bare])).toBe(1);
    expect(P.seatedCompanyCount([])).toBe(0);
  });
});

describe('逐岗统计', () => {
  // 三家公司各 6 人（2 强 2 中 2 弱）
  const c1 = co(1, [
    seat('Site Manager', 300_000, 'high'), seat('Secretary', 250_000, 'high'),
    seat('Sales Executive', 200_000, 'mid'), seat('Sales Executive', 180_000, 'mid'),
    seat('Mill Operator', 100_000, 'low'), seat('Mill Operator', 60_000, 'low'),
  ]);
  const c2 = co(2, [
    seat('Site Manager', 260_000, 'high'), seat('Mill Operator', 240_000, 'high'),
    seat('Sales Executive', 150_000, 'mid'), seat('Mill Operator', 130_000, 'mid'),
    seat('Mill Operator', 50_000, 'low'), seat('Intern', 30_000, 'low'),
  ]);
  const c3 = co(3, [
    seat('Site Manager', 210_000, 'high'), seat('Sales Executive', 190_000, 'high'),
    seat('Mill Operator', 120_000, 'mid'), seat('Mill Operator', 110_000, 'mid'),
    seat('Mill Operator', 80_000, 'low'), seat('Secretary', 70_000, 'low'),
  ]);
  const stats = P.aggregateSeating([c1, c2, c3], NAMES, posMap);

  it('座位数 / 公司数 / 强·中·弱人数 / 强人率 / 弱者率逐岗算对', () => {
    expect(stat(stats, 'Site Manager')).toMatchObject({ seats: 3, companies: 3, high: 3, mid: 0, low: 0 });
    expect(stat(stats, 'Site Manager').highRate).toBe(1);
    expect(stat(stats, 'Site Manager').lowRate).toBe(0);

    expect(stat(stats, 'Sales Executive')).toMatchObject({ seats: 4, companies: 3, high: 1, mid: 3, low: 0 });
    expect(stat(stats, 'Sales Executive').highRate).toBe(0.25);

    expect(stat(stats, 'Mill Operator')).toMatchObject({ seats: 8, companies: 3, high: 1, mid: 3, low: 4 });
    expect(stat(stats, 'Mill Operator').highRate).toBeCloseTo(1 / 8, 10);
    expect(stat(stats, 'Mill Operator').lowRate).toBe(0.5);

    expect(stat(stats, 'Secretary')).toMatchObject({ seats: 2, companies: 2, high: 1, low: 1 });
    expect(stat(stats, 'Secretary').highRate).toBe(0.5);
  });

  it('中位总量取下中位；「必然不足」= 总量 < 岗位两项要求之和', () => {
    // Mill Operator：50 60 80 100 | 110 120 130 240 → 下中位 100；要求 112.5k → 前 5 个必然不足
    expect(stat(stats, 'Mill Operator').medianTotal).toBe(100_000);
    expect(stat(stats, 'Mill Operator').short).toBe(5);
    expect(stat(stats, 'Mill Operator').shortRate).toBeCloseTo(5 / 8, 10);
    expect(stat(stats, 'Site Manager').medianTotal).toBe(260_000);
    expect(stat(stats, 'Site Manager').shortRate).toBe(0);
    expect(stat(stats, 'Sales Executive').medianTotal).toBe(180_000);   // 150 180 190 200 → 取偏低者
    expect(stat(stats, 'Secretary').medianTotal).toBe(70_000);          // 70 250 → 取偏低者
    expect(stat(stats, 'Secretary').short).toBe(1);                     // 70k < 117k
  });

  it('岗位不在岗位表里 → 没有要求可比，shortRate = null；样本里没有的岗位保留一行空数据', () => {
    expect(stat(stats, 'Intern')).toMatchObject({ seats: 1, companies: 1, low: 1, short: 0, medianTotal: 30_000 });
    expect(stat(stats, 'Intern').shortRate).toBeNull();
    expect(stat(stats, 'Mine Engineer')).toEqual({
      name: 'Mine Engineer', seats: 0, companies: 0, high: 0, mid: 0, low: 0, highRate: null, lowRate: null,
      medianTotal: null, short: 0, shortRate: null,
    });
    const names = stats.map((s) => s.name);
    expect(names.slice(0, NAMES.length)).toEqual(NAMES);
    expect(names.at(-1)).toBe('Intern');
  });

  it('没有总量数据的座位不进分母；全样本强人基准 = 强的人坐的座位 ÷ 有数据的座位', () => {
    const s = P.aggregateSeating([co(1, [seat('Mill Operator', 100, 'high'), seat('Mill Operator', null), seat('Ghost', 5, 'low')])], NAMES, posMap);
    expect(stat(s, 'Mill Operator').seats).toBe(1);
    expect(P.pooledBaseRate(s)).toBe(0.5);
    expect(P.pooledBaseRate([])).toBeCloseTo(1 / 3, 10);
  });

  it('样本公司：总量下中位 + 强的人坐在哪些岗位', () => {
    expect(P.sampleMedianTotal(c2)).toBe(130_000);                     // 30 50 | 130 | 150 240 260 → 取偏低者
    expect(P.sampleMedianTotal(co(9, [seat('Mill Operator', null)]))).toBeNull();
    expect(P.strongSeatsOf(c2)).toEqual({ 'Site Manager': 1, 'Mill Operator': 1 });
    expect(P.strongSeatsOf(c1)).toEqual({ 'Site Manager': 1, 'Secretary': 1 });
  });
});

describe('优先岗判定线（座位越少线越高）', () => {
  it('基准 1/3：5 个座位 ≈ 68%，10 个 ≈ 58%，45 个 ≈ 45%；1 个座位封顶 100%', () => {
    expect(P.priorityCut(5, 1 / 3, 1.65)).toBeCloseTo(1 / 3 + 1.65 * Math.sqrt((2 / 9) / 5), 10);
    expect(P.priorityCut(10, 1 / 3, 1.65)).toBeCloseTo(1 / 3 + 1.65 * Math.sqrt((2 / 9) / 10), 10);
    expect(P.priorityCut(45, 1 / 3, 1.65)).toBeCloseTo(1 / 3 + 1.65 * Math.sqrt((2 / 9) / 45), 10);
    expect(P.priorityCut(1, 1 / 3, 1.65)).toBe(1);
    expect(P.priorityCut(5, 0.4, 1.65)).toBeCloseTo(0.4 + 1.65 * Math.sqrt(0.24 / 5), 10);
    expect(P.priorityCut(0, 1 / 3, 1.65)).toBeCloseTo(1, 10);           // 没有座位也不除零
  });
});

describe('优先岗由同行强人率排出（§13.6）', () => {
  const st = (name: string, seats: number, high: number, low: number, medianTotal: number | null, companies = 3): P.SeatStat => ({
    name, seats, companies, high, mid: seats - high - low, low,
    highRate: high / seats, lowRate: low / seats, medianTotal,
    short: 0, shortRate: 0,
  });
  // baseRate 固定 1/3：判定线 5 座 ≈ 68.1% · 10 座 ≈ 57.9%（标准）
  const stats: P.SeatStat[] = [
    st('Site Manager', 5, 4, 0, 260_000),
    st('Sales Executive', 10, 6, 1, 180_000),
    st('Mill Operator', 10, 5, 5, 100_000),
    st('Secretary', 5, 3, 1, 70_000),
    st('Cleaner', 1, 1, 0, 1),            // 只有 1 个座位：碰巧坐着强人不作数
    st('Mine Engineer', 0, 0, 0, null),
  ];
  const base = { baseRate: 1 / 3 };

  it('标准：强人率 ≥ 判定线的岗位按强人率降序，各成一档；每行带自己的判定线', () => {
    const rows = P.priorityPositions(stats, base);
    expect(rows.map((r) => [r.name, r.tier])).toEqual([['Site Manager', 1], ['Sales Executive', 2]]);
    expect(rows[0]).toEqual({
      name: 'Site Manager', tier: 1, rate: 0.8, cut: P.priorityCut(5, 1 / 3, 1.65), medianTotal: 260_000, companies: 3, seats: 5,
    });
    expect(rows[1]?.cut).toBe(P.priorityCut(10, 1 / 3, 1.65));
  });

  it('宽严：宽松多收 3/5 与 5/10（同率同档、中位总量大的在前）；严格一个都不出', () => {
    const loose = P.priorityPositions(stats, { ...base, level: 'loose' });
    expect(loose.map((r) => [r.name, r.tier])).toEqual([
      ['Site Manager', 1], ['Sales Executive', 2], ['Secretary', 2], ['Mill Operator', 3],
    ]);
    expect(P.priorityPositions(stats, { ...base, level: 'strict' })).toEqual([]);          // 0.8 < 82.5% · 0.6 < 68.1%
    expect(P.priorityPositions(stats, { ...base, z: 0 }).map((r) => r.name))                // z = 0：线就是基准 1/3
      .toEqual(['Site Manager', 'Sales Executive', 'Secretary', 'Mill Operator']);
  });

  it('数据不足不出优先岗：样本公司 < 3 家，或该岗位在样本里不足 3 个座位', () => {
    expect(P.priorityPositions(stats, { ...base, sampleCompanies: 2 })).toEqual([]);
    expect(P.priorityPositions(stats.map((s) => ({ ...s, companies: 2 })), base)).toEqual([]);
    expect(P.priorityPositions(stats, base).map((r) => r.name)).not.toContain('Cleaner');
    expect(P.priorityPositions(stats, base).map((r) => r.name)).not.toContain('Mine Engineer');
    expect(P.priorityPositions([], base)).toEqual([]);
  });

  it('基准不传时按本表实际比例算', () => {
    const s = [st('A', 3, 3, 0, 1), st('B', 9, 0, 9, 1)];              // 基准 = 3 / 12 = 0.25
    const rows = P.priorityPositions(s);
    expect(rows.map((r) => r.name)).toEqual(['A']);
    expect(rows[0]?.cut).toBeCloseTo(0.25 + 1.65 * Math.sqrt((0.25 * 0.75) / 3), 10);
  });
});

describe('我司逐岗情况', () => {
  it('达标按精确拟合（我司有三项分项）；强弱档按我司全员总量排，与同行同口径', () => {
    const mine = P.mySeatStats([
      { position: 'Sales Executive', stats: { MAN: 0, INT: 83_000, END: 41_500 } },     // 总量 124.5k，恰好达标
      { position: 'Sales Executive', stats: { MAN: 0, INT: 1_000, END: 500 } },         // 总量 1.5k
      { position: 'Mill Operator', stats: { MAN: 75_000, INT: 0, END: 37_500 } },       // 总量 112.5k
      { position: 'Site Manager', stats: { MAN: 10_000, INT: 200_000, END: 100_000 } }, // 总量 310k
      { position: 'Ghost', stats: { MAN: 1, INT: 1, END: 1 } },                          // 总量 3
    ], posMap);
    // 总量降序：310k(SM) 124.5k(Sales) | 112.5k(Mill) | 3(Ghost) 1.5k(Sales) → n=5 → 2 强 1 中 2 弱
    expect(mine['Sales Executive']).toEqual({ seats: 2, ok: 1, rate: 0.5, known: 2, high: 1, mid: 0, low: 1 });
    expect(mine['Mill Operator']).toEqual({ seats: 1, ok: 1, rate: 1, known: 1, high: 0, mid: 1, low: 0 });
    expect(mine['Site Manager']).toEqual({ seats: 1, ok: 1, rate: 1, known: 1, high: 1, mid: 0, low: 0 });
    expect(mine.Ghost).toEqual({ seats: 1, ok: 0, rate: 0, known: 1, high: 0, mid: 0, low: 1 });
    expect(P.isQualifiedFit(1)).toBe(true);
    expect(P.isQualifiedFit(0.99)).toBe(false);
    expect(P.isQualifiedFit(null)).toBe(false);
  });

  it('三项缺一项的人算不出总量 → 不进强弱档分母，但仍在职、仍算达标与否', () => {
    const mine = P.mySeatStats([{ position: 'Mill Operator', stats: { MAN: 75_000, INT: 0 } }], posMap);   // END 缺 → 按 0 计，拟合 0
    expect(mine['Mill Operator']).toEqual({ seats: 1, ok: 0, rate: 0, known: 0, high: 0, mid: 0, low: 0 });
  });
});
