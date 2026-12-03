// 固定信息查询模块：数据完整性与查询口径（数据源 public/data/catalog/*.json，setup.catalog.ts 已装载）
import { describe, it, expect } from 'vitest';
import { buildCatalog, catalogItemImage, catalogItemName, catalogItemSellPrice, catalogShopPrice, catalogStockName, catalogMeta, getCatalog, isCatalogReady } from '../lib/catalog';
import { itemName, placeName, stockName } from '../lib/economy/names';
import { STOCK_ITEM_BASE, stockItemId } from '../lib/economy/types';

/** 已装载的句柄（setup.catalog.ts 保证）；未装载时让测试直接失败而不是静默跳过 */
const cat = () => {
  const c = getCatalog();
  if (!c) throw new Error('固定信息表未装载：检查 tests/setup.catalog.ts');
  return c;
};

describe('固定信息表 · 装载', () => {
  it('测试环境已装载，且条目数量与官方一致', () => {
    expect(isCatalogReady()).toBe(true);
    const meta = catalogMeta() ?? cat().meta;
    // 官方 /v2/torn/items 条目数：2026-12-03 为 1514（v0.9.9 重新生成目录后含新增 1558–1562）
    expect(meta.counts.items).toBe(1514);
    expect(meta.counts.stocks).toBe(35);
    expect(meta.counts.shops).toBe(14);
    expect(meta.generatedAt).toMatch(/^\d{4}-\d{2}-\d{2}T/);
  });

  it('物品：名字 / 类型 / 官方买卖价 / 图片规则', () => {
    expect(catalogItemName(206)).toBe('Xanax');
    const hammer = cat().item(1);
    if (!hammer) throw new Error('物品 1 缺失');
    expect(hammer.name).toBe('Hammer');
    expect(hammer.type).toBe('Weapon');
    expect(hammer.category).toBe('Melee');
    expect(hammer.buyPrice).toBe(75);
    expect(hammer.sellPrice).toBe(50);
    expect(catalogItemImage(1)).toBe('https://www.torn.com/images/items/1/large.png');
    expect(catalogItemImage(206)).toBe('https://www.torn.com/images/items/206/large.png');
  });

  it('物品：不是每件都能回收（1514 里有 925 件 sellPrice 为 null）', () => {
    expect(catalogItemSellPrice(206)).toBe(825000);
    const noVendor = cat().allItems().filter((i) => i.sellPrice === null);
    expect(noVendor.length).toBe(925);   // 占位：随目录条目数同步（1514 里 925 件无官方回收价）
  });

  it('股票：名字 / 缩写 / 图片 / 分红信息', () => {
    const stock = cat().stock(1);
    if (!stock) throw new Error('股票 1 缺失');
    expect(stock.name).toBe('Torn & Shanghai Banking');
    expect(stock.acronym).toBe('TSB');
    expect(stock.logo).toContain('stock-market/logos/TSB.svg');
    expect(stock.bonus?.description).toBe('$50,000,000');
    expect(stock.bonus?.requirement).toBe(3000000);
  });

  it('商店：名字与官方价目', () => {
    expect(cat().shopName(100)).toBe("Big Al's Gun Shop");
    expect(catalogShopPrice(100, 2)).toBe(200);
    expect(catalogShopPrice(100, 9999)).toBeNull();
  });

  it('查不到 / 非法 id 一律返回 null，不猜测', () => {
    expect(catalogItemName(999999)).toBeNull();
    expect(catalogItemName(null)).toBeNull();
    expect(catalogItemName('')).toBeNull();
    expect(catalogStockName('abc')).toBeNull();
    expect(cat().item(Number.NaN)).toBeNull();
  });

  it('接受字符串 id（JSON 键形态）', () => {
    expect(catalogItemName('206')).toBe('Xanax');
    expect(catalogStockName('1')).toBe('Torn & Shanghai Banking');
  });
});

describe('经济账的 id 口径映射（names.ts 仍按点数/股票负号段解析）', () => {
  it('点数与股票落在负号段，物品走正数', () => {
    expect(itemName(-1)).toBe('点数');
    expect(itemName(stockItemId(1))).toBe('Torn & Shanghai Banking');
    expect(STOCK_ITEM_BASE).toBe(-1000);
    expect(stockName('1')).toBe('Torn & Shanghai Banking');
    expect(itemName(206)).toBe('Xanax');
  });

  it('地点：字符串原样 / 海外下标 / 城市商店 id', () => {
    expect(placeName('Jewelry Store')).toBe('Jewelry Store');
    expect(placeName(1)).toBe('Torn');
    expect(placeName(3)).toBe('Hawaii');
    expect(placeName(9)).toBe('Canada');
    expect(placeName(12)).toBe('Cayman Islands');
    expect(placeName(100)).toBe("Big Al's Gun Shop");
    expect(placeName(99999)).toBeNull();
  });
});

describe('buildCatalog · 纯构造（不依赖磁盘文件）', () => {
  const src = {
    items: { schema: 1, generatedAt: '2026-01-01T00:00:00.000Z', count: 2, items: {
      7: { name: 'Dagger', type: 'Weapon', subType: 'Piercing', category: 'Piercing', effect: null, requirement: null, tradable: true, buyPrice: 300, sellPrice: 150 },
      8: { name: 'Axe', type: 'Weapon', subType: 'Slashing', category: 'Slashing', effect: null, requirement: null, tradable: false, buyPrice: null, sellPrice: null },
    } },
    stocks: { schema: 1, generatedAt: '2026-01-01T00:00:00.000Z', count: 1, stocks: {
      3: { name: 'Example Corp', acronym: 'EX', logo: null, image: null, bonus: null },
    } },
    shops: { schema: 1, generatedAt: '2026-01-01T00:00:00.000Z', count: 1, shops: {
      5: { name: 'Test Shop', items: { 7: 300 } },
    } },
    meta: { schema: 1, generatedAt: '2026-01-01T00:00:00.000Z', sources: [], itemImageRule: 'https://example.test/{id}.png', imageOverrides: { 8: 'https://example.test/axe.png' } },
  };

  it('按规则生成图片，例外 id 用 overrides', () => {
    const cat = buildCatalog(src);
    expect(cat.itemImage(7)).toBe('https://example.test/7.png');
    expect(cat.itemImage(8)).toBe('https://example.test/axe.png');
    expect(cat.meta.counts).toEqual({ items: 2, stocks: 1, shops: 1 });
  });

  it('tradable=false 与 null 价格原样保留（不拿 0 顶替）', () => {
    const cat = buildCatalog(src);
    const axe = cat.item(8);
    if (!axe) throw new Error('物品 8 缺失');
    expect(axe.tradable).toBe(false);
    expect(axe.buyPrice).toBeNull();
    expect(axe.sellPrice).toBeNull();
  });

  it('同一份数据里物品与股票 id 互不串号', () => {
    const cat = buildCatalog(src);
    expect(cat.item(3)).toBeNull();
    expect(cat.stock(7)).toBeNull();
    expect(cat.stockName(3)).toBe('Example Corp');
    expect(cat.itemName(7)).toBe('Dagger');
  });
});
