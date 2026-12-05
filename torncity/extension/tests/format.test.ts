import { describe, expect, it } from 'vitest';
import { fmtClock, fmtClockSpan, fmtPct } from '../lib/utils/format';

describe('占比格式化', () => {
  it('大比例取整，小比例保留小数，不再一律显示 0%', () => {
    expect(fmtPct(1)).toBe('100%');
    expect(fmtPct(0.5)).toBe('50%');
    expect(fmtPct(0.123)).toBe('12%');
    expect(fmtPct(0.0456)).toBe('4.6%');
    expect(fmtPct(0.00456)).toBe('0.46%');
  });

  it('非零但小于 0.1% 的给出上界，别读成没有', () => {
    expect(fmtPct(0.0001)).toBe('<0.1%');
  });

  it('真的为 0 / 空值就是 0%', () => {
    expect(fmtPct(0)).toBe('0%');
    expect(fmtPct(NaN)).toBe('0%');
    expect(fmtPct(null)).toBe('0%');
  });
});

describe('时间格式化', () => {
  // 2026-12-04 06:15 UTC：东八区是 14:15，同一时刻
  const ts = Date.UTC(2026, 11, 4, 6, 15) / 1000;

  it('默认仍按 UTC 写（Torn 日志口径不变）', () => {
    expect(fmtClock(ts)).toBe('12-04 06:15');
  });

  it('给偏移就按那个时区写：东八区 +480 分钟', () => {
    expect(fmtClock(ts, 480)).toBe('12-04 14:15');
  });

  it('偏移会把日期一起带走，不只动小时', () => {
    const late = Date.UTC(2026, 11, 4, 20, 30) / 1000;      // UTC 20:30 → 东八区次日 04:30
    expect(fmtClock(late)).toBe('12-04 20:30');
    expect(fmtClock(late, 480)).toBe('12-05 04:30');
  });

  it('桌面上的一行时间跨度也跟着偏移走', () => {
    expect(fmtClockSpan(ts, ts + 3600, 2, 480)).toBe('12-04 14:15 – 12-04 15:15');
  });

  it('空值不写成 NaN', () => {
    expect(fmtClock(null)).toBe('—');
  });
});
