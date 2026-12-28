// 股票域 · 持仓派生纯函数（技术文档 §4.3；需求 §4.3 / §5.2 / §5.5）
/* eslint-disable @typescript-eslint/no-non-null-assertion */
import { describe, expect, it } from 'vitest';
import { parseStockBonus } from '../lib/catalog';
import {
  blocksOf, classifyKind, DEFAULT_VALUATION, holdingViews, nextBlockOf, nextPicks, parseUserMoney, parseUserStocks, summarize,
} from '../lib/stocks';
import type { ParsedBonus, PriceResolver, StockRow, UserStock, ValuationInputs } from '../lib/stocks';

const stock = (over: Partial<StockRow>): StockRow => ({
  id: 1, sym: 'X', name: 'X', passive: false, frequency: 31, requirement: 100_000, description: '', price: 100,
  cap: 0, shares: 0, investors: 0, logo: null, ...over,
});
const parsedOf = (desc: string): ParsedBonus => classifyKind(parseStockBonus(desc));
const val = (over: Partial<ValuationInputs> = {}): ValuationInputs => ({ ...DEFAULT_VALUATION, ...over });
const RESOLVER: PriceResolver = { itemValue: (name) => (name === 'Drug Pack' ? 4_410_000 : null) };

const TCT = stock({ id: 9, sym: 'TCT', name: 'The Torn City Times', description: '$1,000,000', frequency: 31, requirement: 100_000, price: 329.92 });
const MCS = stock({ id: 29, sym: 'MCS', name: 'Mc Smoogle Corp', description: '100 energy', frequency: 7, requirement: 350_000, price: 852.63 });
const TCI = stock({ id: 2, sym: 'TCI', name: 'Torn City Investments', passive: true, description: 'a 10% bank interest bonus', frequency: 7, requirement: 1_500_000, price: 1144.32 });
const GRN = stock({ id: 6, sym: 'GRN', name: 'Grain', description: '$4,000,000', frequency: 31, requirement: 500_000, price: 329.00 });
const SYM = stock({ id: 16, sym: 'SYM', name: 'Symbiotic Ltd.', description: '1x Drug Pack', frequency: 7, requirement: 500_000, price: 754.21 });

const STOCKS = [TCT, MCS, TCI, GRN, SYM];
const PARSED = new Map<number, ParsedBonus>(STOCKS.map((s) => [s.id, parsedOf(s.description)] as const));
const V = val({ energyPer100: 2_400_000 });

const user = (over: Partial<UserStock>): UserStock => ({
  id: 1, shares: 0, increment: 0, progress: 0, frequency: 0, available: false, transactions: [], ...over,
});

describe('parseUserStocks（宽容解析 /v2/user/stocks）', () => {
  it('实测形状：active 与 passive 同构 bonus{available,increment,progress,frequency}；坏行过滤', () => {
    const us = parseUserStocks({
      stocks: [
        { id: 9, shares: 100000, bonus: { available: true, increment: 1, progress: 31, frequency: 31 }, transactions: [{ id: 1, shares: 100000, price: 319.96, timestamp: 1773835625 }] },
        { id: 13, shares: 1000000, bonus: { available: true, increment: 1, progress: 7, frequency: 7 }, transactions: [] },
        { id: 0, shares: 1 }, { shares: 5 }, null,
        { id: 6, shares: 500000, bonus: {}, transactions: [{ id: 2, shares: 0, price: 1 }, { id: 3, shares: 100, price: 2, timestamp: 9 }] },
      ],
    });
    expect(us.length).toBe(3);
    expect(us[0]).toMatchObject({ id: 9, shares: 100000, increment: 1, progress: 31, frequency: 31, available: true });
    expect(us[0].transactions[0]).toMatchObject({ shares: 100000, price: 319.96, timestamp: 1773835625 });
    expect(us[1]).toMatchObject({ id: 13, available: true, progress: 7, frequency: 7 });
    expect(us[2].transactions.length).toBe(1); // 0 股流水被过滤
    expect(us[2].available).toBe(false);
    expect(parseUserStocks(null)).toEqual([]);
  });
});

describe('blocksOf', () => {
  it('active：floor(log2(shares/req + 1))；passive：≥ 门槛记 1', () => {
    expect(blocksOf(TCT, 0)).toBe(0);
    expect(blocksOf(TCT, 50_000)).toBe(0);
    expect(blocksOf(TCT, 100_000)).toBe(1);
    expect(blocksOf(TCT, 299_999)).toBe(1);
    expect(blocksOf(TCT, 300_000)).toBe(2);
    expect(blocksOf(TCT, 700_000)).toBe(3);
    expect(blocksOf(TCI, 1_499_999)).toBe(0);
    expect(blocksOf(TCI, 1_500_000)).toBe(1);
    expect(blocksOf(TCI, 9_000_000)).toBe(1);
  });
});

describe('holdingViews / summarize', () => {
  const users: UserStock[] = [
    user({ id: 9, shares: 100_000, increment: 1, progress: 31, frequency: 31, available: true, transactions: [{ id: 1, shares: 100_000, price: 300, timestamp: 1 }] }),
    user({ id: 29, shares: 350_000, increment: 1, progress: 4, frequency: 7, available: false, transactions: [{ id: 2, shares: 350_000, price: 800, timestamp: 2 }] }),
    user({ id: 2, shares: 1_500_000, increment: 1, progress: 7, frequency: 7, available: true, transactions: [{ id: 3, shares: 1_500_000, price: 1000, timestamp: 3 }] }),
  ];
  const views = holdingViews(STOCKS, users, PARSED, V, RESOLVER);

  it('逐只：块数 / 成本 / 浮盈亏 / 年化 / 下一块', () => {
    expect(views.length).toBe(3);
    const tct = views[0];
    expect(tct).toMatchObject({ shares: 100_000, blocks: 1, idleShares: 0, avgCost: 300, marketValue: 32_992_000, cost: 30_000_000, pnl: 2_992_000 });
    expect(tct.annualEst!).toBeCloseTo(11_774_193.55, 0);
    expect(tct.pnlPct).toBeCloseTo(9.9733, 3);
    expect(tct.next).toMatchObject({ needShares: 200_000, cost: 65_984_000 });
    expect(tct.next!.roiPct!).toBeCloseTo(17.844, 2);

    const mcs = views[1];
    expect(mcs.blocks).toBe(1);
    expect(mcs.annualEst!).toBeCloseTo(125_142_857.14, 0);
    expect(mcs.next!.needShares).toBe(700_000);
    expect(mcs.next!.cost).toBe(596_841_000);
    expect(mcs.next!.roiPct!).toBeCloseTo(20.967, 2);

    const tci = views[2];
    expect(tci).toMatchObject({ blocks: 1, annualEst: null, next: null, available: true });
  });

  it('组合汇总：可领只算主动股（被动 available=已激活 不算可领）', () => {
    const sum = summarize(views);
    expect(sum.marketValue).toBe(2_047_892_500);
    expect(sum.cost).toBe(1_810_000_000);
    expect(sum.pnl).toBe(237_892_500);
    expect(sum.pnlPct).toBeCloseTo(13.1432, 3);
    expect(sum.annualEst).toBeCloseTo(136_917_050.69, 0);
    expect(sum.comboRoiPct).toBeCloseTo(7.5645, 3);
    expect(sum.claimable.map((s) => s.sym)).toEqual(['TCT']);
    expect(sum.costUnknown).toBe(false);
  });

  it('缺买入流水 → avgCost null / costUnknown', () => {
    const noTx = holdingViews(STOCKS, [user({ id: 9, shares: 100_000, available: false })], PARSED, V, RESOLVER);
    expect(noTx[0].avgCost).toBeNull();
    expect(summarize(noTx).costUnknown).toBe(true);
  });
});

describe('nextPicks：我的下一块（含未满 1 块 / 闲置股缺口 / 已持 k 块 / 现金够）', () => {
  const users: UserStock[] = [
    user({ id: 9, shares: 100_000, available: true }),
    user({ id: 29, shares: 350_000 }),
    user({ id: 2, shares: 1_500_000, available: true }),
    user({ id: 6, shares: 250_000, transactions: [{ id: 4, shares: 250_000, price: 300, timestamp: 4 }] }), // GRN 未满 1 块，闲置 250k
  ];

  it('按边际 ROI 降序；已持 k 块用下一块；未满 1 块只补缺口；现金够按钱包判断', () => {
    const picks = nextPicks(STOCKS, users, PARSED, V, RESOLVER, 100_000_000, 20);
    // SYM 未持有 60.98% > GRN 未满 1 块（补 250k 股 = 57.26%）> MCS 下一块 20.97% > TCT 下一块 17.84%
    expect(picks.map((p) => p.stock.sym)).toEqual(['SYM', 'GRN', 'MCS', 'TCT']);
    expect(picks.every((p) => p.stock.sym !== 'TCI')).toBe(true); // 被动股不进推荐

    const [sym, grn, mcs, tct] = picks;
    expect(sym).toMatchObject({ from: '未持有 → 第 1 块', needShares: 500_000, cost: 377_105_000, affordable: false, grade: 'A' });
    expect(sym.roiPct).toBeCloseTo(60.98, 1);

    expect(grn).toMatchObject({ from: '未满 1 块 → 第 1 块', needShares: 250_000, idleShares: 250_000, cost: 82_250_000, affordable: true });
    expect(grn.roiPct).toBeCloseTo(57.26, 1);

    expect(mcs).toMatchObject({ from: '已持 1 块 → 第 2 块', needShares: 700_000, cost: 596_841_000, affordable: false });
    expect(mcs.roiPct).toBeCloseTo(20.97, 1);

    expect(tct).toMatchObject({ from: '已持 1 块 → 第 2 块', needShares: 200_000, cost: 65_984_000, affordable: true });
    expect(tct.roiPct).toBeCloseTo(17.84, 1);
  });

  it('wallet 未知（null）→ affordable 全为 false', () => {
    const picks = nextPicks(STOCKS, users, PARSED, V, RESOLVER, null, 20);
    expect(picks.every((p) => p.affordable === false)).toBe(true);
  });
});

describe('nextBlockOf 与 holdings 同口径（校验）', () => {
  it('已持 1 块 → 下一块 ROI = 第 1 块 / 2', () => {
    const nb = nextBlockOf(TCT, 100_000, TCT.price, 11_774_193.548)!;
    expect(nb.needShares).toBe(200_000);
    expect(nb.roiPct!).toBeCloseTo(17.844, 2);
  });
});

describe('买入成本口径（需求 §4.3 / §5.5：按买入流水，未扣已卖出）', () => {
  it('卖出过股票：成本 = Σ 买入流水，不是「均价 × 现持股」', () => {
    const u = user({
      id: 9, shares: 60_000, increment: 0, progress: 0, frequency: 0, available: false,
      transactions: [
        { id: 1, shares: 100_000, price: 300, timestamp: 1 },
        { id: 2, shares: 50_000, price: 400, timestamp: 2 },
      ],
    });
    const views = holdingViews(STOCKS, [u], PARSED, V, RESOLVER);
    const tct = views[0];
    expect(tct.avgCost).toBeCloseTo(50_000_000 / 150_000, 6);
    expect(tct.cost).toBe(50_000_000); // Σ shares × price（含已卖出的那部分）
    // 旧口径（均价 × 现持股）会是 20,000,000 —— 与需求 §4.3 不符，已改
    expect(tct.cost).not.toBe(20_000_000);
  });

  it('无买入流水 → 成本 0 且汇总标「成本未知」', () => {
    const u = user({ id: 9, shares: 100_000, increment: 1, progress: 31, frequency: 31, available: true, transactions: [] });
    const views = holdingViews(STOCKS, [u], PARSED, V, RESOLVER);
    expect(views[0].cost).toBe(0);
    expect(summarize(views).costUnknown).toBe(true);
  });
});

describe('parseUserMoney · 当前定存（需求 §5.3 / §7）', () => {
  it('刚存入（profit = 0）也要认：本金 = amount − profit', () => {
    const m = parseUserMoney({ money: { wallet: 1000, city_bank: { amount: 2_000_000_000, profit: 0, duration: 90, interest_rate: 48.27 } } });
    expect(m?.cityBank).toMatchObject({ principal: 2_000_000_000, profit: 0 });
  });

  it('已计息：本金 = amount − profit（实测 2,356.2m − 356.2m = 2,000m）', () => {
    const m = parseUserMoney({ money: { wallet: 1000, city_bank: { amount: 2_356_200_000, profit: 356_200_000, duration: 90, interest_rate: 48.27 } } });
    expect(m?.cityBank).toMatchObject({ principal: 2_000_000_000, profit: 356_200_000, durationDays: 90 });
  });

  it('没有定存 → cityBank 为 null（钱包照常给）', () => {
    const m = parseUserMoney({ money: { wallet: 1234 } });
    expect(m).toMatchObject({ wallet: 1234, cityBank: null });
  });
});
