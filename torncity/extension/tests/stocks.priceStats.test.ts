// 股票域 · 价格统计纯函数（技术文档 §4.5；需求 §5.4 / §5.7）
/* eslint-disable @typescript-eslint/no-non-null-assertion */
import { describe, expect, it } from 'vitest';
import {
  annualizedVolPct, bollinger, maxDrawdownPct, meanDeviation, medianBand, parsePerformance, parseTornsyDaily,
  percentileRank, priceVerdict, rsi, sma, smaSeries, windowPosition,
} from '../lib/stocks';
import type { PerfStat } from '../lib/stocks';

const perf = (over: Partial<PerfStat> = {}): PerfStat => ({
  change: 0, changePct: 0, start: 100, end: 100, high: 110, low: 90, ...over,
});

describe('parsePerformance（官方 chart.performance 六窗口）', () => {
  const raw = () => ({
    last_hour: { change: 0.58, change_percentage: 0.07, start: 852, end: 852.58, high: 852.77, low: 852 },
    last_day: { change: -3.52, change_percentage: -0.41, start: 856.1, end: 852.58, high: 856.74, low: 849.42 },
    last_week: { change: 25.07, change_percentage: 3.03, start: 827.51, end: 852.58, high: 860.8, low: 825.52 },
    last_month: { change: 12.32, change_percentage: 1.47, start: 840.26, end: 852.58, high: 860.8, low: 825.52 },
    last_year: { change: 54.95, change_percentage: 6.89, start: 797.63, end: 852.58, high: 862.93, low: 791.72 },
    all_time: { change: 239.15, change_percentage: 38.99, start: 613.43, end: 852.58, high: 862.93, low: 549.02 },
  });

  it('六窗口齐全时映射 change_percentage → changePct', () => {
    const p = parsePerformance(raw())!;
    expect(p.last_day).toEqual({ change: -3.52, changePct: -0.41, start: 856.1, end: 852.58, high: 856.74, low: 849.42 });
    expect(Object.keys(p)).toHaveLength(6);
  });

  it('任一窗口缺失 / 非数 / 高低非正 → null（调用方降级）', () => {
    const miss = raw() as Record<string, unknown>;
    delete miss.last_year;
    expect(parsePerformance(miss)).toBeNull();
    const bad = raw();
    bad.last_week.high = 0;
    expect(parsePerformance(bad)).toBeNull();
    expect(parsePerformance(null)).toBeNull();
  });
});

describe('windowPosition', () => {
  it('区间位置 / 距高点 / 距低点', () => {
    const p = windowPosition(852.58, perf({ high: 856.74, low: 849.42 }))!;
    expect(p.posPct).toBeCloseTo(43.17, 2);
    expect(p.drawdownPct).toBeCloseTo(-0.4856, 3);
    expect(p.upsidePct).toBeCloseTo(0.3721, 3);
  });
  it('high == low 记 50%；非法价 → null', () => {
    expect(windowPosition(100, perf({ high: 100, low: 100 }))!.posPct).toBe(50);
    expect(windowPosition(0, perf())).toBeNull();
    expect(windowPosition(100, null)).toBeNull();
  });
});

describe('parseTornsyDaily', () => {
  it('解析 [ts,o,h,l,c,shares?]、丢弃坏行、按 t 升序去重', () => {
    const bars = parseTornsyDaily({
      data: [
        [1798329600, '328.98', '329.56', '328.98', '329.37', 29566596875],
        [1798243200, '331.46', '331.47', '328.63', '329.03'],
        [1798243200, '330', '331', '329', '329.5'], // 重复 ts：后者覆盖
        ['x', 1, 2, 3, 4],
        [1798156800, 1, 2, 3], // 长度不足
        [1798070400, '334.69', '335.60', '332.82', '-1'], // 非法价
      ],
    });
    expect(bars.map((b) => b.t)).toEqual([1798243200, 1798329600]);
    expect(bars[0]).toEqual({ t: 1798243200, o: 330, h: 331, l: 329, c: 329.5 });
    expect(bars[1].shares).toBe(29566596875);
    expect(bars[0].shares).toBeUndefined();
  });
  it('data 非数组 → 抛错', () => {
    expect(() => parseTornsyDaily({})).toThrow();
    expect(() => parseTornsyDaily(null)).toThrow();
  });
});

describe('分位 / 中位带 / 偏离', () => {
  it('percentileRank：≤ 现价占比', () => {
    expect(percentileRank([1, 2, 3, 4, 5], 3.5, 250)).toBe(60);
    expect(percentileRank([1, 2, 3, 4, 5], 3, 250)).toBe(60);
    expect(percentileRank([1, 2, 3, 4, 5], 0.5)).toBe(0);
    expect(percentileRank([], 3)).toBeNull();
    expect(percentileRank([1, 2], 0)).toBeNull();
  });

  it('medianBand：偶数取中位两数均值；P25/P75 取索引 floor((n-1)*p)；gap 相对最后收盘', () => {
    const b = medianBand([1, 2, 3, 4], 250)!;
    expect(b.median).toBe(2.5);
    expect(b.p25).toBe(1);
    expect(b.p75).toBe(3);
    expect(b.gapPct).toBeCloseTo(60, 6); // (4 / 2.5 − 1) × 100
    expect(b.n).toBe(4);
    expect(medianBand([])).toBeNull();
  });

  it('meanDeviation：n 不够 → null；样例 14.545%', () => {
    expect(meanDeviation([100, 110, 120], 2)!).toBeCloseTo(14.5455, 3);
    expect(meanDeviation([100, 110], 2)).toBeNull();
    expect(meanDeviation([100, 110, 120], 0)).toBeNull();
  });
});

describe('RSI（Wilder）', () => {
  it('经典 14 期样例 → 70.46', () => {
    const closes = [44.34, 44.09, 44.15, 43.61, 44.33, 44.83, 45.10, 45.42, 45.84, 46.08, 45.89, 46.03, 45.61, 46.28, 46.28];
    expect(rsi(closes, 14)!).toBeCloseTo(70.464, 2);
  });
  it('单边上涨 → 100；单边下跌 → 0；全平 → 50；样本不足 → null', () => {
    const up = Array.from({ length: 20 }, (_, i) => 100 + i);
    const down = Array.from({ length: 20 }, (_, i) => 120 - i);
    expect(rsi(up, 14)).toBe(100);
    expect(rsi(down, 14)).toBe(0);
    expect(rsi(new Array(20).fill(100), 14)).toBe(50);
    expect(rsi([1, 2, 3], 14)).toBeNull();
  });
});

describe('SMA / 布林带 / 波动 / 回撤', () => {
  it('sma 与 smaSeries', () => {
    expect(sma([1, 2, 3, 4, 5], 3)).toBe(4);
    expect(sma([1, 2], 3)).toBeNull();
    expect(smaSeries([1, 2, 3, 4, 5], 3)).toEqual([null, null, 2, 3, 4]);
  });

  it('bollinger：全平 → 带宽 0、%b 50；1..20 样例', () => {
    const flat = bollinger(new Array(20).fill(10), 20, 2)!;
    expect(flat).toEqual({ mid: 10, upper: 10, lower: 10, pctB: 50 });
    const rising = bollinger(Array.from({ length: 20 }, (_, i) => i + 1), 20, 2)!;
    expect(rising.mid).toBeCloseTo(10.5, 6);
    expect(rising.upper).toBeCloseTo(22.03256, 4);
    expect(rising.pctB).toBeCloseTo(91.1877, 3);
    expect(bollinger([1, 2, 3], 20)).toBeNull();
  });

  it('annualizedVolPct：恒定 → 0；样本不足 → null', () => {
    expect(annualizedVolPct([100, 100, 100, 100, 100], 250)).toBe(0);
    expect(annualizedVolPct([100, 101], 250)).toBeNull();
    const v = annualizedVolPct([100, 110, 100, 110, 100, 110], 250)!;
    expect(v).toBeGreaterThan(0);
    expect(Number.isFinite(v)).toBe(true);
  });

  it('maxDrawdownPct：120 → 90 为 −25%', () => {
    expect(maxDrawdownPct([100, 120, 90, 110], 250)!).toBeCloseTo(-25, 6);
    expect(maxDrawdownPct([100, 120, 90, 110], 2)!).toBeCloseTo(0, 6);
    expect(maxDrawdownPct([], 250)).toBeNull();
  });
});

describe('priceVerdict：五信号「自身历史估值」标签', () => {
  it('极端高位 → 高位（score 7，五条依据齐全）', () => {
    const v = priceVerdict({ pctile: 90, ddFrom250HighPct: -1, rsi14: 75, dev7Pct: 2.5, pctB: 90 });
    expect(v).toMatchObject({ label: '高位', score: 7, insufficient: false });
    expect(v.reasons.length).toBe(5);
  });

  it('极端低位 → 低位（score −7）', () => {
    const v = priceVerdict({ pctile: 10, ddFrom250HighPct: -40, rsi14: 25, dev7Pct: -3, pctB: 10 });
    expect(v).toMatchObject({ label: '低位', score: -7, insufficient: false });
    expect(v.reasons.length).toBe(5);
  });

  it('全部中性 → 中性（0 分、无依据）', () => {
    const v = priceVerdict({ pctile: 50, ddFrom250HighPct: -10, rsi14: 50, dev7Pct: 0, pctB: 50 });
    expect(v).toMatchObject({ label: '中性', score: 0 });
    expect(v.reasons).toEqual([]);
  });

  it('边界：分位 80 / 距高 −3% / RSI 60 / 偏离 +2 / 布林 85 → 高位（+6）', () => {
    const v = priceVerdict({ pctile: 80, ddFrom250HighPct: -3, rsi14: 60, dev7Pct: 2, pctB: 85 });
    expect(v).toMatchObject({ label: '高位', score: 6 });
  });

  it('偏冷 / 偏热 分档（≥2 / ≤−2）', () => {
    expect(priceVerdict({ pctile: 50, ddFrom250HighPct: -10, rsi14: 62, dev7Pct: 2, pctB: 50 })).toMatchObject({ label: '偏热', score: 2 });
    expect(priceVerdict({ pctile: 50, ddFrom250HighPct: -10, rsi14: 38, dev7Pct: -2, pctB: 50 })).toMatchObject({ label: '偏冷', score: -2 });
  });

  it('全部缺失 → 中性 + insufficient', () => {
    const v = priceVerdict({ pctile: null, ddFrom250HighPct: null, rsi14: null, dev7Pct: null, pctB: null });
    expect(v).toMatchObject({ label: '中性', score: 0, insufficient: true, reasons: [] });
  });
});
