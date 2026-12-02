import { describe, expect, it } from 'vitest';
import { fmtPct } from '../lib/utils/format';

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
