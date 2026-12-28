// 股票域 · 响应解析与视图模型纯函数（技术文档 §2 / §4.7 / §5）
/* eslint-disable @typescript-eslint/no-non-null-assertion */
import { describe, expect, it } from 'vitest';
import { parseStockBonus } from '../lib/catalog';
import {
  buildAllStockRows, buildResearchView, CANDLE_BARS, classifyKind, DEFAULT_VALUATION, filterResearchRows,
  parseMarket, parseStockDetail, researchLabelCounts, researchSortValue, sortResearchRows,
} from '../lib/stocks';
import type { AllStockRow } from '../lib/stocks';
import type { DailyBar, ParsedBonus, PriceResolver, StockRow, ValuationInputs } from '../lib/stocks';

const DAY = 86400;
const T0 = 1700000000;
const bars = (closes: number[]): DailyBar[] => closes.map((c, i) => ({ t: T0 + i * DAY, o: c, h: c * 1.01, l: c * 0.99, c }));

const stock = (over: Partial<StockRow> = {}): StockRow => ({
  id: 1, sym: 'TSB', name: 'Torn & Shanghai Banking', passive: false, frequency: 31, requirement: 3_000_000,
  description: '$50,000,000', price: 1164.45, cap: 0, shares: 0, investors: 0, logo: null, ...over,
});
const parsedOf = (desc: string): ParsedBonus => classifyKind(parseStockBonus(desc));
const noResolver: PriceResolver = { itemValue: () => null };
const val = (over: Partial<ValuationInputs> = {}): ValuationInputs => ({ ...DEFAULT_VALUATION, ...over });

describe('parseMarket / parseStockDetail（官方响应）', () => {
  const apiStock = (id: number, sym: string, over: Record<string, unknown> = {}) => ({
    id, name: `${sym} Corp`, acronym: sym,
    images: { logo: `https://www.torn.com/images/v2/stock-market/logos/${sym}.svg`, full: '' },
    market: { price: 100 + id, cap: 1000, shares: 10, investors: 5 },
    bonus: { passive: false, frequency: 7, requirement: 100000, description: '1x Drug Pack' },
    ...over,
  });

  it('列表：按 id 升序、非法行丢弃、字段映射', () => {
    const rows = parseMarket({ stocks: [apiStock(16, 'SYM'), apiStock(1, 'TSB', { market: { price: '1164.45', cap: 1, shares: 2, investors: 3 } }), { id: 0 }, null] });
    expect(rows.map((r) => r.id)).toEqual([1, 16]);
    expect(rows[0]).toMatchObject({ sym: 'TSB', name: 'TSB Corp', price: 1164.45, requirement: 100000, frequency: 7, passive: false, logo: 'https://www.torn.com/images/v2/stock-market/logos/TSB.svg' });
    expect(rows[1].sym).toBe('SYM');
    expect(parseMarket(null)).toEqual([]);
    expect(parseMarket({ stocks: {} })).toEqual([]);
  });

  it('单股详情：performance 映射成 changePct；minuteHistory 过滤坏点；缺 chart → performance null', () => {
    const w = { change: 1, change_percentage: 0.5, start: 1, end: 2, high: 3, low: 0.5 };
    const detail = parseStockDetail(29, {
      stocks: {
        ...apiStock(29, 'MCS'),
        chart: {
          performance: { last_hour: w, last_day: w, last_week: w, last_month: w, last_year: w, all_time: w },
          history: [{ timestamp: 100, price: 852.5, change: 0.02 }, { timestamp: 0, price: 0 }, { timestamp: 60, price: 852.4, change: 0 }],
        },
      },
    })!;
    expect(detail.id).toBe(29);
    expect(detail.performance!.last_week.changePct).toBe(0.5);
    expect(detail.minuteHistory).toHaveLength(2);
    expect(detail.minuteHistory[0]).toEqual({ timestamp: 100, price: 852.5, change: 0.02 });

    const noChart = parseStockDetail(1, { stocks: apiStock(1, 'TSB') })!;
    expect(noChart.performance).toBeNull();
    expect(noChart.minuteHistory).toEqual([]);
    expect(parseStockDetail(1, { stocks: [] })).toBeNull();
  });
});

describe('buildAllStockRows（全部 35 只 · 自身历史估值 + 收益档）', () => {
  const tsb = stock();
  const sym = stock({ id: 16, sym: 'SYM', name: 'Symbiotic Ltd.', description: '1x Drug Pack', frequency: 7, requirement: 500_000, price: 754.21 });
  const tci = stock({ id: 2, sym: 'TCI', name: 'Torn City Investments', passive: true, description: 'a 10% bank interest bonus', frequency: 7, requirement: 1_500_000, price: 1144.32 });
  const parsed = new Map<number, ParsedBonus>([[1, parsedOf(tsb.description)], [16, parsedOf(sym.description)], [2, parsedOf(tci.description)]]);

  it('主动可估值 → 档位（TSB 16.85% / 门槛 20 → C）；未估值 → unvalued；被动 → na 且不排收益', () => {
    const rows = buildAllStockRows({ stocks: [tsb, sym, tci], parsed, valuation: val(), resolver: noResolver, thresholdPct: 20, seriesBySym: {} });
    expect(rows[0]).toMatchObject({ typeLabel: '现金', grade: 'C', self: null });
    expect(rows[1]).toMatchObject({ typeLabel: '物品', grade: 'unvalued', self: null });
    expect(rows[2]).toMatchObject({ typeLabel: '被动加成', grade: 'na', self: null });
  });

  it('有日线 → 自身历史估值（分位 / 较中位 / 标签）；估值器给价后物品档位可算', () => {
    const closes = Array.from({ length: 60 }, (_, i) => 1050 + i * 5); // 中位 1197.5 > TSB 现价 1164.45 → 现价低于自身中位
    const r: PriceResolver = { itemValue: (n) => (n === 'Drug Pack' ? 4_410_000 : null) };
    const rows = buildAllStockRows({
      stocks: [tsb, sym, tci], parsed, valuation: val(), resolver: r, thresholdPct: 20,
      seriesBySym: { TSB: bars(closes), SYM: bars(Array.from({ length: 60 }, (_, i) => 700 + i * 3)) },
    });
    const self = rows[0].self!;
    // 60 个收盘价 1050..1345：≤ 1164.45 的有 23 个 → 38.3%；中位 1197.5 → 较中位 −2.76%
    expect(self.pctile).toBeCloseTo((23 / 60) * 100, 1);
    expect(self.gapPct).toBeCloseTo((1164.45 / 1197.5 - 1) * 100, 2);
    expect(self.gapPct).toBeLessThan(0);
    expect(['低位', '偏冷', '中性', '偏热', '高位']).toContain(self.label);
    expect(rows[1].grade).toBe('A'); // SYM 60.98% / 20 → A
    expect(rows[2].self).toBeNull(); // 无日线
  });
});

describe('buildResearchView（研究页单股）', () => {
  const w = (low: number, high: number) => ({ change: 1, change_percentage: 0.5, start: low, end: high, high, low });
  const mcs = stock({ id: 29, sym: 'MCS', name: 'Mc Smoogle Corp', description: '100 energy', frequency: 7, requirement: 350_000, price: 852.63 });
  const detail = parseStockDetail(29, {
    stocks: {
      id: 29, name: 'Mc Smoogle Corp', acronym: 'MCS', images: { logo: '', full: '' },
      market: { price: 852.63, cap: 1, shares: 1, investors: 1 },
      bonus: { passive: false, frequency: 7, requirement: 350_000, description: '100 energy' },
      chart: {
        performance: {
          last_hour: w(852, 852.77), last_day: w(849.42, 856.74), last_week: w(825.52, 860.8),
          last_month: w(825.52, 860.8), last_year: w(791.72, 862.93), all_time: w(549.02, 862.93),
        },
        history: [],
      },
    },
  })!;
  const closes = Array.from({ length: 140 }, (_, i) => 700 + i * 1.1); // 末值 852.9 ≈ 现价
  const parsed = parsedOf(mcs.description);

  it('能量价已填：六窗口 6 条、指标齐全、收益视角给出目标价与结论、K 线 ≤90 根', () => {
    const v = buildResearchView({
      stock: mcs, detail, series: bars(closes), parsed, valuation: val({ energyPer100: 2_400_000 }), resolver: noResolver, thresholdPct: 20,
    });
    expect(v.windows).toHaveLength(6);
    expect(v.windows![1]).toMatchObject({ window: 'last_day', label: '1 天', low: 849.42, high: 856.74 });
    expect(v.windows![1].posPct).toBeCloseTo(43.85, 2);
    expect(v.indicators).not.toBeNull();
    expect(v.indicators!.bars).toBe(140);
    expect(v.indicators!.dev7).not.toBeNull();
    expect(v.indicators!.rsi14).not.toBeNull();
    expect(v.indicators!.verdict.label).toBeTruthy();
    expect(v.yield.status).toBe('ok');
    if (v.yield.status === 'ok') {
      expect(v.yield.roi1Pct).toBeCloseTo(41.94, 1);
      expect(v.yield.perShareAnnual).toBeCloseTo(357.55, 1);
      expect(v.yield.targetPrice).toBeCloseTo(1787.75, 1);
      expect(v.yield.gapToTargetPct).toBeCloseTo(-52.3, 0);
      expect(v.yield.cheap).toBe(true);
    }
    expect(v.candle).not.toBeNull();
    expect(v.candle!.bars.length).toBe(CANDLE_BARS);
    expect(v.candle!.sma20.length).toBe(CANDLE_BARS);
  });

  it('能量价未填 → unvalued；缺日线 → indicators / candle 为 null；被动股 → passive', () => {
    const v = buildResearchView({ stock: mcs, detail, series: null, parsed, valuation: val(), resolver: noResolver, thresholdPct: 20 });
    expect(v.windows).toHaveLength(6);
    expect(v.indicators).toBeNull();
    expect(v.candle).toBeNull();
    expect(v.yield).toEqual({ status: 'unvalued' });

    const tci = stock({ id: 2, sym: 'TCI', passive: true, description: 'a 10% bank interest bonus', frequency: 7, requirement: 1_500_000, price: 1144.32 });
    const pv = buildResearchView({ stock: tci, detail: null, series: null, parsed: parsedOf(tci.description), valuation: val(), resolver: noResolver, thresholdPct: 20 });
    expect(pv.windows).toBeNull();
    expect(pv.yield).toEqual({ status: 'passive' });
  });
});


describe('研究页列表：排序 / 筛选 / 分布计数（view.ts 纯函数）', () => {
  const selfOf = (label: '低位' | '偏冷' | '中性' | '偏热' | '高位', score: number, pctile: number, gapPct = 0): AllStockRow['self'] => ({
    pctile, gapPct, label, score, rsi14: 50, dev7Pct: 0, ddFrom250HighPct: -5,
  });
  const mkRow = (id: number, sym: string, price: number, passive: boolean, self: AllStockRow['self']): AllStockRow => ({
    stock: stock({ id, sym, price, passive, description: passive ? 'a 10% bank interest bonus' : '$1,000,000', requirement: 100_000 }),
    parsed: null, typeLabel: passive ? '被动加成' : '现金', self, grade: passive ? 'na' : 'unvalued',
  });
  const rows: AllStockRow[] = [
    mkRow(1, 'A', 500, false, selfOf('高位', 5, 90, 12)),
    mkRow(2, 'B', 100, false, selfOf('低位', -5, 5, -20)),
    mkRow(3, 'C', 300, true, selfOf('偏冷', -2, 25, -5)),
    mkRow(4, 'D', 200, false, null),
    mkRow(5, 'E', 400, false, selfOf('中性', 0, 55, 1)),
  ];

  it('researchSortValue 取对应字段；无日线 → null', () => {
    expect(researchSortValue(rows[0], 'price')).toBe(500);
    expect(researchSortValue(rows[0], 'pctile')).toBe(90);
    expect(researchSortValue(rows[0], 'gap')).toBe(12);
    expect(researchSortValue(rows[0], 'score')).toBe(5);
    expect(researchSortValue(rows[3], 'pctile')).toBeNull();
  });

  it('sortResearchRows：升降序；无日线（null）恒排尾；同值按 id 稳定', () => {
    const asc = sortResearchRows(rows, 'pctile', 'asc').map((r) => r.stock.sym);
    expect(asc).toEqual(['B', 'C', 'E', 'A', 'D']);
    const desc = sortResearchRows(rows, 'pctile', 'desc').map((r) => r.stock.sym);
    expect(desc).toEqual(['A', 'E', 'C', 'B', 'D']);
    const byPrice = sortResearchRows(rows, 'price', 'asc').map((r) => r.stock.price);
    expect(byPrice).toEqual([100, 200, 300, 400, 500]);
  });

  it('filterResearchRows：cheap = 低位或偏冷；主动 / 被动；不修改原数组', () => {
    expect(filterResearchRows(rows, 'cheap').map((r) => r.stock.sym)).toEqual(['B', 'C']);
    expect(filterResearchRows(rows, 'passive').map((r) => r.stock.sym)).toEqual(['C']);
    expect(filterResearchRows(rows, 'active').map((r) => r.stock.sym)).toEqual(['A', 'B', 'D', 'E']);
    const all = filterResearchRows(rows, 'all');
    expect(all).not.toBe(rows);
    expect(all.length).toBe(5);
  });

  it('researchLabelCounts：五档计数，无日线不计', () => {
    expect(researchLabelCounts(rows)).toEqual({ 低位: 1, 偏冷: 1, 中性: 1, 偏热: 0, 高位: 1 });
  });
});
