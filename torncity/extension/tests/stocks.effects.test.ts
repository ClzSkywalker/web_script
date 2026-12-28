// 股票域 · 35 只效果策划表覆盖与一致性（docs/股票/技术文档.md §4.1）
import { describe, expect, it } from 'vitest';
import { getCatalog } from '../lib/catalog';
import { MANUAL_VALUE_STOCK_IDS, STOCK_EFFECTS, effectOf, kindLabel } from '../lib/stocks';

describe('STOCK_EFFECTS', () => {
  it('35 只 id 全覆盖、中文效果非空、与 catalog 一致', () => {
    const cat = getCatalog()?.allStocks() ?? [];
    expect(cat.length).toBe(35);
    for (const s of cat) {
      expect(STOCK_EFFECTS[s.id], `id=${s.id} ${s.acronym ?? ''}`).toBeTruthy();
      expect(STOCK_EFFECTS[s.id].cn.trim().length).toBeGreaterThan(0);
    }
    expect(Object.keys(STOCK_EFFECTS).length).toBe(35);
    expect(effectOf(27)?.note).toContain('直接进弹药');
    expect(effectOf(9999)).toBeNull();
  });

  it('三只手工估值物品（HRG / BAG / TCC）在清单里', () => {
    expect([...MANUAL_VALUE_STOCK_IDS].sort((a, b) => a - b)).toEqual([22, 27, 31]);
  });

  it('kindLabel 中文标签', () => {
    expect(kindLabel('cash')).toBe('现金');
    expect(kindLabel('energy')).toBe('能量');
    expect(kindLabel('perk')).toBe('被动加成');
  });
});
