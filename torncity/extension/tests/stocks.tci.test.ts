// 股票域 · TCI 银行满额加成专项纯函数（需求 §5.1 TCI 专项 / §5.3 银行门槛；技术文档 §4.5）
import { describe, expect, it } from 'vitest';
import {
  BANK_DEPOSIT_MAX, BANK_DEPOSIT_OIL_RIG, bestTciTerm, buildTciScenario,
  isTciActive, normalizeTciBonusPct, resolveTciDeposit, TCI_REQUIRED_SHARES, TCI_STOCK_ID, tciTerms,
} from '../lib/stocks';
import type { BankRate, StockRow } from '../lib/stocks';

const RATES: BankRate[] = [
  { days: 7, rate: 37.32 }, { days: 14, rate: 37.03 }, { days: 30, rate: 44.42 },
  { days: 60, rate: 42.35 }, { days: 90, rate: 48.27 },
];

const tciStock = (over: Partial<StockRow> = {}): StockRow => ({
  id: TCI_STOCK_ID, sym: 'TCI', name: 'Torn City Investments', passive: true, frequency: 7,
  requirement: TCI_REQUIRED_SHARES, description: 'a 10% bank interest bonus', price: 1144.32,
  cap: 0, shares: 0, investors: 0, logo: null, ...over,
});

const rel = (a: number, b: number): void => {
  expect(a / b).toBeCloseTo(1, 9);
};

describe('normalizeTciBonusPct / resolveTciDeposit', () => {
  it('加成：空 / 非法 → 10；夹紧 0–100', () => {
    expect(normalizeTciBonusPct(undefined)).toBe(10);
    expect(normalizeTciBonusPct(null)).toBe(10);
    expect(normalizeTciBonusPct('abc')).toBe(10);
    expect(normalizeTciBonusPct('')).toBe(10);
    expect(normalizeTciBonusPct(10)).toBe(10);
    expect(normalizeTciBonusPct(25)).toBe(25);
    expect(normalizeTciBonusPct(-5)).toBe(0);
    expect(normalizeTciBonusPct(150)).toBe(100);
  });

  it('存款基数：满额 2B / Oil Rig 3B / 实际定存 / 手填（非法回落满额）', () => {
    expect(BANK_DEPOSIT_MAX).toBe(2_000_000_000);
    expect(BANK_DEPOSIT_OIL_RIG).toBe(3_000_000_000);
    expect(resolveTciDeposit('max', null, null)).toBe(2_000_000_000);
    expect(resolveTciDeposit('oilRig', null, null)).toBe(3_000_000_000);
    expect(resolveTciDeposit('actual', null, 1_500_000_000)).toBe(1_500_000_000);
    expect(resolveTciDeposit('actual', null, null)).toBe(2_000_000_000);
    expect(resolveTciDeposit('actual', null, 0)).toBe(2_000_000_000);
    expect(resolveTciDeposit('manual', 5_000_000_000, 1_000)).toBe(5_000_000_000);
    expect(resolveTciDeposit('manual', null, null)).toBe(2_000_000_000);
    expect(resolveTciDeposit('manual', -1, null)).toBe(2_000_000_000);
  });
});

describe('tciTerms：单利口径与 merit / TCI 加成', () => {
  it('实测锚点：90 天 48.27% × 1.5 = 72.405%，含 TCI × 1.1 = 79.6455%；满额 2B', () => {
    const rows = tciTerms(RATES, 10, 2_000_000_000, 10);
    expect(rows.map((r) => r.days)).toEqual([7, 14, 30, 60, 90]);
    const r90 = rows[4];
    expect(r90.baseRatePct).toBe(48.27);
    expect(r90.aprBasePct).toBeCloseTo(72.405, 9);
    expect(r90.aprWithTciPct).toBeCloseTo(79.6455, 9);
    rel(r90.annualBase, 1_448_100_000);
    rel(r90.annualWithTci, 1_592_910_000);
    rel(r90.extraAnnual, 144_810_000);
    rel(r90.periodBase, 357_065_753.42);
    rel(r90.periodExtra, 35_706_575.34);
    // 每期利息 = 年化 × days / 365；额外 = 含 − 不含
    rel(r90.periodExtra, r90.periodWithTci - r90.periodBase);
    rel(r90.periodBase, (r90.annualBase * 90) / 365);
  });

  it('merit 0 / 加成 0 / 自定义加成 / 存款 0', () => {
    const m0 = tciTerms(RATES, 0, 2_000_000_000, 10)[4];
    expect(m0.aprBasePct).toBe(48.27);
    expect(m0.aprWithTciPct).toBeCloseTo(53.097, 9);
    rel(m0.extraAnnual, 96_540_000);

    const b0 = tciTerms(RATES, 10, 2_000_000_000, 0)[4];
    expect(b0.aprWithTciPct).toBeCloseTo(b0.aprBasePct, 12);
    expect(b0.extraAnnual).toBeCloseTo(0, 6);

    const b5 = tciTerms(RATES, 10, 2_000_000_000, 5)[4];
    expect(b5.aprWithTciPct).toBeCloseTo(72.405 * 1.05, 9);
    rel(b5.extraAnnual, 72_405_000);

    const dep3 = tciTerms(RATES, 10, 3_000_000_000, 10)[4];
    rel(dep3.extraAnnual, 217_215_000);

    const zero = tciTerms(RATES, 10, 0, 10)[4];
    expect(zero.annualBase).toBe(0);
    expect(zero.extraAnnual).toBe(0);
  });

  it('非法期限 / 负利率过滤、按 days 升序', () => {
    const rows = tciTerms([
      { days: 90, rate: 48.27 }, { days: 0, rate: 5 }, { days: 5, rate: -1 }, { days: 7, rate: 37.32 },
    ], 10, 2_000_000_000, 10);
    expect(rows.map((r) => r.days)).toEqual([7, 90]);
    expect(tciTerms([], 10, 2_000_000_000, 10)).toEqual([]);
  });
});

describe('期限选择：默认 90 天；null = 自动最佳；不存在回落最佳', () => {
  // 90 天最高（实测当天）
  it('RATES 下 90 天即最佳', () => {
    expect(bestTciTerm(tciTerms(RATES, 10, 2_000_000_000, 10))?.days).toBe(90);
  });

  it('给定期限命中则用之（即使不是最佳）；null / 未命中回退最佳', () => {
    const rates: BankRate[] = [{ days: 7, rate: 40 }, { days: 90, rate: 20 }];
    const terms = tciTerms(rates, 0, 2_000_000_000, 10);
    expect(bestTciTerm(terms)?.days).toBe(7);

    const pick90 = buildTciScenario({ stock: tciStock(), rates, meritLevel: 0, deposit: 2_000_000_000, termDays: 90 });
    expect(pick90.termDays).toBe(90);
    expect(pick90.termIsBest).toBe(false);
    expect(pick90.selected?.baseRatePct).toBe(20);

    const auto = buildTciScenario({ stock: tciStock(), rates, meritLevel: 0, deposit: 2_000_000_000, termDays: null });
    expect(auto.termDays).toBe(7);
    expect(auto.termIsBest).toBe(true);

    const missing = buildTciScenario({ stock: tciStock(), rates, meritLevel: 0, deposit: 2_000_000_000, termDays: 30 });
    expect(missing.termDays).toBe(7);
    expect(missing.termIsBest).toBe(true);
    expect(missing.selected?.baseRatePct).toBe(40);
  });
});

describe('buildTciScenario：满额年化 / 额外年化 / 单独 ROI / 回收期', () => {
  it('示例：90 天、merit 10、满额 2B、TCI 现价 1144.32 → 成本 1.71648b、ROI 8.4365%、回收 11.85 年', () => {
    const sc = buildTciScenario({
      stock: tciStock(), rates: RATES, meritLevel: 10, deposit: 2_000_000_000, termDays: 90,
    });
    expect(sc.ok).toBe(true);
    expect(sc.reason).toBe('ok');
    expect(sc.termDays).toBe(90);
    expect(sc.termIsBest).toBe(true);
    expect(sc.requiredShares).toBe(1_500_000);
    expect(sc.price).toBe(1144.32);
    expect(sc.cost).toBe(1_716_480_000);
    rel(sc.extraAnnual, 144_810_000);
    expect(sc.roiPct).toBeCloseTo(8.4365, 3);
    expect(sc.paybackYears).toBeCloseTo(11.8533, 3);
    // 额外年化 = 含 TCI 年化 − 不含 TCI 年化
    rel(sc.extraAnnual, (sc.selected?.annualWithTci ?? 0) - (sc.selected?.annualBase ?? 0));
  });

  it('加成覆盖 20% → 额外年化翻倍；merit 0 → 2B 下额外 96.54m', () => {
    const sc20 = buildTciScenario({
      stock: tciStock(), rates: RATES, meritLevel: 10, deposit: 2_000_000_000, termDays: 90, bonusPct: 20,
    });
    rel(sc20.extraAnnual, 289_620_000);
    expect(sc20.bonusPct).toBe(20);

    const m0 = buildTciScenario({ stock: tciStock(), rates: RATES, meritLevel: 0, deposit: 2_000_000_000, termDays: 90 });
    rel(m0.extraAnnual, 96_540_000);
    expect(m0.roiPct).toBeCloseTo((96_540_000 / 1_716_480_000) * 100, 6);
  });

  it('降级：无 TCI 行情 / 无银行利率 / 存款为 0 / 现价为 0', () => {
    const noTci = buildTciScenario({ stock: null, rates: RATES, meritLevel: 10, deposit: 2_000_000_000, termDays: 90 });
    expect(noTci.ok).toBe(false);
    expect(noTci.reason).toBe('no-tci');
    expect(noTci.roiPct).toBeNull();
    expect(noTci.extraAnnual).toBe(0);

    const noBank = buildTciScenario({ stock: tciStock(), rates: [], meritLevel: 10, deposit: 2_000_000_000, termDays: 90 });
    expect(noBank.ok).toBe(false);
    expect(noBank.reason).toBe('no-bank');
    expect(noBank.selected).toBeNull();
    expect(noBank.termDays).toBe(0);

    const noDeposit = buildTciScenario({ stock: tciStock(), rates: RATES, meritLevel: 10, deposit: 0, termDays: 90 });
    expect(noDeposit.ok).toBe(false);
    expect(noDeposit.reason).toBe('no-deposit');
    expect(noDeposit.extraAnnual).toBe(0);
    expect(noDeposit.roiPct).toBe(0);
    expect(noDeposit.paybackYears).toBeNull();

    const zeroPrice = buildTciScenario({ stock: tciStock({ price: 0 }), rates: RATES, meritLevel: 10, deposit: 2_000_000_000, termDays: 90 });
    expect(zeroPrice.ok).toBe(false);
    expect(zeroPrice.reason).toBe('no-tci');
    expect(zeroPrice.cost).toBe(0);
    expect(zeroPrice.roiPct).toBeNull();
  });

  it('非 TCI 股票行按无行情处理（防止误传其它股票）', () => {
    const other = tciStock({ id: 1, sym: 'TSB', passive: false });
    const sc = buildTciScenario({ stock: other, rates: RATES, meritLevel: 10, deposit: 2_000_000_000, termDays: 90 });
    expect(sc.ok).toBe(false);
    expect(sc.reason).toBe('no-tci');
    expect(sc.cost).toBe(0);
  });
});

describe('isTciActive：持有 ≥ 门槛且被动加成已激活', () => {
  const stock = tciStock();
  it('达标且 available → true；未达标 / 未激活 / 非 TCI → false', () => {
    expect(isTciActive(stock, 1_500_000, true)).toBe(true);
    expect(isTciActive(stock, 2_000_000, true)).toBe(true);
    expect(isTciActive(stock, 1_499_999, true)).toBe(false);
    expect(isTciActive(stock, 1_500_000, false)).toBe(false);
    expect(isTciActive(null, 1_500_000, true)).toBe(false);
    expect(isTciActive(tciStock({ id: 1 }), 1_500_000, true)).toBe(false);
  });
});
