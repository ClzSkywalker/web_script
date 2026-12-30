// 扫货域 · 特殊价值过滤规则文案（specialRuleText）：通知与扫货页共用单一实现（2026-12-30 检视 🟡 DRY）
import { describe, expect, it } from 'vitest';
import { specialRuleText } from '../lib/deals';

describe('specialRuleText', () => {
  it('空规则 → 空串；priceBelow → 价格 < 目标价', () => {
    expect(specialRuleText(null)).toBe('');
    expect(specialRuleText(undefined)).toBe('');
    expect(specialRuleText({ mode: 'priceBelow', value: 7000 })).toBe('价格 < $7,000');
  });

  it('discountVsBase：带回收价基准与地点（国家中文名 · 店名）', () => {
    expect(specialRuleText({ mode: 'discountVsBase', value: 40000 }, { base: 825000, country: 'United Kingdom', shop: 'Black Market' }))
      .toBe('比回收价基准 $825,000（英国 · Black Market） 低 ≥ $40,000');
    expect(specialRuleText({ mode: 'discountVsBase', value: 40000 }, { base: 825000, country: 'United Kingdom', shop: null }))
      .toBe('比回收价基准 $825,000（英国） 低 ≥ $40,000');
    expect(specialRuleText({ mode: 'discountVsBase', value: 40000 }, { base: 825000 }))
      .toBe('比回收价基准 $825,000 低 ≥ $40,000');
  });

  it('discountVsBase：基准缺失 → 基准待补（不拿 $0 冒充）', () => {
    expect(specialRuleText({ mode: 'discountVsBase', value: 40000 })).toBe('比基准低 ≥ $40,000（基准待补）');
    expect(specialRuleText({ mode: 'discountVsBase', value: 40000 }, { base: null })).toBe('比基准低 ≥ $40,000（基准待补）');
  });
});
