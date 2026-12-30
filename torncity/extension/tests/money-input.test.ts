// 金额输入框解析纯函数（2026-12-30 从 MoneyInput.vue 抽到 lib/utils/money.ts，补 Node 单测）
import { describe, expect, it } from 'vitest';
import { fmtMoneyInput, parseMoneyInput } from '../lib/utils/money';

describe('parseMoneyInput / fmtMoneyInput', () => {
  it('纯数字与千分位、$ 前缀、空格', () => {
    expect(parseMoneyInput('40000')).toBe(40_000);
    expect(parseMoneyInput('40,000')).toBe(40_000);
    expect(parseMoneyInput(' $40,000 ')).toBe(40_000);
    expect(parseMoneyInput('40 000')).toBe(40_000);
  });

  it('k / w / 万 / m 简写', () => {
    expect(parseMoneyInput('40k')).toBe(40_000);
    expect(parseMoneyInput('4万')).toBe(40_000);
    expect(parseMoneyInput('4w')).toBe(40_000);
    expect(parseMoneyInput('0.5m')).toBe(500_000);
    expect(parseMoneyInput('1.5K')).toBe(1_500);
  });

  it('空 / 非法 / 负值 / 0 → 0', () => {
    expect(parseMoneyInput('')).toBe(0);
    expect(parseMoneyInput('   ')).toBe(0);
    expect(parseMoneyInput('abc')).toBe(0);
    expect(parseMoneyInput('-100')).toBe(0);
    expect(parseMoneyInput('0')).toBe(0);
    expect(parseMoneyInput('k')).toBe(0);
  });

  it('fmtMoneyInput：0 显示空，正数千分位', () => {
    expect(fmtMoneyInput(0)).toBe('');
    expect(fmtMoneyInput(40_000)).toBe('40,000');
    expect(fmtMoneyInput(1_234_567)).toBe('1,234,567');
  });
});
