// 股票 store 行为测试（技术文档 §6 / §11.2）：配置归一化与持久化、key 降级、派生视图、研究页竞态、批量日线
/* eslint-disable @typescript-eslint/no-non-null-assertion, @typescript-eslint/require-await, @typescript-eslint/no-unnecessary-type-assertion */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createPinia, setActivePinia } from 'pinia';
import { getCatalog } from '../lib/catalog';
import { stocksRepo } from '../lib/stocks';
import type { BankRate, DailyBar, StockDetail, StockRow, UserStock } from '../lib/stocks';
import type { PricePool } from '../lib/itemprices/model';

const H = vi.hoisted(() => {
  class ApiError extends Error {
    kind: string;
    code: number | null;
    constructor(kind: string, code: number | null, message: string) {
      super(message);
      this.name = 'ApiError';
      this.kind = kind;
      this.code = code;
    }
  }
  return {
    ApiError,
    state: { key: 'TESTKEY' as string | null },
    dbGet: vi.fn(),
    dbSet: vi.fn(),
    loadPricing: vi.fn(),
  };
});

vi.mock('../lib/core/api', () => ({ ApiError: H.ApiError, API: { getKey: () => Promise.resolve(H.state.key) } }));
vi.mock('../lib/core/db', () => ({
  getSetting: (...a: unknown[]) => H.dbGet(...a),
  setSetting: (...a: unknown[]) => H.dbSet(...a),
}));
vi.mock('../lib/app/stocks', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../lib/app/stocks')>();
  return { ...actual, loadPricing: () => H.loadPricing() };
});

import { normalizeConfig, useStocksStore } from '../lib/stores/stocks';

const stock = (over: Partial<StockRow> = {}): StockRow => ({
  id: 1, sym: 'TSB', name: 'Torn & Shanghai Banking', passive: false, frequency: 31, requirement: 3_000_000,
  description: '$50,000,000', price: 1164.45, cap: 0, shares: 0, investors: 0, logo: null, ...over,
});

const TSB = stock();
const TCT = stock({ id: 9, sym: 'TCT', name: 'The Torn City Times', description: '$1,000,000', requirement: 100_000, price: 329.92 });
const MCS = stock({ id: 29, sym: 'MCS', name: 'Mc Smoogle Corp', description: '100 energy', frequency: 7, requirement: 350_000, price: 852.63 });
const GRN = stock({ id: 6, sym: 'GRN', name: 'Grain', description: '$4,000,000', requirement: 500_000, price: 329.00 });
const SYM = stock({ id: 16, sym: 'SYM', name: 'Symbiotic Ltd.', description: '1x Drug Pack', frequency: 7, requirement: 500_000, price: 754.21 });
const TCI = stock({ id: 2, sym: 'TCI', name: 'Torn City Investments', passive: true, description: 'a 10% bank interest bonus', frequency: 7, requirement: 1_500_000, price: 1144.32 });
const MARKET: StockRow[] = [TSB, TCI, GRN, TCT, SYM, MCS];

const BANK: BankRate[] = [
  { days: 7, rate: 37.32 }, { days: 14, rate: 37.03 }, { days: 30, rate: 44.42 }, { days: 60, rate: 42.35 }, { days: 90, rate: 48.27 },
];

const DAY = 86400;
const T0 = 1700000000;
const BARS: DailyBar[] = Array.from({ length: 60 }, (_, i) => ({ t: T0 + i * DAY, o: 100 + i, h: 101 + i, l: 99 + i, c: 100 + i }));

const HOLDINGS: UserStock[] = [
  { id: 9, shares: 100_000, increment: 1, progress: 31, frequency: 31, available: true, transactions: [{ id: 1, shares: 100_000, price: 300, timestamp: 1 }] },
  { id: 29, shares: 350_000, increment: 1, progress: 4, frequency: 7, available: false, transactions: [{ id: 2, shares: 350_000, price: 800, timestamp: 2 }] },
  { id: 2, shares: 1_500_000, increment: 1, progress: 7, frequency: 7, available: true, transactions: [{ id: 3, shares: 1_500_000, price: 1000, timestamp: 3 }] },
];

function pricingWith(pointsUnit: number | null = 33_400) {
  const drugId = getCatalog()?.allItems().find((i) => i.name === 'Drug Pack')?.id;
  const rows: Record<string, unknown> = {};
  if (drugId != null) rows[String(drugId)] = { name: 'Drug Pack', market: 4_410_000, recycle: 4_000_000 };
  return {
    pool: { schema: 2, asOf: 1, rows } as unknown as PricePool,
    pointsUnit,
    poolFresh: true,
  };
}

const origRepo = { ...stocksRepo };
const tick = () => new Promise((r) => setTimeout(r, 0));

/** 默认桩：行情 / 银行 / merits(10) / 持仓 / 钱包 / 详情(MCS) / 日线 */
function stubRepo() {
  vi.spyOn(stocksRepo, 'getMarketSnapshot').mockResolvedValue({ value: MARKET, ts: 111, fresh: true });
  vi.spyOn(stocksRepo, 'getBankRates').mockResolvedValue({ value: BANK, ts: 222, fresh: true });
  vi.spyOn(stocksRepo, 'getUserMerits').mockResolvedValue({ value: { merits: { upgrades: [{ id: 1, level: 10 }, { id: 7, level: 10 }] } }, ts: 333, fresh: true });
  vi.spyOn(stocksRepo, 'getUserStocks').mockResolvedValue({ value: HOLDINGS, ts: 444, fresh: true });
  vi.spyOn(stocksRepo, 'getUserMoney').mockResolvedValue({ value: { wallet: 800_000_000, cityBank: null }, ts: 555, fresh: true });
  vi.spyOn(stocksRepo, 'getStockDetail').mockImplementation(async (id: number) => ({
    value: {
      ...(MARKET.find((s) => s.id === id) ?? MCS),
      performance: {
        last_hour: { change: 0, changePct: 0.1, start: 850, end: 852, high: 853, low: 849 },
        last_day: { change: 0, changePct: 0.2, start: 850, end: 852, high: 856, low: 848 },
        last_week: { change: 0, changePct: 0.3, start: 840, end: 852, high: 860, low: 830 },
        last_month: { change: 0, changePct: 0.4, start: 840, end: 852, high: 860, low: 830 },
        last_year: { change: 0, changePct: 0.5, start: 800, end: 852, high: 880, low: 790 },
        all_time: { change: 0, changePct: 0.6, start: 600, end: 852, high: 880, low: 500 },
      },
      minuteHistory: [],
    } as StockDetail,
    ts: 666,
    fresh: true,
  }));
  vi.spyOn(stocksRepo, 'getDailySeries').mockResolvedValue({ value: BARS, ts: 777, fresh: true });
  vi.spyOn(stocksRepo, 'ensureDailySeries').mockResolvedValue({ ok: [], failed: [], series: {} });
}

beforeEach(() => {
  setActivePinia(createPinia());
  Object.assign(stocksRepo, origRepo);
  vi.restoreAllMocks();
  H.state.key = 'TESTKEY';
  H.dbGet.mockReset().mockResolvedValue(null);
  H.dbSet.mockReset().mockResolvedValue(1);
  H.loadPricing.mockReset().mockResolvedValue(pricingWith());
  stubRepo();
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe('normalizeConfig', () => {
  it('null / 非法 → 默认；部分字段保留并夹紧', () => {
    const d = normalizeConfig(null);
    // v2 默认：门槛「银行实时 APR 优先、手填兜底」（需求 D6）；研究页默认股 TSB = id 1（需求 D10）
    expect(d).toMatchObject({ v: 2, thresholdMode: 'bank', manualThresholdPct: 20, bankMerits: 0, hasTci: false, budget: null, researchStockId: 1 });
    expect(d.valuation.pointsUnit).toBeNull();

    const c = normalizeConfig({
      thresholdMode: 'bank', manualThresholdPct: -5, bankMerits: 99, hasTci: 1, budget: 'x', researchStockId: -2,
      valuation: { energyPer100: '2400000', nervePer50: -1, pointsUnit: 33400, itemDiscountPct: 150, manualItemValue: { 22: 5000000, 27: 'x', bad: 1 } },
    });
    expect(c.thresholdMode).toBe('bank');
    expect(c.manualThresholdPct).toBe(0);
    expect(c.bankMerits).toBe(10);
    expect(c.hasTci).toBe(false);
    expect(c.budget).toBeNull();
    expect(c.researchStockId).toBe(1); // 非法值回落默认（TSB = id 1）
    expect(c.valuation).toMatchObject({ energyPer100: 2400000, nervePer50: 0, pointsUnit: 33400, itemDiscountPct: 100 });
    expect(c.valuation.manualItemValue).toEqual({ 22: 5000000, 27: null });
  });
});

describe('init 与配置持久化', () => {
  it('读配置 → 拉行情/银行/merits（自动同步 bankMerits）→ flushConfig 写回', async () => {
    H.dbGet.mockResolvedValue({ thresholdMode: 'manual', manualThresholdPct: 25, bankMerits: 2, researchStockId: 29 });
    const s = useStocksStore();
    await s.init();
    expect(s.market.length).toBe(6);
    expect(s.bankRates.length).toBe(5);
    expect(s.meritLevel).toBe(10);
    expect(s.meritAuto).toBe(true);
    expect(s.config.bankMerits).toBe(10); // 自动读到的等级覆盖旧值
    expect(s.hurdlePct).toBe(25);
    expect(s.hurdleSource).toBe('manual');
    await s.flushConfig();
    expect(H.dbSet).toHaveBeenCalled();
    const [key, val] = H.dbSet.mock.calls[H.dbSet.mock.calls.length - 1] as [string, { bankMerits: number; manualThresholdPct: number }];
    expect(key).toBe('stocks.config');
    expect(val.bankMerits).toBe(10);
    expect(val.manualThresholdPct).toBe(25);
  });

  it('merits 拉取失败 → 保留手填银行 merit（meritAuto=false）', async () => {
    H.dbGet.mockResolvedValue({ bankMerits: 4, thresholdMode: 'bank' });
    vi.spyOn(stocksRepo, 'getUserMerits').mockRejectedValue(new H.ApiError('NO_ACCESS', 16, 'no'));
    const s = useStocksStore();
    await s.init();
    expect(s.meritAuto).toBe(false);
    expect(s.config.bankMerits).toBe(4);
    // 银行 90 天 48.27 × (1+0.05×4) = 57.924
    expect(s.hurdlePct).toBeCloseTo(57.924, 3);
    expect(s.hurdleSource).toBe('bank');
  });
});

describe('key 降级：我的持仓', () => {
  it('无 key → keyState none；NO_ACCESS（code 16）→ public；成功 → limited', async () => {
    const s = useStocksStore();
    await s.init();

    H.state.key = null;
    await s.loadHoldings(true);
    expect(s.keyState).toBe('none');
    expect(s.holdings).toEqual([]);

    H.state.key = 'PUBONLY';
    vi.spyOn(stocksRepo, 'getUserStocks').mockRejectedValue(new H.ApiError('NO_ACCESS', 16, '权限不足'));
    await s.loadHoldings(true);
    expect(s.keyState).toBe('public');
    expect(s.holdingsErr).toBe('no-access');
    expect(s.holdings).toEqual([]);

    vi.spyOn(stocksRepo, 'getUserStocks').mockResolvedValue({ value: HOLDINGS, ts: 444, fresh: true });
    await s.loadHoldings(true);
    expect(s.keyState).toBe('limited');
    expect(s.holdingRows.length).toBe(3);
    expect(s.summary.claimable.map((x) => x.sym)).toEqual(['TCT']);
    expect(s.wallet).toBeNull(); // 还没 loadMoney
    await s.loadMoney(true);
    expect(s.wallet).toBe(800_000_000);
  });
});

describe('派生视图：机会 / 全部行 / 下一步推荐', () => {
  it('持仓后 picks 按我的下一块（SYM 未持有第一块 60.98% 居首，已持有的 TCT/MCS 用第 2 块）', async () => {
    const s = useStocksStore();
    await s.init();
    await s.ensurePricing();
    s.setValuation({ energyPer100: 2_400_000 }); // 能量价在配置里（loadPricing 只管物品池与点数价）
    await s.loadHoldings(true);
    await s.loadMoney(true);
    expect(s.picks.map((p) => p.stock.sym)).toEqual(['SYM', 'GRN', 'MCS', 'TCT', 'TSB']);
    expect(s.picks[0]).toMatchObject({ from: '未持有 → 第 1 块', cost: 377_105_000, affordable: true });
    expect(s.picks[2]).toMatchObject({ from: '已持 1 块 → 第 2 块', needShares: 700_000 });
    expect(s.picks[3]).toMatchObject({ from: '已持 1 块 → 第 2 块', needShares: 200_000, affordable: true });
  });

  it('门槛默认走银行实时 APR（72.405%）；切手填 30% 档位回到 A', async () => {
    const s = useStocksStore();
    await s.init();
    await s.ensurePricing();
    // v2 默认口径：优先银行实时 APR（需求 D6 / §5.3）——不再是硬编码手填 20%
    expect(s.hurdlePct).toBeCloseTo(72.405, 3);
    expect(s.hurdleSource).toBe('bank');
    expect(s.opportunities[0]).toMatchObject({ block: 1 });
    expect(s.opportunities[0].stock.sym).toBe('SYM');
    expect(s.opportunities[0].grade).toBe('C'); // 60.98 / 72.405 = 0.84
    expect(s.opportunities.some((o) => o.grade === 'A' || o.grade === 'B')).toBe(false);

    s.setThresholdMode('manual');
    s.setManualThreshold(20);
    expect(s.hurdlePct).toBe(20);
    expect(s.hurdleSource).toBe('manual');
    expect(s.opportunities[0].grade).toBe('A'); // 60.98 / 20 = 3.05

    s.setManualThreshold(30);
    expect(s.hurdlePct).toBe(30);
    expect(s.opportunities[0].grade).toBe('A'); // 60.98 / 30 = 2.03
  });

  it('配置版本迁移：v1 出厂默认（手填 20%）自动升级为「银行」；用户改过门槛的保持原样', () => {
    // v1 出厂默认：thresholdMode=manual + 20% → 升级成 bank（需求 D6）
    expect(normalizeConfig({ v: 1, thresholdMode: 'manual', manualThresholdPct: 20 })).toMatchObject({
      v: 2, thresholdMode: 'bank', manualThresholdPct: 20,
    });
    // 用户自己填过门槛（≠ 20%）→ 尊重用户选择，不动
    expect(normalizeConfig({ v: 1, thresholdMode: 'manual', manualThresholdPct: 25 })).toMatchObject({
      thresholdMode: 'manual', manualThresholdPct: 25,
    });
    // v2 已是银行 → 不动
    expect(normalizeConfig({ v: 2, thresholdMode: 'bank', manualThresholdPct: 20 })).toMatchObject({
      v: 2, thresholdMode: 'bank',
    });
  });

  it('估值参数变更即时重算并写配置：能量价 0 → MCS 不进榜；填入后 ROI ≈ 41.9%', async () => {
    H.loadPricing.mockResolvedValue(pricingWith());
    const s = useStocksStore();
    await s.init();
    await s.ensurePricing();
    expect(s.opportunities.some((o) => o.stock.sym === 'MCS')).toBe(false);
    const mcsRow = s.allRows.find((r) => r.stock.sym === 'MCS')!;
    expect(mcsRow.grade).toBe('unvalued');

    // 固定门槛口径（默认门槛已改为银行实时 APR）：这里测的是「估值参数变更 → 即时重算」
    s.setThresholdMode('manual');
    s.setManualThreshold(20);
    s.setValuation({ energyPer100: 2_400_000 });
    const mcsOpp = s.opportunities.find((o) => o.stock.sym === 'MCS' && o.block === 1)!;
    expect(mcsOpp.roiPct).toBeCloseTo(41.93, 1);
    expect(mcsOpp.grade).toBe('A');
    await s.flushConfig();
    const last = H.dbSet.mock.calls[H.dbSet.mock.calls.length - 1][1] as { valuation: { energyPer100: number } };
    expect(last.valuation.energyPer100).toBe(2_400_000);

    // 物品折价 / 手填估值同样生效
    s.setValuation({ itemDiscountPct: 10 });
    const symOpp = s.opportunities.find((o) => o.stock.sym === 'SYM' && o.block === 1)!;
    expect(symOpp.roiPct).toBeCloseTo(60.98 * 0.9, 1);
    s.setManualItemValue(6, 47096774); // 用 GRN 当「手填估值」场景：覆盖现金？— 这里验证不对现金生效
    expect(s.opportunities.find((o) => o.stock.sym === 'GRN' && o.block === 1)!.roiPct).toBeCloseTo(28.63, 1);
  });

  it('全部 35 行：有日线才有 self；被动 grade=na；self.pctile 供排序', async () => {
    const s = useStocksStore();
    await s.init();
    await s.ensurePricing();
    s.series.TSB = BARS; // 现价 1164.45 高于 60 天收盘序列 100..159 的全部 → 分位 100%
    const row = s.allRows.find((r) => r.stock.sym === 'TSB')!;
    expect(row.self).not.toBeNull();
    expect(row.self!.pctile).toBe(100);
    expect(row.self!.label).toBe('高位');
    expect(s.allRows.find((r) => r.stock.sym === 'TCI')!.grade).toBe('na');
    expect(s.allRows.find((r) => r.stock.sym === 'TCT')!.self).toBeNull();
  });
});

describe('研究页加载与竞态', () => {
  it('loadResearch：拉详情 + 该股日线；后发先至时以最后一次为准', async () => {
    H.dbGet.mockResolvedValue({ valuation: { energyPer100: 2_400_000 } });
    const s = useStocksStore();
    await s.init();
    await s.ensurePricing();

    await s.loadResearch(29);
    expect(s.detail?.id).toBe(29);
    expect(s.series.MCS?.length).toBe(60);
    expect(s.researchView?.windows).toHaveLength(6);
    expect(s.researchView?.yield.status).toBe('ok');
    expect(s.config.researchStockId).toBe(29);

    // 竞态：29 的响应晚于 1 的响应到达 → 最终应显示 1
    let release29: (v: { value: StockDetail; ts: number; fresh: boolean }) => void = () => {};
    const slow29 = new Promise<{ value: StockDetail; ts: number; fresh: boolean }>((r) => { release29 = r; });
    const detailOf = async (id: number) => ({
      value: { ...(MARKET.find((x) => x.id === id) ?? TSB), performance: null, minuteHistory: [] } as StockDetail,
      ts: 1, fresh: true,
    });
    vi.spyOn(stocksRepo, 'getStockDetail').mockImplementation((id: number) => (id === 29 ? slow29 : detailOf(id)));
    const first = s.loadResearch(29);
    const second = s.loadResearch(1);
    await second;
    release29((await detailOf(29)));
    await first;
    expect(s.detail?.id).toBe(1);
    expect(s.researchId).toBe(1);
  });
});

describe('批量补日线 ensureSeries', () => {
  it('写入 series / 清进度；整批失败 → seriesErr', async () => {
    const s = useStocksStore();
    await s.init();
    const okSpy = vi.spyOn(stocksRepo, 'ensureDailySeries').mockImplementation(async (_syms, onProgress) => {
      onProgress?.({ done: 1, total: 2, failed: 0, current: 'TSB' });
      return { ok: ['TSB', 'SYM'], failed: [], series: { TSB: BARS, SYM: BARS } };
    });
    await s.ensureSeries();
    expect(okSpy).toHaveBeenCalled();
    expect(s.series.TSB?.length).toBe(60);
    expect(s.series.SYM?.length).toBe(60);
    expect(s.seriesProgress).toBeNull();
    expect(s.seriesErr).toBeNull();

    // 清空后模拟整批失败
    delete s.series.TSB;
    delete s.series.SYM;
    vi.spyOn(stocksRepo, 'ensureDailySeries').mockResolvedValue({ ok: [], failed: ['TSB', 'SYM'], series: {} });
    await s.ensureSeries();
    expect(s.seriesErr).toContain('失败');
    expect(s.seriesProgress).toBeNull();
  });

  it('setMarketSub("all") 触发补日线', async () => {
    const s = useStocksStore();
    await s.init();
    const spy = vi.spyOn(stocksRepo, 'ensureDailySeries').mockResolvedValue({ ok: ['TSB'], failed: [], series: { TSB: BARS } });
    s.setTab('market');
    s.setMarketSub('all');
    await tick();
    await tick();
    expect(spy).toHaveBeenCalled();
  });
});


describe('研究页：全市场列表 / 排序筛选 / 详情切换', () => {
  it('默认列表模式；按自身分位升序（无日线排尾）；筛选便宜区；切排序可翻转', async () => {
    const s = useStocksStore();
    await s.init();
    await s.ensurePricing();
    expect(s.researchMode).toBe('list');
    expect(s.researchSort).toEqual({ key: 'pctile', dir: 'asc' });
    // 无日线（self=null）全部排尾，按 id 升序
    expect(s.researchRows.every((r) => r.self == null)).toBe(true);
    expect(s.researchRows.map((r) => r.stock.id)).toEqual([1, 2, 6, 9, 16, 29]);
    // 给 TSB 一份下跌序列（收盘 2600 → 1420，现价 1164.45 仍在下方）：分位 0% + RSI 超卖 + 远离高点 → 低位
    s.series.TSB = BARS.map((b, i) => ({ ...b, c: 2600 - i * 20 }));
    const tsb = s.researchRows[0];
    expect(tsb.stock.sym).toBe('TSB');
    expect(tsb.self).not.toBeNull();
    expect(tsb.self!.pctile).toBe(0);
    expect(tsb.self!.label).toBe('低位');
    expect(tsb.self!.ddFrom250HighPct!).toBeLessThan(-50);
    expect(tsb.self!.rsi14).not.toBeNull();
    expect(tsb.self!.dev7Pct).not.toBeNull();

    s.setResearchFilter('cheap');
    expect(s.researchRows.map((r) => r.stock.sym)).toEqual(['TSB']);
    s.setResearchFilter('passive');
    expect(s.researchRows.map((r) => r.stock.sym)).toEqual(['TCI']);
    s.setResearchFilter('active');
    expect(s.researchRows.every((r) => !r.stock.passive)).toBe(true);
    s.setResearchFilter('all');

    s.setResearchSort('price');
    expect(s.researchSort).toEqual({ key: 'price', dir: 'asc' });
    expect(s.researchRows[0].stock.price).toBeLessThan(s.researchRows[1].stock.price);
    s.setResearchSort('price');
    expect(s.researchSort).toEqual({ key: 'price', dir: 'desc' });
    expect(s.researchRows[0].stock.price).toBeGreaterThan(s.researchRows[1].stock.price);
    // null（无日线）恒排尾
    s.setResearchSort('pctile');
    expect(s.researchRows[0].stock.sym).toBe('TSB');
    expect(s.researchRows[s.researchRows.length - 1].self).toBeNull();
    expect(s.researchCounts.低位).toBeGreaterThanOrEqual(1);
  });

  it('点行进入详情（拉详情 + 记 researchId）；返回列表；进研究 tab 会触发批量补日线', async () => {
    const s = useStocksStore();
    await s.init();
    await s.ensurePricing();
    const detailSpy = vi.spyOn(stocksRepo, 'getStockDetail');
    const dailySpy = vi.spyOn(stocksRepo, 'ensureDailySeries');
    s.setTab('research');
    await tick();
    await tick();
    expect(dailySpy).toHaveBeenCalled();
    expect(s.researchMode).toBe('list');

    s.openResearchDetail(16);
    expect(s.researchMode).toBe('detail');
    expect(s.researchId).toBe(16);
    await tick();
    await tick();
    expect(detailSpy).toHaveBeenCalledWith(16);
    expect(s.detail?.id).toBe(16);

    s.backResearchList();
    expect(s.researchMode).toBe('list');
    expect(s.researchId).toBe(16); // 返回列表后仍记住上次选中的股票
  });
});

describe('TCI 银行满额加成专项（配置 / 持仓自动识别 / store 派生）', () => {
  it('normalizeConfig：缺省 tci → 满额 2B / 90 天 / 10%；非法值夹紧', () => {
    const d = normalizeConfig(null);
    expect(d.tci).toEqual({ depositMode: 'max', depositManual: null, termDays: 90, bonusPct: 10 });
    const c = normalizeConfig({ tci: { depositMode: 'oilRig', depositManual: 'x', termDays: null, bonusPct: 999 } });
    expect(c.tci).toEqual({ depositMode: 'oilRig', depositManual: null, termDays: null, bonusPct: 100 });
    const m = normalizeConfig({ tci: { depositMode: 'manual', depositManual: 2500000000, termDays: -1, bonusPct: -3 } });
    expect(m.tci).toEqual({ depositMode: 'manual', depositManual: 2500000000, termDays: 90, bonusPct: 0 });
  });

  it('默认：满额 2B、90 天、merit 10；额外年化 144.81m、成本 1.71648b、ROI 8.44%', async () => {
    const s = useStocksStore();
    await s.init();
    expect(s.tciRow?.sym).toBe('TCI');
    const sc = s.tciScenario;
    expect(sc.ok).toBe(true);
    expect(sc.deposit).toBe(2_000_000_000);
    expect(sc.termDays).toBe(90);
    expect(sc.termIsBest).toBe(true);
    expect(sc.cost).toBe(1_716_480_000);
    expect(sc.extraAnnual / 144_810_000).toBeCloseTo(1, 9);
    expect(sc.roiPct).toBeCloseTo(8.4365, 3);
    expect((sc.selected?.annualWithTci ?? 0) / 1_592_910_000).toBeCloseTo(1, 9);
  });

  it('参数切换：3B / 手填 / 30 天 / 加成 20% 即时重算并写配置', async () => {
    const s = useStocksStore();
    await s.init();
    s.setTciDepositMode('oilRig');
    expect(s.tciScenario.deposit).toBe(3_000_000_000);
    expect(s.tciScenario.extraAnnual / 217_215_000).toBeCloseTo(1, 9);
    s.setTciDepositMode('manual');
    s.setTciDepositManual(1_000_000_000);
    expect(s.tciDeposit).toBe(1_000_000_000);
    expect(s.tciScenario.extraAnnual / 72_405_000).toBeCloseTo(1, 9);
    s.setTciDepositManual(null);
    expect(s.tciDeposit).toBe(2_000_000_000); // 非法回落满额
    s.setTciTermDays(30);
    expect(s.tciScenario.termDays).toBe(30);
    expect(s.tciScenario.termIsBest).toBe(false);
    s.setTciTermDays(null);
    expect(s.tciScenario.termDays).toBe(90); // 自动选有效 APR 最高
    s.setTciBonusPct(20);
    expect(s.tciScenario.extraAnnual / 289_620_000).toBeCloseTo(1, 9);
    await s.flushConfig();
    const last = H.dbSet.mock.calls[H.dbSet.mock.calls.length - 1][1] as { tci: { depositMode: string; bonusPct: number } };
    expect(last.tci).toMatchObject({ depositMode: 'manual', bonusPct: 20 });
  });

  it('实际持仓自动识别：未加载持仓用手动；加载到 TCI 已激活 → 门槛与卡片自动按含 TCI', async () => {
    const s = useStocksStore();
    await s.init();
    expect(s.hasTciActual).toBeNull();
    expect(s.effectiveHasTci).toBe(false);
    s.setThresholdMode('bank');
    expect(s.hurdlePct).toBeCloseTo(72.405, 3);

    await s.loadHoldings(true);
    expect(s.hasTciActual).toBe(true); // HOLDINGS 含 TCI 1.5M available=true
    expect(s.effectiveHasTci).toBe(true);
    expect(s.tciHolding?.stock.sym).toBe('TCI');
    expect(s.hurdlePct).toBeCloseTo(48.27 * 1.5 * 1.1, 3);
    s.setHasTci(false); // 手动关闭不覆盖实际识别
    expect(s.hurdlePct).toBeCloseTo(79.6455, 3);

    vi.spyOn(stocksRepo, 'getUserStocks').mockResolvedValue({
      value: HOLDINGS.map((h) => (h.id === 2 ? { ...h, available: false, progress: 3 } : h)), ts: 444, fresh: true,
    });
    await s.loadHoldings(true);
    expect(s.hasTciActual).toBe(false);
    expect(s.hurdlePct).toBeCloseTo(72.405, 3);
  });

  it('「我的当前定存」：有 city_bank 用本金；缺失回落满额并标 fallback', async () => {
    vi.spyOn(stocksRepo, 'getUserMoney').mockResolvedValue({
      value: { wallet: 10_000_000, cityBank: { principal: 1_500_000_000, profit: 0, durationDays: 90, aprPct: 48.14 } },
      ts: 555, fresh: true,
    });
    const s = useStocksStore();
    await s.init();
    await s.loadMoney(true);
    s.setTciDepositMode('actual');
    expect(s.tciDepositFallback).toBe(false);
    expect(s.tciDeposit).toBe(1_500_000_000);
    expect(s.tciScenario.extraAnnual / 108_607_500).toBeCloseTo(1, 8);

    vi.spyOn(stocksRepo, 'getUserMoney').mockResolvedValue({ value: { wallet: 10_000_000, cityBank: null }, ts: 556, fresh: true });
    await s.loadMoney(true);
    expect(s.tciDepositFallback).toBe(true);
    expect(s.tciDeposit).toBe(2_000_000_000);
  });
});
