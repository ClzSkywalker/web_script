// 股票域 · 轻量回测（纯函数，本地日线缓存上现算；口径见 docs/股票/需求文档.md §5.6）
// 规则模板：信号（7/14/30 天平均偏离 / RSI14<30）× 选股（每日最超跌 1 只 / 前 3 只等权）× 持有 n 天，扣 0.1% 卖出费。
// 超额 = 策略当日所选股票的平均未来 n 日收益 − 当日全市场等权未来 n 日收益。
// 刻意保留的局限：重叠窗口、不含盘中与滑点、不含分红、不能做空、历史统计不是预测。
import type { DailyBar } from './types';
import { meanDeviationSeries, rsiSeries } from './priceStats';

export type BacktestSignal = 'dev7' | 'dev14' | 'dev30' | 'rsi';
export type BacktestRule = 'top1' | 'top3';

export interface BacktestSpec {
  signal: BacktestSignal;
  rule: BacktestRule;
  /** 持有期（交易日） */
  holdDays: number;
  /** 卖出费（%，默认 0.1） */
  feePct: number;
}

export interface BacktestResult {
  /** 交易日样本数（有选股的天数） */
  samples: number;
  /** 胜率（超额 > 0 的占比，%） */
  winRatePct: number;
  /** 平均超额（%，未扣费） */
  avgExcessPct: number;
  /** 扣费后平均超额（%） */
  netExcessPct: number;
  /** 净值曲线峰值最大回撤（%，≤0） */
  maxDrawdownPct: number;
  /** 净值曲线（逐日等权累计，起点 1） */
  equity: { t: number; v: number }[];
}

export const DEFAULT_BACKTEST_SPEC: BacktestSpec = { signal: 'dev7', rule: 'top1', holdDays: 7, feePct: 0.1 };
const MIN_SAMPLES = 30;

interface SymData {
  sym: string;
  closes: number[];
  byT: Map<number, number>;
  dev: Record<string, (number | null)[]>;
  rsi: (number | null)[];
}

/**
 * 运行回测；数据不足（< 30 个交易日样本 / 无有效持有期）返回 null。
 * 选股：dev* 信号按偏离度升序（最超跌在前）；rsi 信号在 RSI14 < 30 的股票里按 RSI 升序。
 */
export function runBacktest(series: Record<string, DailyBar[]>, spec: BacktestSpec): BacktestResult | null {
  const hold = Math.floor(spec.holdDays);
  const fee = Math.max(0, Number.isFinite(spec.feePct) ? spec.feePct : 0) / 100;
  if (!(hold >= 1)) return null;

  const syms: SymData[] = [];
  const dateSet = new Set<number>();
  for (const [sym, bars] of Object.entries(series)) {
    if (!Array.isArray(bars) || bars.length < 35) continue;
    const sorted = bars.filter((b) => b && b.t > 0 && b.c > 0).slice().sort((a, b) => a.t - b.t);
    if (sorted.length < 35) continue;
    const closes = sorted.map((b) => b.c);
    const byT = new Map<number, number>();
    sorted.forEach((b, i) => { byT.set(b.t, i); dateSet.add(b.t); });
    syms.push({
      sym,
      closes,
      byT,
      dev: { dev7: meanDeviationSeries(closes, 7), dev14: meanDeviationSeries(closes, 14), dev30: meanDeviationSeries(closes, 30) },
      rsi: rsiSeries(closes, 14),
    });
  }
  if (syms.length < 2) return null;
  const dates = [...dateSet].sort((a, b) => a - b);
  if (dates.length <= hold + 20) return null;

  const excesses: number[] = [];
  const equity: { t: number; v: number }[] = [];
  let v = 1;

  for (let i = 0; i + hold < dates.length; i++) {
    const d = dates[i];
    const dFuture = dates[i + hold];
    const fwd: { sym: string; ret: number }[] = [];
    for (const sd of syms) {
      const p = sd.byT.get(d);
      const p2 = sd.byT.get(dFuture);
      if (p == null || p2 == null) continue;
      fwd.push({ sym: sd.sym, ret: sd.closes[p2] / sd.closes[p] - 1 });
    }
    if (fwd.length < 3) continue;
    const market = fwd.reduce((a, b) => a + b.ret, 0) / fwd.length;
    const fwdMap = new Map(fwd.map((f) => [f.sym, f.ret] as const));

    const cands: { sym: string; key: number }[] = [];
    for (const sd of syms) {
      const p = sd.byT.get(d);
      if (p == null || !fwdMap.has(sd.sym)) continue;
      if (spec.signal === 'rsi') {
        const r = sd.rsi[p];
        if (r == null || !(r < 30)) continue;
        cands.push({ sym: sd.sym, key: r });
      } else {
        const dv = sd.dev[spec.signal][p];
        if (dv == null) continue;
        cands.push({ sym: sd.sym, key: dv });
      }
    }
    if (!cands.length) continue;
    cands.sort((a, b) => a.key - b.key || (a.sym < b.sym ? -1 : 1));
    const picked = spec.rule === 'top3' ? cands.slice(0, 3) : cands.slice(0, 1);
    const strat = picked.reduce((a, c) => a + (fwdMap.get(c.sym) ?? 0), 0) / picked.length;
    const ex = strat - market;
    excesses.push(ex);
    v *= 1 + (ex - fee);
    equity.push({ t: d, v });
  }

  if (excesses.length < MIN_SAMPLES) return null;
  const avg = excesses.reduce((a, b) => a + b, 0) / excesses.length;
  const wins = excesses.filter((x) => x > 0).length;
  let peak = 1;
  let mdd = 0;
  for (const e of equity) {
    if (e.v > peak) peak = e.v;
    if (peak > 0) mdd = Math.min(mdd, e.v / peak - 1);
  }
  return {
    samples: excesses.length,
    winRatePct: (wins / excesses.length) * 100,
    avgExcessPct: avg * 100,
    netExcessPct: avg * 100 - fee * 100,
    maxDrawdownPct: mdd * 100,
    equity,
  };
}
