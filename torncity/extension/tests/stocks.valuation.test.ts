// 股票域 · 估值与 ROI 纯函数（docs/股票/需求文档.md §5.1 / §5.2 / §5.7；技术文档 §4.2）
/* eslint-disable @typescript-eslint/no-non-null-assertion */
import { describe, expect, it } from 'vitest';
import { parseStockBonus } from '../lib/catalog';
import {
  annualValue, blockShares, classifyKind, cumulativeShares, DEFAULT_VALUATION, gradeOf,
  listOpportunities, nextBlockOf, perPeriodValue, roiPct,
} from '../lib/stocks';
import type { ParsedBonus, PriceResolver, StockRow, ValuationInputs } from '../lib/stocks';

const stock = (over: Partial<StockRow> = {}): StockRow => ({
  id: 1, sym: 'TSB', name: 'Torn & Shanghai Banking', passive: false, frequency: 31, requirement: 3_000_000,
  description: '$50,000,000', price: 1164.45, cap: 0, shares: 0, investors: 0, logo: null, ...over,
});
const parsedOf = (desc: string): ParsedBonus => classifyKind(parseStockBonus(desc));
const noResolver: PriceResolver = { itemValue: () => null };
const val = (over: Partial<ValuationInputs> = {}): ValuationInputs => ({ ...DEFAULT_VALUATION, ...over });

describe('区块基础：块股数 / 累计 / ROI', () => {
  it('第 n 块增量 = req × 2^(n-1)，累计 = req × (2^n - 1)', () => {
    expect([1, 2, 3, 4].map((n) => blockShares(2_000_000, n))).toEqual([2_000_000, 4_000_000, 8_000_000, 16_000_000]);
    expect([1, 2, 3, 4].map((n) => cumulativeShares(2_000_000, n))).toEqual([2_000_000, 6_000_000, 14_000_000, 30_000_000]);
    expect(blockShares(0, 1)).toBe(0);
    expect(blockShares(1_000_000, 0)).toBe(0);
    expect(roiPct(100, 0)).toBe(0);
  });

  it('TSB 现金样例（需求 §9-2）：第 1 块成本 $3.493b、年化 $588.71m、ROI ≈ 16.9%', () => {
    const s = stock();
    const b = parsedOf('$50,000,000');
    expect(b).toMatchObject({ kind: 'cash', amount: 50_000_000 });
    const per = perPeriodValue(s, b, val(), noResolver);
    expect(per).toBe(50_000_000);
    const annual = annualValue(s, b, val(), noResolver)!;
    expect(annual).toBeCloseTo(588_709_677.42, 0);
    const cost = blockShares(s.requirement, 1) * s.price;
    expect(cost).toBe(3_493_350_000);
    expect(roiPct(annual, cost)).toBeCloseTo(16.85, 1);
  });
});

describe('perPeriodValue：各收益类型与 null 分支', () => {
  it('物品：按估价器 × 数量 × (1 − 折价%)；无价时用手填每期估值；都没有 → null', () => {
    const sym = stock({ id: 16, sym: 'SYM', description: '1x Drug Pack', frequency: 7, requirement: 500_000, price: 754.21 });
    const b = parsedOf('1x Drug Pack');
    const r: PriceResolver = { itemValue: (name) => (name === 'Drug Pack' ? 4_410_000 : null) };
    expect(perPeriodValue(sym, b, val(), r)).toBe(4_410_000);
    expect(perPeriodValue(sym, b, val({ itemDiscountPct: 10 }), r)).toBe(4_410_000 * 0.9);
    expect(annualValue(sym, b, val(), r)!).toBeCloseTo(229_950_000, 0);

    const hrg = stock({ id: 22, sym: 'HRG', description: '1x Random Property', frequency: 31, requirement: 10_000_000, price: 274.25 });
    const hb = parsedOf('1x Random Property');
    expect(perPeriodValue(hrg, hb, val(), noResolver)).toBeNull();
    expect(perPeriodValue(hrg, hb, val({ manualItemValue: { 22: 5_000_000 } }), noResolver)).toBe(5_000_000);
    expect(perPeriodValue(hrg, hb, val({ manualItemValue: { 22: 5_000_000 }, itemDiscountPct: 20 }), noResolver)).toBe(4_000_000);
  });

  it('点数 / 能量 / 神经 / 快乐：有价才算，单价 0 或缺失 → null', () => {
    const pts = stock({ id: 35, sym: 'PTS', description: '100 points', frequency: 7, requirement: 10_000_000, price: 79.22 });
    const pb = parsedOf('100 points');
    expect(perPeriodValue(pts, pb, val({ pointsUnit: 33_400 }), noResolver)).toBe(3_340_000);
    expect(perPeriodValue(pts, pb, val({ pointsUnit: null }), noResolver)).toBeNull();

    const mcs = stock({ id: 29, sym: 'MCS', description: '100 energy', frequency: 7, requirement: 350_000, price: 852.63 });
    const mb = parsedOf('100 energy');
    expect(mb).toMatchObject({ kind: 'energy', amount: 100 });
    expect(perPeriodValue(mcs, mb, val({ energyPer100: 2_400_000 }), noResolver)).toBe(2_400_000);
    expect(annualValue(mcs, mb, val({ energyPer100: 2_400_000 }), noResolver)!).toBeCloseTo(125_142_857.14, 0);
    expect(perPeriodValue(mcs, mb, val({ energyPer100: 0 }), noResolver)).toBeNull();

    const cbd = stock({ id: 33, sym: 'CBD', description: '50 nerve', frequency: 7, requirement: 350_000, price: 431.27 });
    expect(perPeriodValue(cbd, parsedOf('50 nerve'), val({ nervePer50: 500_000 }), noResolver)).toBe(500_000);
    expect(perPeriodValue(cbd, parsedOf('50 nerve'), val(), noResolver)).toBeNull();

    const evl = stock({ id: 28, sym: 'EVL', description: '1000 happiness', frequency: 7, requirement: 100_000, price: 672.95 });
    expect(perPeriodValue(evl, parsedOf('1000 happiness'), val({ happyPer1000: 150_000 }), noResolver)).toBe(150_000);
    expect(perPeriodValue(evl, parsedOf('1000 happiness'), val(), noResolver)).toBeNull();
  });

  it('被动股永无周期收益（即使填满全部单价）', () => {
    const tci = stock({ id: 2, sym: 'TCI', passive: true, description: 'a 10% bank interest bonus', frequency: 7, requirement: 1_500_000, price: 1144.32 });
    const b = parsedOf('a 10% bank interest bonus');
    expect(b.kind).toBe('perk');
    const full = val({ energyPer100: 1, nervePer50: 1, happyPer1000: 1, pointsUnit: 1, manualItemValue: { 2: 1 } });
    expect(perPeriodValue(tci, b, full, noResolver)).toBeNull();
    expect(annualValue(tci, b, full, noResolver)).toBeNull();
  });
});

describe('gradeOf：A ≥1.25× / B ≥1.0× / C ≥0.75× / D <0.75×', () => {
  it('边界', () => {
    expect(gradeOf(25, 20)).toBe('A');
    expect(gradeOf(24.99, 20)).toBe('B');
    expect(gradeOf(20, 20)).toBe('B');
    expect(gradeOf(19.99, 20)).toBe('C');
    expect(gradeOf(15, 20)).toBe('C');
    expect(gradeOf(14.99, 20)).toBe('D');
    // 门槛 0：有正收益即 A，0 收益 D
    expect(gradeOf(5, 0)).toBe('A');
    expect(gradeOf(0, 0)).toBe('D');
  });
});

describe('listOpportunities：机会排行（第 1–3 块同榜、ROI 逐块减半、被动/未估值剔除）', () => {
  const tsb = stock();
  const sym = stock({ id: 16, sym: 'SYM', description: '1x Drug Pack', frequency: 7, requirement: 500_000, price: 754.21 });
  const hrg = stock({ id: 22, sym: 'HRG', description: '1x Random Property', frequency: 31, requirement: 10_000_000, price: 274.25 });
  const tci = stock({ id: 2, sym: 'TCI', passive: true, description: 'a 10% bank interest bonus', frequency: 7, requirement: 1_500_000, price: 1144.32 });
  const parsed = new Map<number, ParsedBonus>([
    [1, parsedOf('$50,000,000')], [16, parsedOf('1x Drug Pack')], [22, parsedOf('1x Random Property')], [2, parsedOf('a 10% bank interest bonus')],
  ]);
  const r: PriceResolver = { itemValue: (n) => (n === 'Drug Pack' ? 4_410_000 : null) };

  it('只含主动可估值股；按 ROI 降序；第 n 块 ROI = ROI₁ / 2^(n-1)', () => {
    const list = listOpportunities([tsb, sym, hrg, tci], parsed, val(), r, { maxBlocks: 3, thresholdPct: 20 });
    expect(list.every((o) => o.stock.id === 1 || o.stock.id === 16)).toBe(true); // HRG 未估值、TCI 被动 → 不进
    expect(list.length).toBe(6);
    // SYM：60.98 / 30.49 / 15.24；TSB：16.85 / 8.43 / 4.21 → 合并排序：SYM1, SYM2, TSB1, SYM3, TSB2, TSB3
    expect(list.map((o) => `${o.stock.sym}#${o.block}`)).toEqual(['SYM#1', 'SYM#2', 'TSB#1', 'SYM#3', 'TSB#2', 'TSB#3']);
    expect(list[0].roiPct).toBeCloseTo(60.98, 1);
    expect(list[0].grade).toBe('A');
    expect(list[1].grade).toBe('A');   // 30.49 / 20 = 1.52
    expect(list[2].roiPct).toBeCloseTo(16.85, 1);
    expect(list[2].grade).toBe('C');   // 16.85 / 20 = 0.84
    expect(list[3].grade).toBe('C');   // 15.24 / 20 = 0.76
    expect(list[4].grade).toBe('D');
    // 同股票逐块减半（SYM 三块 = 索引 0 / 1 / 3）
    expect(list[1].roiPct).toBeCloseTo(list[0].roiPct / 2, 6);
    expect(list[3].roiPct).toBeCloseTo(list[0].roiPct / 4, 6);
    // 成本 = 增量股数 × 现价
    expect(list[1].cost).toBe(2 * 500_000 * 754.21);
    expect(list[1].shares).toBe(1_000_000);
  });

  it('门槛改变只改档位，不改 ROI 与排序', () => {
    const a = listOpportunities([tsb, sym], parsed, val(), r, { maxBlocks: 2, thresholdPct: 20 });
    const b = listOpportunities([tsb, sym], parsed, val(), r, { maxBlocks: 2, thresholdPct: 60 });
    expect(b.map((o) => o.roiPct)).toEqual(a.map((o) => o.roiPct));
    expect(a[0].grade).toBe('A');
    expect(b[0].grade).toBe('B'); // 60.98 / 60 = 1.016
  });
});

describe('nextBlockOf：已持仓的下一块（增量股数 / 闲置股只补缺口）', () => {
  const fhg = stock({ id: 15, sym: 'FHG', description: '1x Feathery Hotel Coupon', frequency: 7, requirement: 2_000_000, price: 911.66 });
  const annual = 700_000_000;
  const roi1 = roiPct(annual, 2_000_000 * 911.66);

  it('持有 1 块（2m）→ 下一块需再买 4m，ROI = ROI₁/2', () => {
    const nb = nextBlockOf(fhg, 2_000_000, fhg.price, annual)!;
    expect(nb).toMatchObject({ blocks: 1, idleShares: 0, needShares: 4_000_000 });
    expect(nb.cost).toBe(4_000_000 * 911.66);
    expect(nb.roiPct!).toBeCloseTo(roi1 / 2, 6);
  });

  it('持有 2 块（6m）→ 下一块需再买 8m', () => {
    const nb = nextBlockOf(fhg, 6_000_000, fhg.price, annual)!;
    expect(nb).toMatchObject({ blocks: 2, idleShares: 0, needShares: 8_000_000 });
    expect(nb.roiPct!).toBeCloseTo(roi1 / 4, 6);
  });

  it('含闲置股（2.5m）：只补缺口 3.5m，边际 ROI 高于 ROI₁/2', () => {
    const nb = nextBlockOf(fhg, 2_500_000, fhg.price, annual)!;
    expect(nb).toMatchObject({ blocks: 1, idleShares: 500_000, needShares: 3_500_000 });
    expect(nb.roiPct!).toBeGreaterThan(roi1 / 2);
    expect(nb.roiPct!).toBeCloseTo(roiPct(annual, 3_500_000 * 911.66), 6);
  });

  it('未持有（0 股）→ 第 1 块；annual 未知 → roiPct null；被动 → null', () => {
    const nb = nextBlockOf(fhg, 0, fhg.price, annual)!;
    expect(nb).toMatchObject({ blocks: 0, idleShares: 0, needShares: 2_000_000 });
    expect(nb.roiPct!).toBeCloseTo(roi1, 6);
    expect(nextBlockOf(fhg, 2_000_000, fhg.price, null)!.roiPct).toBeNull();
    expect(nextBlockOf(stock({ passive: true }), 2_000_000, 100, annual)).toBeNull();
  });
});
