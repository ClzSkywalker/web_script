// 物品价格池 · 解析纯函数测试（样本形态取自 2026-12-09 真 key 实测，证据见 docs/物品价格/需求文档.md §2）
import { describe, expect, it } from 'vitest';
import { bestSell, buildPoolRows, isAbroadBetter, isPoolCurrent, PRICE_POOL_SCHEMA, recycleRatio, sellOptions, type PricePoolRow, type RawItemEntry } from '../lib/itemprices/model';

const AS_OF = 1_700_000_000_000;

describe('物品价格池 · buildPoolRows', () => {
  it('Xanax 形态：黑市分店全 null → vendor 扁平价兜底（回收价不再恒缺）', () => {
    const rows = buildPoolRows([{
      id: 206, name: 'Xanax', type: 'Drug',
      value: {
        vendor: { country: 'United Kingdom', name: 'Black Market' },
        sell_price: 825000,
        market_price: 830231,
        shops: [
          { country: 'South Africa', shop: 'Black Market', sell_price: null },
          { country: 'Japan', shop: 'Black Market', sell_price: null },
          { country: 'Canada', shop: 'Black Market', sell_price: null },
          { country: 'United Kingdom', shop: 'Black Market', sell_price: null },
        ],
      },
    } as unknown as RawItemEntry], AS_OF);
    const r = rows['206'];
    expect(r.recycle).toBe(825000);
    expect(r.sellShops).toEqual([]);          // 黑市分店 sell_price 全 null → 明细为空，靠 vendor 兜底
    expect(r.recycleScope).toBe('abroad');   // vendor 指海外 → abroad
    expect(r.vendor?.country).toBe('United Kingdom');
    expect(r.vendorSell).toBe(825000);
    expect(r.tornSell).toBeNull();
    expect(r.abroadSell).toBeNull();          // 分店明细全 null，海外价只来自扁平兜底
    expect(r.market).toBe(830231);
    expect(r.name).toBe('Xanax');
    expect(r.asOf).toBe(AS_OF);
  });

  it('Type 98 形态：Torn 本地 + 海外并存 → 本地优先，海外价保留', () => {
    const rows = buildPoolRows([{
      id: 240, name: 'Type 98 Anti Tank', type: 'Weapon',
      value: {
        vendor: { country: 'Torn', name: "Big Al's Gun Shop" },
        sell_price: 17000000,
        market_price: 18206025,
        shops: [
          { country: 'Hawaii', shop: 'Arms Dealer', sell_price: 18750000 },
          { country: 'Torn', shop: "Big Al's Gun Shop", sell_price: 17000000 },
        ],
      },
    } as unknown as RawItemEntry], AS_OF);
    const r = rows['240'];
    expect(r.tornSell).toBe(17000000);
    expect(r.tornShop).toBe("Big Al's Gun Shop");
    expect(r.abroadSell).toBe(18750000);
    expect(r.abroadWhere).toBe('Hawaii · Arms Dealer');
    expect(r.sellShops).toEqual([
      { country: 'Hawaii', shop: 'Arms Dealer', sell: 18750000 },
      { country: 'Torn', shop: "Big Al's Gun Shop", sell: 17000000 },
    ]);                                        // 分店明细保留（海外回收矩阵按它逐国展开）
    expect(r.recycle).toBe(17000000);          // 本地能收 → 本地价
    expect(r.recycleScope).toBe('torn');
  });

  it('market_price=0 视为无估值；buy_price 不进池子', () => {
    const rows = buildPoolRows([{
      id: 382, name: 'Gold Plated AK-47', type: 'Weapon',
      value: {
        vendor: { country: 'UAE', name: 'Arms Dealer' },
        buy_price: 25000000000,
        sell_price: null,
        market_price: 0,
        shops: [{ country: 'UAE', shop: 'Arms Dealer', sell_price: 18750000000 }],
      },
    } as unknown as RawItemEntry], AS_OF);
    const r = rows['382'];
    expect(r.market).toBeNull();
    expect(r.recycle).toBe(18750000000);
    expect(r.recycleScope).toBe('abroad');
    expect(r.abroadWhere).toBe('UAE · Arms Dealer');
  });

  it('同档多店取最高；回收÷市场比正确', () => {
    const rows = buildPoolRows([{
      id: 1, name: 'Lemon', type: 'Other',
      value: {
        market_price: 100,
        shops: [
          { country: 'Torn', shop: 'The Town Grocers', sell_price: 40 },
          { country: 'Torn', shop: 'The City Shop', sell_price: 55 },
          { country: 'Canada', shop: 'General Store', sell_price: 80 },
          { country: 'Japan', shop: 'General Store', sell_price: 70 },
        ],
      },
    } as unknown as RawItemEntry], AS_OF);
    const r = rows['1'];
    expect(r.tornSell).toBe(55);
    expect(r.tornShop).toBe('The City Shop');
    expect(r.abroadSell).toBe(80);
    expect(r.abroadWhere).toBe('Canada · General Store');
    expect(recycleRatio(r)).toBeCloseTo(0.55);
  });

  it('无任何回收价的物品标 none；名称缺失退化为 #id', () => {
    const rows = buildPoolRows([
      { id: 900, name: 'Mystery', type: 'Other', value: { market_price: 500, shops: [] } },
      { id: 901, value: { market_price: 1 } },                        // 无 name
      { id: 0 },                                                       // 非法 id 跳过
      null,                                                            // 脏条目跳过
    ], AS_OF);
    expect(rows['900']?.recycleScope).toBe('none');
    expect(rows['900']?.recycle).toBeNull();
    expect(rows['900']?.market).toBe(500);
    expect(rows['901']?.name).toBe('#901');
    expect(rows['0']).toBeUndefined();
    expect(Object.keys(rows)).toEqual(['900', '901']);
  });

  it('items 为对象映射（历史快照形态）同样可解析', () => {
    const rows = buildPoolRows({ 435: { id: 435, name: 'Dozen White Roses', value: { market_price: 0, shops: [{ country: 'Switzerland', shop: 'General Store', sell_price: 712500000 }] } } }, AS_OF);
    expect(rows['435']?.abroadSell).toBe(712500000);
    expect(rows['435']?.market).toBeNull();
    expect(rows['435']?.recycleScope).toBe('abroad');
  });

  it('空 / 异常输入返回空池', () => {
    expect(buildPoolRows([], AS_OF)).toEqual({});
    expect(buildPoolRows(undefined, AS_OF)).toEqual({});
    expect(buildPoolRows({ items: null }, AS_OF)).toEqual({});
  });

  it('recycleRatio：缺一边返回 null', () => {
    const mkRow = (over: { recycle?: number | null; market?: number | null }): PricePoolRow => ({
      name: '', type: '', tornSell: null, tornShop: null, abroadSell: null, abroadWhere: null, sellShops: [],
      vendor: null, vendorSell: null, recycle: over.recycle ?? null, recycleScope: 'none',
      market: over.market ?? null, tradable: true, asOf: 0,
    });
    expect(recycleRatio(mkRow({ recycle: null, market: 100 }))).toBeNull();
    expect(recycleRatio(mkRow({ recycle: 50, market: null }))).toBeNull();
    expect(recycleRatio(mkRow({ recycle: 50, market: 200 }))).toBe(0.25);
  });

  it('isPoolCurrent：只认当前 schema 的池子（旧缓存无 schema → 需重拉）', () => {
    const rows = buildPoolRows([{ id: 1, name: 'Lemon', value: { shops: [{ country: 'Canada', shop: 'General Store', sell_price: 80 }] } }], AS_OF);
    expect(isPoolCurrent({ schema: PRICE_POOL_SCHEMA, asOf: AS_OF, rows })).toBe(true);
    expect(isPoolCurrent({ asOf: AS_OF, rows } as unknown as { schema: number; asOf: number; rows: Record<string, PricePoolRow> })).toBe(false);
    expect(isPoolCurrent({ schema: PRICE_POOL_SCHEMA - 1, asOf: AS_OF, rows })).toBe(false);
    expect(isPoolCurrent(null)).toBe(false);
  });
});

describe('物品价格池 · sellOptions / bestSell（展示口径：全地点最高价，2026-12-28）', () => {
  it('Type 98：Torn 本地 + 海外并存 → 按价降序两个地点，最高价在海外；池子 recycle 口径不动', () => {
    const rows = buildPoolRows([{
      id: 240, name: 'Type 98 Anti Tank', type: 'Weapon',
      value: {
        vendor: { country: 'Torn', name: "Big Al's Gun Shop" },
        sell_price: 17000000,
        market_price: 18206025,
        shops: [
          { country: 'Hawaii', shop: 'Arms Dealer', sell_price: 18750000 },
          { country: 'Torn', shop: "Big Al's Gun Shop", sell_price: 17000000 },
        ],
      },
    } as unknown as RawItemEntry], AS_OF);
    const r = rows['240'];
    const opts = sellOptions(r);
    expect(opts).toEqual([
      { country: 'Hawaii', shop: 'Arms Dealer', sell: 18750000, local: false, vendorFallback: false },
      { country: 'Torn', shop: "Big Al's Gun Shop", sell: 17000000, local: true, vendorFallback: false },
    ]);
    expect(bestSell(r)).toBe(18750000);
    expect(isAbroadBetter(opts)).toBe(true);
    expect(r.recycle).toBe(17000000);          // 估值口径（Torn 本地优先）保持不变
  });

  it('同国多店只留最高；跨国有海外时海外排前', () => {
    const rows = buildPoolRows([{
      id: 1, name: 'Lemon', type: 'Other',
      value: {
        market_price: 100,
        shops: [
          { country: 'Torn', shop: 'The Town Grocers', sell_price: 40 },
          { country: 'Torn', shop: 'The City Shop', sell_price: 55 },
          { country: 'Canada', shop: 'General Store', sell_price: 80 },
          { country: 'Japan', shop: 'General Store', sell_price: 70 },
        ],
      },
    } as unknown as RawItemEntry], AS_OF);
    const r = rows['1'];
    const opts = sellOptions(r);
    expect(opts.map((o) => [o.country, o.shop, o.sell])).toEqual([
      ['Canada', 'General Store', 80],
      ['Japan', 'General Store', 70],
      ['Torn', 'The City Shop', 55],
    ]);
    expect(bestSell(r)).toBe(80);
    expect(isAbroadBetter(opts)).toBe(true);
  });

  it('并列时本地优先；只有本地 → 不算海外更高', () => {
    const rows = buildPoolRows([{
      id: 2, name: 'Tie', type: 'Other',
      value: { shops: [
        { country: 'Canada', shop: 'General Store', sell_price: 100 },
        { country: 'Torn', shop: 'Bits n Bobs', sell_price: 100 },
      ] },
    } as unknown as RawItemEntry], AS_OF);
    const opts = sellOptions(rows['2']);
    expect(opts.map((o) => o.country)).toEqual(['Torn', 'Canada']);
    expect(isAbroadBetter(opts)).toBe(false);

    const localOnly = buildPoolRows([{
      id: 3, name: 'Local', type: 'Other',
      value: { shops: [{ country: 'Torn', shop: 'Bits n Bobs', sell_price: 50 }] },
    } as unknown as RawItemEntry], AS_OF);
    expect(sellOptions(localOnly['3'])).toEqual([
      { country: 'Torn', shop: 'Bits n Bobs', sell: 50, local: true, vendorFallback: false },
    ]);
    expect(bestSell(localOnly['3'])).toBe(50);
    expect(isAbroadBetter(sellOptions(localOnly['3']))).toBe(false);
  });

  it('Xanax 黑市：分店全 null → vendor 兜底为唯一回收点（vendorFallback）', () => {
    const rows = buildPoolRows([{
      id: 206, name: 'Xanax', type: 'Drug',
      value: {
        vendor: { country: 'United Kingdom', name: 'Black Market' },
        sell_price: 825000,
        market_price: 830231,
        shops: [{ country: 'United Kingdom', shop: 'Black Market', sell_price: null }],
      },
    } as unknown as RawItemEntry], AS_OF);
    const r = rows['206'];
    expect(sellOptions(r)).toEqual([
      { country: 'United Kingdom', shop: 'Black Market', sell: 825000, local: false, vendorFallback: true },
    ]);
    expect(bestSell(r)).toBe(825000);
    expect(isAbroadBetter(sellOptions(r))).toBe(false);
  });

  it('无任何回收价 → 空数组 / null；vendor 同国价更高时覆盖分店条目', () => {
    const rows = buildPoolRows([
      { id: 900, name: 'Mystery', type: 'Other', value: { market_price: 500, shops: [] } },
      { id: 901, name: 'VendorUp', type: 'Other', value: {
        vendor: { country: 'Canada', name: 'General Store' },
        sell_price: 120,
        shops: [{ country: 'Canada', shop: 'Other Store', sell_price: 90 }],
      } },
    ], AS_OF);
    expect(sellOptions(rows['900'])).toEqual([]);
    expect(bestSell(rows['900'])).toBeNull();
    expect(isAbroadBetter([])).toBe(false);
    expect(sellOptions(rows['901'])).toEqual([
      { country: 'Canada', shop: 'General Store', sell: 120, local: false, vendorFallback: false },
    ]);
  });
});
