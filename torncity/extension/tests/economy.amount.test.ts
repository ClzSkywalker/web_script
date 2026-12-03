// 金额求和口径（lib/economy/amount.ts）：合并 parse / classify 两份 deepSum 后的回归锁
// 背景：两份实现曾语义不同（2026-12-03 审核 B4）——两份实现曾语义不同，同一笔赌场账单金额不一致。
import { describe, expect, it } from 'vitest';
import { sumNumeric } from '../lib/economy/amount';

describe('金额求和', () => {
  it('数字 / 数字字符串都认（字符串金额曾一律算 0）', () => {
    expect(sumNumeric(50000)).toBe(50000);
    expect(sumNumeric('50000')).toBe(50000);
    expect(sumNumeric(' 1,200 ')).toBe(0); // 带千分位的不猜，宁可 0 也不瞎解释
    expect(sumNumeric('abc')).toBe(0);
    expect(sumNumeric(null)).toBe(0);
  });

  it('赌场逐注数组按层求和（craps winnings 形态）', () => {
    expect(sumNumeric([{ dontPass_13: 20000 }, { passLine: 5000 }])).toBe(25000);
    expect(sumNumeric({ winnings: [{ a: 100 }, { b: 200 }], losses: [{ c: 50 }] })).toBe(350);
  });

  it('默认只累加正数；allowNegative 时负数也计入（明细口径）', () => {
    expect(sumNumeric([100, -40])).toBe(100);
    expect(sumNumeric([100, -40], { allowNegative: true })).toBe(60);
  });

  it('超过 3 层的嵌套不再深入（防御异常响应）', () => {
    const deep = { a: { b: { c: { d: { e: 999 } } } } };
    expect(sumNumeric(deep)).toBe(0);
  });
});
