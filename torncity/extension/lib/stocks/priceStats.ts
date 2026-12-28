// 股票域 · 价格统计纯函数（官方 performance 六窗口 + Tornsy 日线指标 + 五信号「自身历史估值」标签）
// 口径见 docs/股票/需求文档.md §5.4 / §5.7 与 §10-2（chart.history 只有 60×60s，长历史只走 Tornsy）。
// 原则：所有函数遇空数组 / 非有限数返回 null，不把 NaN 带进 UI；统计只是历史描述，不是预测。
import type { DailyBar, PerfStat, PerfWindow, VerdictLabel } from './types';
import { PERF_WINDOWS } from './types';

const fin = (v: unknown): number | null => {
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
};

/** 官方 chart.performance → 六窗口；任一窗口缺字段/非法 → null（调用方降级） */
export function parsePerformance(raw: unknown): Record<PerfWindow, PerfStat> | null {
  if (!raw || typeof raw !== 'object') return null;
  const src = raw as Record<string, unknown>;
  const out = {} as Record<PerfWindow, PerfStat>;
  for (const w of PERF_WINDOWS) {
    const r = src[w];
    if (!r || typeof r !== 'object') return null;
    const x = r as Record<string, unknown>;
    const change = fin(x.change);
    const changePct = fin(x.change_percentage);
    const start = fin(x.start);
    const end = fin(x.end);
    const high = fin(x.high);
    const low = fin(x.low);
    if (change == null || changePct == null || start == null || end == null || high == null || low == null) return null;
    if (!(high > 0) || !(low > 0)) return null;
    out[w] = { change, changePct, start, end, high, low };
  }
  return out;
}

export interface WindowPos {
  /** 现价在区间 [low, high] 中的位置（0–100；high==low 记 50） */
  posPct: number;
  /** 距区间高点（price/high − 1，%） */
  drawdownPct: number;
  /** 距区间低点（price/low − 1，%） */
  upsidePct: number;
}

export function windowPosition(price: number, s: PerfStat | null | undefined): WindowPos | null {
  if (!s || !(price > 0) || !(s.high > 0) || !(s.low > 0)) return null;
  const pos = s.high > s.low ? ((price - s.low) / (s.high - s.low)) * 100 : 50;
  return {
    posPct: Math.max(0, Math.min(100, pos)),
    drawdownPct: (price / s.high - 1) * 100,
    upsidePct: (price / s.low - 1) * 100,
  };
}

/**
 * Tornsy 日线解析：`{ data: [[ts, o, h, l, c, total_shares?], ...] }` → DailyBar[]（升序、按 t 去重）。
 * 结构非法（data 不是数组）抛错；单行非法丢弃（不因一行坏数据整批失败）。至少 1 行有效才返回。
 */
export function parseTornsyDaily(json: unknown): DailyBar[] {
  const data = (json as { data?: unknown })?.data;
  if (!Array.isArray(data)) throw new Error('Tornsy 响应缺少 data 数组');
  const byT = new Map<number, DailyBar>();
  for (const raw of data) {
    if (!Array.isArray(raw) || raw.length < 5) continue;
    const t = fin(raw[0]);
    const o = fin(raw[1]);
    const h = fin(raw[2]);
    const l = fin(raw[3]);
    const c = fin(raw[4]);
    if (t == null || o == null || h == null || l == null || c == null) continue;
    if (!(t > 0) || !(o > 0) || !(h > 0) || !(l > 0) || !(c > 0)) continue;
    const shares = raw.length > 5 ? fin(raw[5]) : null;
    byT.set(t, shares != null && shares > 0 ? { t, o, h, l, c, shares } : { t, o, h, l, c });
  }
  return [...byT.values()].sort((a, b) => a.t - b.t);
}

/** 现价在近 window 个收盘价中的分位（≤ 现价的占比 × 100）；空序列或非法价 → null */
export function percentileRank(closes: number[], price: number, window = 250): number | null {
  if (!Array.isArray(closes) || closes.length === 0 || !(price > 0)) return null;
  const w = closes.slice(-Math.max(1, window));
  let le = 0;
  for (const c of w) if (c <= price) le++;
  return (le / w.length) * 100;
}

export interface MedianBand {
  median: number;
  p25: number;
  p75: number;
  /** 最后一个收盘价相对中位的折溢价 %（正 = 比自身中位贵） */
  gapPct: number;
  /** 参与统计的样本数 */
  n: number;
}

/** 中位带（P25 / 中位 / P75）；偶数个样本取中间两数均值 */
export function medianBand(closes: number[], window = 250): MedianBand | null {
  if (!Array.isArray(closes) || closes.length === 0) return null;
  const w = closes.slice(-Math.max(1, window)).slice().sort((a, b) => a - b);
  const n = w.length;
  const mid = n % 2 === 1 ? w[Math.floor(n / 2)] : (w[n / 2 - 1] + w[n / 2]) / 2;
  const p25 = w[Math.floor((n - 1) * 0.25)];
  const p75 = w[Math.floor((n - 1) * 0.75)];
  const last = closes[closes.length - 1];
  return { median: mid, p25, p75, gapPct: mid > 0 ? (last / mid - 1) * 100 : 0, n };
}

/** 第 i 点的 N 天平均偏离（%）：mean_{k=1..n}(close[i] / close[i−k] − 1) × 100（tornprofitchecker 同口径） */
function meanDeviationAt(closes: number[], n: number, i: number): number | null {
  if (!(n >= 1) || i < n || i >= closes.length) return null;
  const last = closes[i];
  if (!(last > 0)) return null;
  let sum = 0;
  for (let k = 1; k <= n; k++) {
    const c = closes[i - k];
    if (!(c > 0)) return null;
    sum += last / c - 1;
  }
  return (sum / n) * 100;
}

/** N 天平均偏离（%，末点）；不足 n+1 → null */
export function meanDeviation(closes: number[], n: number): number | null {
  if (!Array.isArray(closes) || closes.length === 0) return null;
  return meanDeviationAt(closes, n, closes.length - 1);
}

/** N 天平均偏离的逐点序列（回测用；与 meanDeviation 同口径，单点数据不全 → 该点 null） */
export function meanDeviationSeries(closes: number[], n: number): (number | null)[] {
  const len = Array.isArray(closes) ? closes.length : 0;
  const out: (number | null)[] = new Array(len).fill(null);
  for (let i = n; i < len; i++) out[i] = meanDeviationAt(closes, n, i);
  return out;
}

/** RSI 逐点序列（Wilder 平滑；与 rsi 同口径；不足 period+1 个点 → 全 null） */
export function rsiSeries(closes: number[], period = 14): (number | null)[] {
  const len = Array.isArray(closes) ? closes.length : 0;
  const out: (number | null)[] = new Array(len).fill(null);
  if (!(period >= 1) || len < period + 1) return out;
  let gain = 0;
  let loss = 0;
  for (let i = 1; i <= period; i++) {
    const d = closes[i] - closes[i - 1];
    if (d >= 0) gain += d;
    else loss -= d;
  }
  gain /= period;
  loss /= period;
  const val = (): number => (loss === 0 ? (gain === 0 ? 50 : 100) : 100 - 100 / (1 + gain / loss));
  out[period] = val();
  for (let i = period + 1; i < len; i++) {
    const d = closes[i] - closes[i - 1];
    gain = (gain * (period - 1) + Math.max(d, 0)) / period;
    loss = (loss * (period - 1) + Math.max(-d, 0)) / period;
    out[i] = val();
  }
  return out;
}

/** RSI（Wilder 平滑，末点）；不足 period+1 个点 → null；全平 → 50 */
export function rsi(closes: number[], period = 14): number | null {
  if (!Array.isArray(closes) || !(period >= 1) || closes.length < period + 1) return null;
  const series = rsiSeries(closes, period);
  return series[series.length - 1] ?? null;
}

/** 简单移动平均序列（同长度；不足 n 个点处为 null） */
export function smaSeries(closes: number[], n: number): (number | null)[] {
  const out: (number | null)[] = new Array(Array.isArray(closes) ? closes.length : 0).fill(null);
  if (!Array.isArray(closes) || !(n >= 1)) return out;
  let sum = 0;
  for (let i = 0; i < closes.length; i++) {
    sum += closes[i];
    if (i >= n) sum -= closes[i - n];
    if (i >= n - 1) out[i] = sum / n;
  }
  return out;
}

/** 最后一个 SMA 值；不足 n 个点 → null */
export function sma(closes: number[], n: number): number | null {
  if (!Array.isArray(closes) || !(n >= 1) || closes.length < n) return null;
  let sum = 0;
  for (let i = closes.length - n; i < closes.length; i++) sum += closes[i];
  return sum / n;
}

export interface Bollinger {
  mid: number;
  upper: number;
  lower: number;
  /** %b：0 = 下轨，100 = 上轨（带宽为 0 记 50） */
  pctB: number;
}

export function bollinger(closes: number[], n = 20, k = 2): Bollinger | null {
  if (!Array.isArray(closes) || !(n >= 2) || closes.length < n) return null;
  const w = closes.slice(-n);
  const mid = w.reduce((a, b) => a + b, 0) / n;
  let variance = 0;
  for (const c of w) variance += (c - mid) * (c - mid);
  const std = Math.sqrt(variance / n);
  const upper = mid + k * std;
  const lower = mid - k * std;
  const last = closes[closes.length - 1];
  const pctB = upper > lower ? ((last - lower) / (upper - lower)) * 100 : 50;
  return { mid, upper, lower, pctB };
}

/** 年化波动率（%）：日收益的总体标准差 × sqrt(365) × 100；样本不足 → null */
export function annualizedVolPct(closes: number[], window = 250): number | null {
  if (!Array.isArray(closes) || closes.length < 3) return null;
  const rets: number[] = [];
  const from = Math.max(1, closes.length - Math.max(1, window));
  for (let i = from; i < closes.length; i++) {
    const prev = closes[i - 1];
    if (!(prev > 0)) continue;
    rets.push(closes[i] / prev - 1);
  }
  if (rets.length < 2) return null;
  const mean = rets.reduce((a, b) => a + b, 0) / rets.length;
  const variance = rets.reduce((a, b) => a + (b - mean) * (b - mean), 0) / rets.length;
  return Math.sqrt(variance) * Math.sqrt(365) * 100;
}

/** 近 window 日最大回撤（%，≤0）：峰值起算的最大跌幅；空 → null */
export function maxDrawdownPct(closes: number[], window = 250): number | null {
  if (!Array.isArray(closes) || closes.length === 0) return null;
  const w = closes.slice(-Math.max(1, window));
  let peak = w[0];
  let mdd = 0;
  for (const c of w) {
    if (c > peak) peak = c;
    if (peak > 0) mdd = Math.min(mdd, c / peak - 1);
  }
  return mdd * 100;
}

export interface Verdict {
  label: VerdictLabel;
  /** hot − cold（−6..+6 附近）；仅作排序/展示用 */
  score: number;
  /** 命中的信号说明（逐条人话） */
  reasons: string[];
  /** 一个可用指标都没有（日线不足）→ 标签为「中性」且本字段 true */
  insufficient: boolean;
}

export interface VerdictInput {
  /** 近 1 年分位（0–100） */
  pctile: number | null;
  /** 距 250 日高点（%，≤0） */
  ddFrom250HighPct: number | null;
  rsi14: number | null;
  /** 7 天平均偏离（%） */
  dev7Pct: number | null;
  /** 布林 %b（0–100） */
  pctB: number | null;
}

/**
 * 五信号「自身历史估值」标签（需求 §5.4 / §5.7）：
 *   分位 ≥80/≤20 → ±2；距 250 日高 ≥−3%/≤−30% → ±1；RSI ≥70/≤30 → ±2、60–70/40–60 → ±1；
 *   7 天偏离 ≥+2%/≤−2% → ±1；布林 %b ≥85/≤15 → ±1；score=hot−cold；
 *   ≥4 高位 / ≥2 偏热 / ≤−4 低位 / ≤−2 偏冷 / 其余 中性。
 */
export function priceVerdict(m: VerdictInput): Verdict {
  let hot = 0;
  let cold = 0;
  const reasons: string[] = [];
  let avail = 0;

  const pctile = m.pctile;
  if (pctile != null && Number.isFinite(pctile)) {
    avail++;
    if (pctile >= 80) { hot += 2; reasons.push(`近 1 年分位 ${pctile.toFixed(0)}%（高位区）`); }
    else if (pctile <= 20) { cold += 2; reasons.push(`近 1 年分位 ${pctile.toFixed(0)}%（低位区）`); }
  }
  const dd = m.ddFrom250HighPct;
  if (dd != null && Number.isFinite(dd)) {
    avail++;
    if (dd >= -3) { hot += 1; reasons.push(`距 250 日高点仅 ${Math.abs(dd).toFixed(1)}%`); }
    else if (dd <= -30) { cold += 1; reasons.push(`距 250 日高点 ${Math.abs(dd).toFixed(1)}%`); }
  }
  const r = m.rsi14;
  if (r != null && Number.isFinite(r)) {
    avail++;
    if (r >= 70) { hot += 2; reasons.push(`RSI14 ${r.toFixed(0)}（超买）`); }
    else if (r <= 30) { cold += 2; reasons.push(`RSI14 ${r.toFixed(0)}（超卖）`); }
    else if (r >= 60) { hot += 1; reasons.push(`RSI14 ${r.toFixed(0)}（偏强）`); }
    else if (r <= 40) { cold += 1; reasons.push(`RSI14 ${r.toFixed(0)}（偏弱）`); }
  }
  const d7 = m.dev7Pct;
  if (d7 != null && Number.isFinite(d7)) {
    avail++;
    if (d7 >= 2) { hot += 1; reasons.push(`7 天偏离 +${d7.toFixed(1)}%（短期偏热）`); }
    else if (d7 <= -2) { cold += 1; reasons.push(`7 天偏离 ${d7.toFixed(1)}%（短期偏冷）`); }
  }
  const pb = m.pctB;
  if (pb != null && Number.isFinite(pb)) {
    avail++;
    if (pb >= 85) { hot += 1; reasons.push(`布林位置 ${pb.toFixed(0)}%（上轨附近）`); }
    else if (pb <= 15) { cold += 1; reasons.push(`布林位置 ${pb.toFixed(0)}%（下轨附近）`); }
  }

  const score = hot - cold;
  const label: VerdictLabel =
    score >= 4 ? '高位' : score >= 2 ? '偏热' : score <= -4 ? '低位' : score <= -2 ? '偏冷' : '中性';
  return { label, score, reasons, insufficient: avail === 0 };
}
