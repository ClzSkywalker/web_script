// 股票域 · 视图模型纯函数（输入显式传入，无 IO）
// - buildAllStockRows：全部 35 只的「自身历史估值」行（自身分位 / 较自身中位 / 标签 / 收益档）
// - buildResearchView：研究页单股视图（官方六窗口位置 + 日线指标 + 五信号标签 + 收益视角 + K 线数据）
// 口径：需求 §4.2.2 / §4.4 / §5.4 / §5.7。原则：估值只跟自身历史比；收益档只给主动可估值股。
import type {
  DailyBar, GradeOrNa, ParsedBonus, PerfWindow, StockDetail, StockRow, ValuationInputs, VerdictLabel,
} from './types';
import { PERF_LABELS, PERF_WINDOWS } from './types';
import { kindLabel } from './effects';
import { annualValue } from './valuation';
import type { PriceResolver } from './valuation';
import { gradeFor } from './holdings';
import {
  annualizedVolPct, bollinger, maxDrawdownPct, meanDeviation, medianBand, percentileRank,
  priceVerdict, rsi, sma, smaSeries, windowPosition,
  type MedianBand, type Verdict,
} from './priceStats';

/**
 * 自身历史统计（列表行与研究页共用同一口径，避免两处各算一遍漂移）：
 * 分位 / 中位带 / 250 日高 / 7 日偏离 / RSI14 / 布林 %b / 五信号标签。
 */
interface SelfStats {
  pctile: number | null;
  band: MedianBand | null;
  ddFrom250HighPct: number | null;
  dev7: number | null;
  rsi14: number | null;
  pctB: number | null;
  verdict: Verdict;
}

function selfStatsOf(closes: number[], price: number): SelfStats {
  const pctile = percentileRank(closes, price, 250);
  const band = medianBand(closes, 250);
  const w250 = closes.slice(-250);
  const high250 = w250.length ? Math.max(...w250) : null;
  const dev7 = meanDeviation(closes, 7);
  const rsi14 = rsi(closes, 14);
  const bb = bollinger(closes, 20, 2);
  const pctB = bb ? bb.pctB : null;
  const ddFrom250HighPct = high250 != null && high250 > 0 ? (price / high250 - 1) * 100 : null;
  const verdict = priceVerdict({ pctile, ddFrom250HighPct, rsi14, dev7Pct: dev7, pctB });
  return { pctile, band, ddFrom250HighPct, dev7, rsi14, pctB, verdict };
}

export interface SelfHistory {
  /** 近 250 个收盘价中 ≤ 现价的比例 */
  pctile: number;
  /** 现价相对自身近 250 日中位的折溢价 %（负 = 便宜） */
  gapPct: number;
  label: VerdictLabel;
  score: number;
  /** RSI(14)（日线） */
  rsi14: number | null;
  /** 7 天平均偏离 % */
  dev7Pct: number | null;
  /** 距 250 日高点（%，≤0） */
  ddFrom250HighPct: number | null;
}

export interface AllStockRow {
  stock: StockRow;
  parsed: ParsedBonus | null;
  /** 类型中文：被动加成 / 现金 / 物品 / 点数 / 能量 / 神经 / 快乐 */
  typeLabel: string;
  /** 自身历史估值（无日线时 null） */
  self: SelfHistory | null;
  /** 收益档：主动可估值 A–D；被动 na；不可估 unvalued */
  grade: GradeOrNa;
}

/** 全部 35 只的行（默认按 self.pctile 升序由 UI 做；此函数保持输入顺序） */
export function buildAllStockRows(args: {
  stocks: StockRow[];
  parsed: Map<number, ParsedBonus>;
  valuation: ValuationInputs;
  resolver: PriceResolver;
  thresholdPct: number;
  seriesBySym: Record<string, DailyBar[] | undefined>;
}): AllStockRow[] {
  const { stocks, parsed, valuation, resolver, thresholdPct, seriesBySym } = args;
  return stocks.map((s) => {
    const b = parsed.get(s.id) ?? null;
    const annual = !s.passive && b ? annualValue(s, b, valuation, resolver) : null;
    const cost = s.requirement * s.price;
    const grade = gradeFor(s, annual, cost, thresholdPct);
    const bars = seriesBySym[s.sym];
    let self: SelfHistory | null = null;
    if (bars && bars.length >= 30) {
      const st = selfStatsOf(bars.map((x) => x.c), s.price);
      if (st.pctile != null && st.band && st.band.median > 0) {
        self = {
          pctile: st.pctile,
          gapPct: (s.price / st.band.median - 1) * 100,
          label: st.verdict.label,
          score: st.verdict.score,
          rsi14: st.rsi14,
          dev7Pct: st.dev7,
          ddFrom250HighPct: st.ddFrom250HighPct,
        };
      }
    }
    return {
      stock: s,
      parsed: b,
      typeLabel: s.passive ? '被动加成' : kindLabel(b?.kind ?? 'perk'),
      self,
      grade,
    };
  });
}

export interface WindowView {
  window: PerfWindow;
  label: string;
  low: number;
  high: number;
  posPct: number;
  drawdownPct: number;
  upsidePct: number;
  changePct: number;
}

export interface PriceIndicators {
  pctile: number | null;
  band: { median: number; p25: number; p75: number; gapPct: number; n: number } | null;
  dev7: number | null;
  dev14: number | null;
  dev30: number | null;
  rsi14: number | null;
  sma20: number | null;
  sma50: number | null;
  sma200: number | null;
  pctB: number | null;
  volPct: number | null;
  mddPct: number | null;
  /** 参与计算的日线条数 */
  bars: number;
  verdict: Verdict;
}

export type YieldView =
  | { status: 'ok'; roi1Pct: number; perShareAnnual: number; targetPrice: number; gapToTargetPct: number; cheap: boolean }
  | { status: 'unvalued' }
  | { status: 'passive' };

export interface ResearchView {
  /** 六窗口位置；接口缺 performance 时 null */
  windows: WindowView[] | null;
  /** 日线指标；日线不足时 null */
  indicators: PriceIndicators | null;
  /** 收益视角（仅主动可估值股给出结论；被动 = passive；不可估 = unvalued） */
  yield: YieldView;
  /** 日线 K 线（最近 90 根）+ 均线（与 bars 对齐） */
  candle: { bars: DailyBar[]; sma20: (number | null)[]; sma50: (number | null)[] } | null;
}

export const CANDLE_BARS = 90;

export function buildResearchView(args: {
  stock: StockRow;
  detail: StockDetail | null;
  series: DailyBar[] | null;
  parsed: ParsedBonus | null;
  valuation: ValuationInputs;
  resolver: PriceResolver;
  thresholdPct: number;
}): ResearchView {
  const { stock: s, detail, series, parsed, valuation, resolver, thresholdPct } = args;

  // A. 官方六窗口
  let windows: WindowView[] | null = null;
  if (detail?.performance) {
    const list: WindowView[] = [];
    for (const w of PERF_WINDOWS) {
      const perf = detail.performance[w];
      const pos = windowPosition(s.price, perf);
      if (!pos) continue;
      list.push({
        window: w, label: PERF_LABELS[w], low: perf.low, high: perf.high,
        posPct: pos.posPct, drawdownPct: pos.drawdownPct, upsidePct: pos.upsidePct, changePct: perf.changePct,
      });
    }
    windows = list.length ? list : null;
  }

  // B. 日线指标（260 条左右；长度不够给 null 字段）
  let indicators: PriceIndicators | null = null;
  let candle: ResearchView['candle'] = null;
  if (series && series.length >= 30) {
    const closes = series.map((b) => b.c);
    const st = selfStatsOf(closes, s.price);
    const band = st.band;
    indicators = {
      pctile: st.pctile,
      band: band ? { ...band, gapPct: band.median > 0 ? (s.price / band.median - 1) * 100 : band.gapPct } : null,
      dev7: st.dev7,
      dev14: meanDeviation(closes, 14),
      dev30: meanDeviation(closes, 30),
      rsi14: st.rsi14,
      sma20: sma(closes, 20),
      sma50: sma(closes, 50),
      sma200: sma(closes, 200),
      pctB: st.pctB,
      volPct: annualizedVolPct(closes, 250),
      mddPct: maxDrawdownPct(closes, 250),
      bars: series.length,
      verdict: st.verdict,
    };
    const s20 = smaSeries(closes, 20);
    const s50 = smaSeries(closes, 50);
    const from = Math.max(0, series.length - CANDLE_BARS);
    candle = {
      bars: series.slice(from),
      sma20: s20.slice(from),
      sma50: s50.slice(from),
    };
  }

  // C. 收益视角（只对「为收益买」的主动可估值股）
  let yieldView: YieldView;
  if (s.passive) {
    yieldView = { status: 'passive' };
  } else {
    const annual = parsed ? annualValue(s, parsed, valuation, resolver) : null;
    const cost1 = s.requirement * s.price;
    if (annual == null || !(cost1 > 0)) {
      yieldView = { status: 'unvalued' };
    } else {
      const perShareAnnual = annual / s.requirement;
      const th = thresholdPct > 0 ? thresholdPct : 0;
      const roi1Pct = (annual / cost1) * 100;
      if (th > 0) {
        const targetPrice = perShareAnnual / (th / 100);
        const gapToTargetPct = targetPrice > 0 ? (s.price / targetPrice - 1) * 100 : 0;
        yieldView = { status: 'ok', roi1Pct, perShareAnnual, targetPrice, gapToTargetPct, cheap: roi1Pct >= th };
      } else {
        // 门槛为 0：不算目标价，按 ROI>0 判便宜（界面会提示门槛异常）
        yieldView = { status: 'ok', roi1Pct, perShareAnnual, targetPrice: 0, gapToTargetPct: 0, cheap: roi1Pct > 0 };
      }
    }
  }

  return { windows, indicators, yield: yieldView, candle };
}


// ── 研究页「全市场 · 自身历史估值排行」列表：排序 / 筛选 / 分布计数（纯函数） ─────────────

export type ResearchSortKey = 'price' | 'pctile' | 'gap' | 'score' | 'rsi' | 'dev7' | 'dd';
export type ResearchFilter = 'all' | 'cheap' | 'active' | 'passive';
export type ResearchSortDir = 'asc' | 'desc';

/** 取某行用于排序的数值（无日线 → null，排序时排尾） */
export function researchSortValue(r: AllStockRow, key: ResearchSortKey): number | null {
  switch (key) {
    case 'price': return r.stock.price;
    case 'pctile': return r.self ? r.self.pctile : null;
    case 'gap': return r.self ? r.self.gapPct : null;
    case 'score': return r.self ? r.self.score : null;
    case 'rsi': return r.self ? r.self.rsi14 : null;
    case 'dev7': return r.self ? r.self.dev7Pct : null;
    case 'dd': return r.self ? r.self.ddFrom250HighPct : null;
    default: return null;
  }
}

/** 筛选：全部 / 便宜区（低位或偏冷）/ 主动 / 被动 */
export function filterResearchRows(rows: AllStockRow[], filter: ResearchFilter): AllStockRow[] {
  if (filter === 'active') return rows.filter((r) => !r.stock.passive);
  if (filter === 'passive') return rows.filter((r) => r.stock.passive);
  if (filter === 'cheap') return rows.filter((r) => r.self != null && (r.self.label === '低位' || r.self.label === '偏冷'));
  return rows.slice();
}

/** 排序：null（无日线）恒排尾；相同值按 id 升序保证稳定 */
export function sortResearchRows(rows: AllStockRow[], key: ResearchSortKey, dir: ResearchSortDir): AllStockRow[] {
  const sign = dir === 'asc' ? 1 : -1;
  return rows.slice().sort((a, b) => {
    const va = researchSortValue(a, key);
    const vb = researchSortValue(b, key);
    if (va == null && vb == null) return a.stock.id - b.stock.id;
    if (va == null) return 1;
    if (vb == null) return -1;
    return (va - vb) * sign || a.stock.id - b.stock.id;
  });
}

/** 五档分布计数（低位 / 偏冷 / 中性 / 偏热 / 高位；无日线不计） */
export function researchLabelCounts(rows: AllStockRow[]): Record<VerdictLabel, number> {
  const out: Record<VerdictLabel, number> = { 低位: 0, 偏冷: 0, 中性: 0, 偏热: 0, 高位: 0 };
  for (const r of rows) if (r.self) out[r.self.label]++;
  return out;
}
