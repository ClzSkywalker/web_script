// 固定信息查询模块：数据完整性与查询口径（数据源 public/data/catalog/*.json，setup.catalog.ts 已装载）
import { describe, it, expect } from 'vitest';
import { buildCatalog, catalogItemImage, catalogItemName, catalogItemSellPrice, catalogItemShopSell, catalogShopPrice, catalogStockName, catalogMeta, getCatalog, isCatalogReady, tornSellCoverage } from '../lib/catalog';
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

  it('物品：名字 / 类型 / 图片规则（价格断言见派生不变式，随快照时点变化）', () => {
    expect(catalogItemName(206)).toBe('Xanax');
    const hammer = cat().item(1);
    if (!hammer) throw new Error('物品 1 缺失');
    expect(hammer.name).toBe('Hammer');
    expect(hammer.type).toBe('Weapon');
    expect(hammer.category).toBe('Melee');
    expect(catalogItemImage(1)).toBe('https://www.torn.com/images/items/1/large.png');
    expect(catalogItemImage(206)).toBe('https://www.torn.com/images/items/206/large.png');
  });

  it('物品：回收价派生不变式 + 幽灵价回归锁（2026-12-08 用户实测）', () => {
    // Bottle of Moonshine：游戏内 Sell: N/A（无任何店收购），旧扁平 sell_price 却带 850000 幽灵价
    // → 目录改从官方 shops 数组派生后必须为 null（配置 A 不得把它当回收套利标的）
    expect(catalogItemSellPrice(984)).toBeNull();
    expect(catalogItemShopSell(984)).toBeNull();
    // 全表不变式：sellPrice ⇔ shopSell 且数值一致（对旧/新两代快照都成立）
    for (const i of cat().allItems()) {
      if (i.sellPrice === null) {
        expect(i.shopSell === null, `物品 ${i.id} sellPrice 为 null 时 shopSell 也应为 null`).toBe(true);
      } else {
        expect(i.shopSell, `物品 ${i.id} shopSell 溯源`).toEqual({ price: i.sellPrice, country: 'Torn', shop: expect.any(String) });
      }
    }
  });

  it('快照锚点 + 覆盖率下限（防「shops 全空也能全绿」）', () => {
    // 数值来自 2026-12-08 快照；快照重跑后价格变了就同步更新这里——这是故意钉住的回归锚点
    expect(catalogItemSellPrice(1)).toBe(50);        // Hammer
    expect(catalogItemSellPrice(731)).toBe(11_250);  // Empty Blood Bag
    expect(catalogItemSellPrice(1255)).toBe(800);    // Bone Saw
    const cov = tornSellCoverage(cat());
    expect(cov.items).toBe(1514);
    expect(cov.sellable).toBeGreaterThanOrEqual(400); // 当前 516；上游改版整表空 shops 时直接红
  });

  it('schema 3：武器/防具必须带 base_stats（生成器丢 details 时这里直接红）', () => {
    // 锁定物品模块靠这份基线算「这把比原厂强多少」（docs/锁定物品/方案.md §4.3）；
    // 生成器漏存 details 不会让别处报错，只会让管理页悄悄少一行——用覆盖率把它钉住。
    const all = cat().allItems();
    const weapons = all.filter((i) => i.type === 'Weapon');
    const armors = all.filter((i) => i.type === 'Armor');
    expect(weapons.length).toBeGreaterThan(100);
    expect(armors.length).toBeGreaterThan(50);
    expect(weapons.every((i) => i.details?.kind === 'weapon')).toBe(true);
    expect(armors.every((i) => i.details?.kind === 'armor')).toBe(true);
    // 其余类型官方 details 恒为 null（规范原文），不得被塞进假数值
    expect(all.filter((i) => i.type !== 'Weapon' && i.type !== 'Armor').every((i) => i.details === null)).toBe(true);
    // 锚点：2026-12-09 快照 AK-47 基础 56/52（探针实抓的实例值 59.25/54.78 比它高）
    const ak = cat().item(26);
    expect(ak?.details?.kind).toBe('weapon');
    expect(ak?.details?.kind === 'weapon' ? ak.details.baseStats : null).toEqual({ damage: 56, accuracy: 52, armor: 0 });
    expect(ak?.description).toContain('30-round magazine');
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
    items: { schema: 1, generatedAt: '2026-01-01T00:00:00.000Z', count: 4, items: {
      // Dagger：主城 150 / 日本 160（回收价只认主城 → 150），两家店出售（300 < 320 → 取 300）
      7: { name: 'Dagger', type: 'Weapon', subType: 'Piercing', category: 'Piercing', effect: null, requirement: null, tradable: true,
        shops: [
          { country: 'Torn', shop: 'Test Shop', buy: 300, sell: 150 },
          { country: 'Japan', shop: 'Docks', buy: 320, sell: 160 },
        ] },
      // Axe：无任何店挂靠 → 全 null
      8: { name: 'Axe', type: 'Weapon', subType: 'Slashing', category: 'Slashing', effect: null, requirement: null, tradable: false, shops: [] },
      // Moonshine 形态：店只卖不收（sell 全 null）→ 回收价必须为 null（幽灵价回归，2026-12-08）
      9: { name: 'Bootleg Bottle', type: 'Alcohol', subType: null, category: null, effect: null, requirement: null, tradable: true,
        shops: [{ country: 'Torn', shop: 'General Store', buy: 100, sell: null }] },
      // 仅海外店收购：主城卖不掉 → 回收价必须为 null（官方数据里有 20 件这种）
      10: { name: 'Bolt', type: 'Tool', subType: null, category: null, effect: null, requirement: null, tradable: true,
        shops: [{ country: 'Mexico', shop: 'Black Market', buy: null, sell: 15 }] },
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
    expect(cat.meta.counts).toEqual({ items: 4, stocks: 1, shops: 1 });
  });

  it('shops 派生：回收价只认主城 Torn（取主城最高）、买入价取各店最低、溯源对准出价的那家店', () => {
    const cat = buildCatalog(src);
    const dagger = cat.item(7);
    if (!dagger) throw new Error('物品 7 缺失');
    expect(dagger.sellPrice).toBe(150);     // 日本 160 更高，但主城卖不到，不作基准
    expect(dagger.shopSell).toEqual({ price: 150, country: 'Torn', shop: 'Test Shop' });
    expect(dagger.buyPrice).toBe(300);
  });

  it('无店收购 → 回收价 null（不得拿幽灵价顶替）；只卖不收同理', () => {
    const cat = buildCatalog(src);
    const axe = cat.item(8);
    if (!axe) throw new Error('物品 8 缺失');
    expect(axe.tradable).toBe(false);
    expect(axe.buyPrice).toBeNull();
    expect(axe.sellPrice).toBeNull();
    expect(axe.shopSell).toBeNull();
    const bootleg = cat.item(9);
    if (!bootleg) throw new Error('物品 9 缺失');
    expect(bootleg.sellPrice).toBeNull();     // 店只卖不收：旧扁平字段在这里就是幽灵价
    expect(bootleg.shopSell).toBeNull();
    expect(bootleg.buyPrice).toBe(100);
    const bolt = cat.item(10);
    if (!bolt) throw new Error('物品 10 缺失');
    expect(bolt.sellPrice).toBeNull();        // 仅海外店收购：主城卖不掉
    expect(bolt.shopSell).toBeNull();
  });

  it('同一份数据里物品与股票 id 互不串号', () => {
    const cat = buildCatalog(src);
    expect(cat.item(3)).toBeNull();
    expect(cat.stock(7)).toBeNull();
    expect(cat.stockName(3)).toBe('Example Corp');
    expect(cat.itemName(7)).toBe('Dagger');
  });
});
