import { describe, expect, it } from 'vitest';
import {
  fmtClock, fmtClockAuto, fmtClockSpan,
  fmtDateTimeAuto, fmtPct, fmtTime, fmtTimeMs, fmtTimeSecMs,
} from '../lib/utils/format';
import { DEFAULT_DISPLAY_TZ, setDisplayTimezone } from '../lib/utils/timezone';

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

  it('展示时区默认北京时间（UTC+8）', () => {
    setDisplayTimezone(DEFAULT_DISPLAY_TZ);
    expect(fmtClock(ts)).toBe('12-04 14:15');
    expect(fmtClock(ts, 0)).toBe('12-04 06:15');            // 传 0 可显式取 UTC
  });

  it('偏移会把日期一起带走，不只动小时', () => {
    const late = Date.UTC(2026, 11, 4, 20, 30) / 1000;      // UTC 20:30 → 东八区次日 04:30
    expect(fmtClock(late)).toBe('12-05 04:30');
    expect(fmtClock(late, 0)).toBe('12-04 20:30');
  });

  it('桌面上的一行时间跨度也跟着展示时区走', () => {
    expect(fmtClockSpan(ts, ts + 3600, 2)).toBe('12-04 14:15 – 12-04 15:15');
  });

  it('只取时分 / 带秒的辅助函数也走同一时区', () => {
    expect(fmtTime(ts)).toBe('14:15');
    expect(fmtTimeMs(ts * 1000)).toBe('14:15');
    expect(fmtTimeSecMs(ts * 1000 + 9_000)).toBe('14:15:09');
  });

  it('Auto 版兼容秒与毫秒：同一个时刻两种单位结果一致（防 fmtClock(ts*1000) 双重乘法回归）', () => {
    expect(fmtClockAuto(ts)).toBe('12-04 14:15');
    expect(fmtClockAuto(ts * 1000)).toBe('12-04 14:15');
    expect(fmtClockAuto(ts * 1000 + 9_000)).toBe('12-04 14:15');  // 毫秒位被截断
  });

  it('需要年份的展示也走同一时区，秒/毫秒都收', () => {
    expect(fmtDateTimeAuto(ts)).toBe('2026-12-04 14:15');
    expect(fmtDateTimeAuto(ts * 1000)).toBe('2026-12-04 14:15');
  });

  it('空值不写成 NaN', () => {
    expect(fmtClock(null)).toBe('—');
  });
});
