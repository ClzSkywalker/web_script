// 固定信息查询模块 · 股票分红文案解析与细分类（纯函数；docs/股票/技术文档.md §4.1）
import { describe, expect, it } from 'vitest';
import { parseStockBonus } from '../lib/catalog';
import { classifyKind } from '../lib/stocks';

describe('parseStockBonus（语义与经济收益原实现一致：cash / item / points / bonus）', () => {
  it('现金：$50,000,000', () => {
    expect(parseStockBonus('$50,000,000')).toMatchObject({ kind: 'cash', amount: 50000000 });
    expect(parseStockBonus(' $4,000,000 ')).toMatchObject({ kind: 'cash', amount: 4000000 });
  });

  it('物品：1x Drug Pack（大小写 x 均可，名称去空白）', () => {
    expect(parseStockBonus('1x Drug Pack')).toMatchObject({ kind: 'item', amount: 0, qty: 1, itemName: 'Drug Pack' });
    expect(parseStockBonus("1 X Lawyer's Business Card")).toMatchObject({ kind: 'item', qty: 1, itemName: "Lawyer's Business Card" });
  });

  it('点数：100 points / 1 point', () => {
    expect(parseStockBonus('100 points')).toMatchObject({ kind: 'points', amount: 100 });
    expect(parseStockBonus('1 point')).toMatchObject({ kind: 'points', amount: 1 });
  });

  it('其余落 bonus（能量 / 神经 / 快乐 / 被动加成都不在这里细分）', () => {
    for (const desc of ['100 energy', '50 nerve', '1000 happiness', 'a 10% bank interest bonus', 'Random Property', '']) {
      expect(parseStockBonus(desc).kind).toBe('bonus');
    }
    expect(parseStockBonus(null)).toMatchObject({ kind: 'bonus', amount: 0, raw: '' });
    expect(parseStockBonus(undefined).raw).toBe('');
    expect(parseStockBonus('100 energy').raw).toBe('100 energy');
  });
});

describe('classifyKind（股票域细分类：energy / nerve / happy / perk）', () => {
  it('能量 / 神经 / 快乐', () => {
    expect(classifyKind(parseStockBonus('100 energy'))).toMatchObject({ kind: 'energy', amount: 100 });
    expect(classifyKind(parseStockBonus('50 nerve'))).toMatchObject({ kind: 'nerve', amount: 50 });
    expect(classifyKind(parseStockBonus('1000 happiness'))).toMatchObject({ kind: 'happy', amount: 1000 });
  });

  it('被动加成 → perk；cash / item / points 原样透传', () => {
    expect(classifyKind(parseStockBonus('a 10% bank interest bonus')).kind).toBe('perk');
    expect(classifyKind(parseStockBonus('an Advanced firewall')).kind).toBe('perk');
    expect(classifyKind(parseStockBonus('$12,000,000'))).toMatchObject({ kind: 'cash', amount: 12000000 });
    expect(classifyKind(parseStockBonus('1x Drug Pack'))).toMatchObject({ kind: 'item', itemName: 'Drug Pack', qty: 1 });
    expect(classifyKind(parseStockBonus('100 points'))).toMatchObject({ kind: 'points', amount: 100 });
  });
});
