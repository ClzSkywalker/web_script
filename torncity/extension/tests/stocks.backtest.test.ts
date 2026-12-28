// 股票域 · 轻量回测纯函数（技术文档 §4.6；需求 §5.6）
/* eslint-disable @typescript-eslint/no-non-null-assertion */
import { describe, expect, it } from 'vitest';
import { DEFAULT_BACKTEST_SPEC, runBacktest } from '../lib/stocks';
import type { BacktestSpec, DailyBar } from '../lib/stocks';

const DAY = 86400;
const T0 = 1700000000;
const bars = (closes: number[]): DailyBar[] => closes.map((c, i) => ({ t: T0 + i * DAY, o: c, h: c * 1.01, l: c * 0.99, c }));

/** 构造 60 天：DIP 在第 24–30 天跌 8%、随后 7 天回到 100；S1 / S2 恒为 100（无趋势的市场基准） */
function world(): Record<string, DailyBar[]> {
  const n = 60;
  const dip = new Array(n).fill(100);
  // 第 24–29 天急跌 3%→8% 后反弹回 100：dev7 为负且未来 7 天在反弹
  dip[24] = 97; dip[25] = 94; dip[26] = 92; dip[27] = 94; dip[28] = 96; dip[29] = 98;
  const flat = new Array(n).fill(100);
  return { DIP: bars(dip), S1: bars(flat), S2: bars(flat) };
}

const spec = (over: Partial<BacktestSpec> = {}): BacktestSpec => ({ ...DEFAULT_BACKTEST_SPEC, ...over });

describe('runBacktest', () => {
  const series = world();

  it('dev7 / top1 / 持有 7 天：样本数 = 可交易天数，指标在合理域内，净超额 = 平均超额 − 0.1', () => {
    const r = runBacktest(series, spec())!;
    expect(r).not.toBeNull();
    // 日期 0..59，dev7 需要 7 根历史 → i≥7；未来 7 天 → i≤52 → 46 天
    expect(r.samples).toBe(46);
    expect(r.winRatePct).toBeGreaterThan(0);
    expect(r.winRatePct).toBeLessThanOrEqual(100);
    expect(Number.isFinite(r.avgExcessPct)).toBe(true);
    expect(r.netExcessPct).toBeCloseTo(r.avgExcessPct - 0.1, 9);
    expect(r.equity.length).toBe(r.samples);
    expect(r.equity[0].t).toBe(T0 + 7 * DAY);
    expect(r.equity[r.equity.length - 1].t).toBe(T0 + 52 * DAY);
    expect(r.equity.every((e) => Number.isFinite(e.v))).toBe(true);
    expect(r.maxDrawdownPct).toBeLessThanOrEqual(0);
  });

  it('策略对急跌有反应：净值里既有正超额日（第 24–29 天抄底反弹）也有负超额日（跌前一周持有的）', () => {
    const r = runBacktest(series, spec())!;
    const steps = r.equity.map((e, i) => (i === 0 ? e.v - 1 : e.v / r.equity[i - 1].v - 1));
    expect(steps.some((x) => x > 0.005)).toBe(true);   // 反弹窗口的正超额
    expect(steps.some((x) => x < -0.005)).toBe(true);  // 急跌前 7 天买入的负超额
    expect(r.winRatePct).toBeGreaterThan(3);
    expect(r.winRatePct).toBeLessThan(50);
    expect(Number.isFinite(r.avgExcessPct)).toBe(true);
  });

  it('卖出费：0% vs 0.1% → 平均超额相同、净超额差 0.1；净值终值更低', () => {
    const a = runBacktest(series, spec({ feePct: 0 }))!;
    const b = runBacktest(series, spec({ feePct: 0.1 }))!;
    expect(a.avgExcessPct).toBeCloseTo(b.avgExcessPct, 9);
    expect(a.netExcessPct - b.netExcessPct).toBeCloseTo(0.1, 9);
    expect(b.equity[b.equity.length - 1].v).toBeLessThan(a.equity[a.equity.length - 1].v);
  });

  it('无前视：改最后 10 天价格，不影响更早交易的净值点', () => {
    const changed = world();
    changed.DIP = changed.DIP.map((b, i) => (i >= 51 ? { ...b, c: b.c * 1.5 } : b));
    changed.S1 = changed.S1.map((b, i) => (i >= 51 ? { ...b, c: b.c * 0.5 } : b));
    const a = runBacktest(series, spec())!;
    const b = runBacktest(changed, spec())!;
    // 交易日 i ≤ 43 的卖出日 ≤ 第 50 天（7 天持有期），不依赖第 51 天起被改的价格
    const cutoff = T0 + 43 * DAY;
    const preA = a.equity.filter((e) => e.t <= cutoff);
    const preB = b.equity.filter((e) => e.t <= cutoff);
    expect(preA.length).toBeGreaterThan(10);
    expect(preB.length).toBe(preA.length);
    preA.forEach((e, i) => expect(preB[i].v).toBeCloseTo(e.v, 9));
  });

  it('top3 规则同样可跑；持有期非法 / 样本不足 → null', () => {
    expect(runBacktest(series, spec({ rule: 'top3' }))!.samples).toBe(46);
    expect(runBacktest(series, spec({ holdDays: 0 }))).toBeNull();
    // 只有 40 天 → 最多 26 个交易日样本 < 30 → null
    const short: Record<string, DailyBar[]> = { A: bars(new Array(40).fill(100)), B: bars(new Array(40).fill(100)), C: bars(new Array(40).fill(100)) };
    expect(runBacktest(short, spec())).toBeNull();
  });

  it('rsi 信号：无 RSI<30 的日子不出样本（极端下跌数据不足 30 → null）', () => {
    const r = runBacktest(series, spec({ signal: 'rsi' }));
    expect(r).toBeNull();
  });

  it('单只股票 → null（不足 2 只）', () => {
    expect(runBacktest({ DIP: series.DIP }, spec())).toBeNull();
  });
});
