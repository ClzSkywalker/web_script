// 海外回收浮窗 · 「只看我的库存」纯函数单测
// 口径见 docs/飞花/技术文档.md §9：回收价与市场估值是两个独立字段，不互为兜底。
import { describe, expect, it } from 'vitest';
import { buildPoolRows } from '../lib/itemprices/model';
import {
  attachOwned, onlyOwned, ownedByItem, parseInventory, summarizeOwned,
  panelView, sortRecycleRows,
  type InvItem, type OwnedRecycleRow, type RecycleSortKey,
} from '../lib/recycle';
import { buildRecycleRows } from '../lib/recycle/model';

const AS_OF = 1_700_000_000_000;

const POOL = {
  schema: 2,
  asOf: AS_OF,
  rows: buildPoolRows([
    {
      id: 240, name: 'Type 98 Anti Tank', type: 'Weapon',
      value: {
        sell_price: 17000000, market_price: 18206025,
        shops: [
          { country: 'Hawaii', shop: 'Arms Dealer', sell_price: 18750000 },
          { country: 'Torn', shop: "Big Al's Gun Shop", sell_price: 17000000 },
        ],
      },
    },
    {
      id: 435, name: 'Dozen White Roses', type: 'Flower',
      value: { market_price: 0, shops: [{ country: 'Switzerland', shop: 'General Store', sell_price: 712500000 }] },
    },
    {
      id: 100, name: 'Lemon', type: 'Other',
      value: { market_price: 1000, shops: [{ country: 'Mexico', shop: 'General Store', sell_price: 1500 }] },
    },
    {
      // 只在 Torn 本地收：任何海外国家都不出行
      id: 1, name: 'Hammer', type: 'Weapon',
      value: { market_price: 100, shops: [{ country: 'Torn', shop: 'Big Al', sell_price: 50 }] },
    },
  ] as unknown[], AS_OF),
};

const mkItem = (over: Partial<InvItem>): InvItem =>
  ({ id: 1, name: 'Item', amount: 1, equipped: false, factionOwned: false, ...over });

describe('浮窗库存 · parseInventory', () => {
  it('兼容 { inventory: { items } } 与裸 { items }，丢弃 amount<=0 与非法 id', () => {
    const nested = parseInventory({
      inventory: {
        items: [
          { id: 240, name: 'Type 98', amount: 2, equipped: false, faction_owned: false, uid: null },
          { id: 100, name: 'Lemon', amount: 0, equipped: false, faction_owned: false, uid: null },
          { id: 0, name: 'Bad', amount: 3, equipped: false, faction_owned: false, uid: null },
          { id: 435, name: 'Roses', amount: 3, equipped: true, faction_owned: true, uid: 'x' },
        ],
      },
    });
    expect(nested.map((i) => i.id)).toEqual([240, 435]);
    expect(nested[1]).toMatchObject({ equipped: true, factionOwned: true });
    expect(parseInventory({ items: [{ id: 5, amount: 2, name: 'A' }] })).toHaveLength(1);
    expect(parseInventory(null)).toEqual([]);
  });

  it('分页响应形态：每页 { inventory: { items, timestamp } } 都能解析（/user/inventory 是分页端点）', () => {
    const page = (ids: number[]) => ({
      inventory: {
        timestamp: 1_700_000_000,
        items: ids.map((id) => ({ id, amount: 1, equipped: false, faction_owned: false, uid: `u${id}` })),
      },
    });
    expect(parseInventory(page([1, 2])).map((i) => i.id)).toEqual([1, 2]);
    expect(parseInventory(page([]))).toEqual([]);
  });
});

describe('浮窗库存 · ownedByItem', () => {
  it('默认排除身上装备与帮派物资；开关打开才计入；同 id 多行累加', () => {
    const items = [
      mkItem({ id: 240, amount: 2 }),
      mkItem({ id: 240, amount: 3 }),                 // 同 id 两行（不同 uid）
      mkItem({ id: 100, amount: 5, equipped: true }), // 装备：默认不计
      mkItem({ id: 435, amount: 7, factionOwned: true }), // 帮派物资：默认不计
    ];
    expect(ownedByItem(items)).toEqual({ 240: 5 });
    expect(ownedByItem(items, { includeEquipped: true })).toEqual({ 240: 5, 100: 5 });
    expect(ownedByItem(items, { includeFaction: true })).toEqual({ 240: 5, 435: 7 });
  });
});

describe('浮窗库存 · attachOwned / onlyOwned', () => {
  const rows = buildRecycleRows(POOL);

  it('挂上持有量：合计回收额 = 回收价 × 持有量；无估值时增益 null 但回收额照算', () => {
    const owned = attachOwned(rows, { 240: 2, 435: 3 });
    const type98 = owned.find((r) => r.itemId === 240 && r.country === 'Hawaii');
    expect(type98).toBeDefined();
    expect(type98?.owned).toBe(2);
    expect(type98?.sell).toBe(18750000);
    expect(type98?.market).toBe(18206025);          // 市场估值独立保留
    expect(type98?.totalSell).toBe(18750000 * 2);
    expect(type98?.totalGain).toBe((18750000 - 18206025) * 2);

    const roses = owned.find((r) => r.itemId === 435);
    expect(roses?.market).toBeNull();
    expect(roses?.profit).toBeNull();
    expect(roses?.totalGain).toBeNull();
    expect(roses?.totalSell).toBe(712500000 * 3);   // 回收额不受估值缺失影响
  });

  it('不在库存里的物品 owned = 0；onlyOwned 只留 > 0', () => {
    const owned = attachOwned(rows, { 240: 1 });
    expect(owned.filter((r) => r.owned === 0).length).toBeGreaterThan(0);
    const mine = onlyOwned(owned);
    expect(mine).toHaveLength(1);
    expect(mine[0]?.itemId).toBe(240);
  });

  it('本地独有物品不出行（矩阵里本来就没有）', () => {
    expect(rows.some((r) => r.itemId === 1)).toBe(false);
  });
});

describe('浮窗库存 · summarizeOwned', () => {
  it('件数 / 合计回收额始终可算；合计增益只累加已知项，全未知为 null', () => {
    const rows = onlyOwned(attachOwned(buildRecycleRows(POOL), { 240: 2, 435: 3 }));
    const s = summarizeOwned(rows);
    expect(s.count).toBe(2);
    expect(s.units).toBe(5);
    expect(s.totalSell).toBe(18750000 * 2 + 712500000 * 3);
    // 只有 240 有市场估值，435 的增益未知不计入
    expect(s.totalGain).toBe((18750000 - 18206025) * 2);

    const unknownOnly = summarizeOwned(onlyOwned(attachOwned(buildRecycleRows(POOL), { 435: 1 })));
    expect(unknownOnly.totalGain).toBeNull();
    expect(unknownOnly.totalSell).toBe(712500000);
  });
});

// ── 浮窗列表口径（panelView）：浮窗跑在 torn.com 上，核对工具按红线不打开该站点，
//    所以「列表怎么算、国家件数怎么来」全在这层锁住 ──
describe('浮窗库存 · panelView（列表与国家件数口径）', () => {
  const rows = buildRecycleRows(POOL);
  const sortFn = (list: readonly OwnedRecycleRow[], s: RecycleSortKey): OwnedRecycleRow[] =>
    sortRecycleRows(list, s) as OwnedRecycleRow[];
  const view = (items: InvItem[], f: { onlyProfit?: boolean; onlyMine?: boolean; country?: string }) =>
    panelView(rows, items, {
      onlyProfit: f.onlyProfit ?? false,
      onlyMine: f.onlyMine ?? false,
      country: f.country ?? '',
    }, 'profit', sortFn);

  const ITEMS = [
    mkItem({ id: 240, amount: 2 }),                 // Hawaii 收，有估值
    mkItem({ id: 100, amount: 40 }),                // Mexico 收，有估值
    mkItem({ id: 435, amount: 3 }),                 // Switzerland 收，无估值
    mkItem({ id: 1, amount: 9 }),                   // 只在 Torn 收 → 任何海外都不出行
    mkItem({ id: 100, amount: 7, equipped: true }), // 装备：默认不计
  ];

  it('只看我的库存：只留持有的行，件数与合计回收额正确', () => {
    const v = view(ITEMS, { onlyMine: true });
    expect(v.list.map((r) => r.itemId).sort()).toEqual([100, 240, 435]);
    expect(v.list.find((r) => r.itemId === 100)?.owned).toBe(40);   // 装备那 7 件没算进来
    expect(v.summary.units).toBe(45);
    expect(v.summary.totalSell).toBe(18750000 * 2 + 1500 * 40 + 712500000 * 3);
  });

  it('国家件数按「叠加过滤后」的 base 算（不能拿未过滤的全量算）', () => {
    const all = view(ITEMS, { onlyMine: true });
    expect(all.base.length).toBe(3);
    const mexico = view(ITEMS, { onlyMine: true, country: 'Mexico' });
    expect(mexico.list.map((r) => r.itemId)).toEqual([100]);
    expect(mexico.base.length).toBe(3);            // base 不受国家过滤影响，国家条才有全部数字
    expect(mexico.summary.units).toBe(40);         // 汇总只算当前国家列表
  });

  it('只看正利润 + 只看我的库存：无估值那件（profit null）被排除，但回收额本来就不受影响', () => {
    const v = view(ITEMS, { onlyMine: true, onlyProfit: true });
    expect(v.list.some((r) => r.itemId === 435)).toBe(false);
    expect(v.list.some((r) => r.itemId === 240)).toBe(true);
  });

  it('空态判定：没库存 / 该城不收 / 没有正利润 分别给不同 key', () => {
    expect(view([], { onlyMine: true }).emptyKey).toBe('inventory-empty');
    expect(view(ITEMS, { onlyMine: true, country: 'Japan' }).emptyKey).toBe('not-bought-here');
    expect(view(ITEMS, { onlyMine: true }).emptyKey).toBe('none');
    // 不带 onlyMine 时，矩阵里没有正利润 → 给「关掉只看正利润」那一条（用一份无估值的池子）
    const noProfitRows = buildRecycleRows({ ...POOL, rows: { 435: POOL.rows['435'] } });
    const v = panelView(noProfitRows, [], { onlyProfit: true, onlyMine: false, country: '' }, 'profit', sortFn);
    expect(v.emptyKey).toBe('no-positive-profit');
  });

  it('关闭库存模式时行为与改动前一致（不叠持有量过滤，全部海外行都在）', () => {
    const v = view(ITEMS, {});
    // POOL 只有 3 条海外行；不开库存模式时全部列出（开的话只列持有的那 3 件，但本地独有/未持有的也在）
    expect(v.list.length).toBe(3);
    // 未持有的行 owned = 0，但没开库存模式时不会被过滤掉
    const noneOwned = panelView(rows, [], { onlyProfit: false, onlyMine: false, country: '' }, 'profit', sortFn);
    expect(noneOwned.list.length).toBe(3);
    expect(noneOwned.list.every((r) => r.owned === 0)).toBe(true);
    // 开了库存模式后同一份「无库存」数据就一条都不剩
    expect(view([], { onlyMine: true }).list).toHaveLength(0);
  });
});
