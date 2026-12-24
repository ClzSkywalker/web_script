// bazaar 侧栏判定单测：tt-fetch 解析 / 分页累积 / 池内配置阈值 + 池外 NPC 回收价
import { describe, expect, it } from 'vitest';
import {
  DEFAULT_SETTINGS,
  accumulateRows,
  countBlocked,
  evaluateBazaarRows,
  groupBazaarRows,
  parseBazaarDetail,
  poolBase,
  effectiveThresholds,
  storeSwitched,
  type BazaarRow,
  type DealsItem,
  type DealsSettings,
} from '../lib/deals';

const S = (): DealsSettings => JSON.parse(JSON.stringify(DEFAULT_SETTINGS)) as DealsSettings;
// 测试里 sell 与 catalogSell 同步（真实环境二者可能不同——见 Box of Medical Supplies 锚点）
const row = (p: Partial<BazaarRow> = {}): BazaarRow => {
  const merged = { bazaarId: 1, itemId: 1084, name: 'Credit Card', price: 1, qty: 1, sell: 75, timestamp: 0, blocked: false, ...p };
  return { ...merged, catalogSell: p.catalogSell !== undefined ? p.catalogSell : merged.sell };
};
const item = (p: Partial<DealsItem> = {}): DealsItem => ({
  itemId: 1084, profileId: 'A', notify: 'inherit', ovOn: false, ignoredSellers: [], addedAt: 0, ...p,
});
const feed = (detail: unknown) => parseBazaarDetail(detail) ?? { rows: [], start: null };

describe('parseBazaarDetail（tt-fetch 事件解析）', () => {
  it('解析 getBazaarItems：字段归一化 + sell=0 → null', () => {
    const f = parseBazaarDetail({
      page: 'bazaar',
      json: {
        start: 0,
        ID: 4046030,
        list: [
          { bazaarID: 120093381, itemID: 1084, name: 'Credit Card', price: 1, amount: 1, sell: 75, timestamp: 1796737020 },
          { bazaarID: 2, itemID: 999, name: 'No Sell', price: 5, amount: 2, sell: 0 },
        ],
      },
    });
    expect(f?.start).toBe(0);
    expect(f?.rows).toHaveLength(2);
    expect(f?.rows[0]).toMatchObject({ itemId: 1084, name: 'Credit Card', price: 1, qty: 1, sell: 75 });
    expect(f?.rows[1].sell).toBeNull();
  });

  it('解析 getBazaarContent 元信息', () => {
    const f = parseBazaarDetail({
      page: 'bazaar',
      json: { totalQuantity: 141, owner: { userId: 4046030, playername: 'Articunite' } },
    });
    expect(f?.info).toEqual({ ownerId: 4046030, ownerName: 'Articunite', totalQuantity: 141 });
    expect(f?.rows).toHaveLength(0);
  });

  it('非 bazaar 页 / 畸形 detail 返回 null；字符串 detail 也能解析', () => {
    expect(parseBazaarDetail({ page: 'inventory', json: {} })).toBeNull();
    expect(parseBazaarDetail('not json')).toBeNull();
    const json = JSON.stringify({ page: 'bazaar', json: { start: 60, list: [{ bazaarID: 3, itemID: 5, name: 'X', price: 2, amount: 1, sell: 10 }] } });
    const f = parseBazaarDetail(json);
    expect(f?.start).toBe(60);
    expect(f?.rows[0].name).toBe('X');
  });

  it('过滤无 itemID / 无价格 / 无数量的脏行', () => {
    const f = parseBazaarDetail({
      page: 'bazaar',
      json: { start: 0, list: [
        { bazaarID: 1, itemID: 5, name: 'ok', price: 10, amount: 1 },
        { bazaarID: 2, itemID: 0, name: 'no id', price: 10, amount: 1 },
        { bazaarID: 3, itemID: 6, name: 'no price', amount: 1 },
        { bazaarID: 4, itemID: 7, name: 'no qty', price: 10 },
      ] },
    });
    expect(f?.rows).toHaveLength(1);
  });
});

describe('accumulateRows（合并累积）', () => {
  it('start=0 不清空旧累积（搜索/进店首屏都是 start=0），分页正常追加', () => {
    const a = accumulateRows([], feed({ page: 'bazaar', json: { start: 0, list: [{ bazaarID: 1, itemID: 5, name: 'a', price: 1, amount: 1 }] } }));
    const b = accumulateRows(a, feed({ page: 'bazaar', json: { start: 60, list: [{ bazaarID: 2, itemID: 6, name: 'b', price: 1, amount: 1 }] } }));
    expect(b.map((r) => r.name)).toEqual(['a', 'b']);
    const c = accumulateRows(b, feed({ page: 'bazaar', json: { start: 0, list: [{ bazaarID: 3, itemID: 7, name: 'c', price: 1, amount: 1 }] } }));
    expect(c.map((r) => r.name)).toEqual(['a', 'b', 'c']);
  });

  it('场景锚点：扫到便宜货 A、B 后搜索 B，A 的行仍在（买完 B 再搜 A 不用清空关键词重扫全店）', () => {
    // 进店分页扫到便宜货 A、B
    const store = accumulateRows([], feed({ page: 'bazaar', json: { start: 0, list: [
      { bazaarID: 1, itemID: 5, name: 'Cheap A', price: 1, amount: 2, sell: 100 },
      { bazaarID: 2, itemID: 6, name: 'Cheap B', price: 2, amount: 3, sell: 100 },
    ] } }));
    // 用户搜索 Cheap B → 页面只返回含 B 的批次（start=0）
    const afterSearch = accumulateRows(store, feed({ page: 'bazaar', json: { start: 0, list: [
      { bazaarID: 2, itemID: 6, name: 'Cheap B', price: 2, amount: 3, sell: 100 },
    ] } }));
    expect(afterSearch.map((r) => r.name).sort()).toEqual(['Cheap A', 'Cheap B']);
  });

  it('同 bazaarID 后到覆盖：卖家改价 / 重上后以最新返回状态为准', () => {
    const merged = accumulateRows([row({ bazaarId: 7, price: 10, qty: 1 })], { rows: [row({ bazaarId: 7, price: 5, qty: 2 })], start: 0 });
    expect(merged).toHaveLength(1);
    expect(merged[0]).toMatchObject({ price: 5, qty: 2 });
  });

  it('同 bazaarID 重复出现只留一条（原口径保持）', () => {
    const all = accumulateRows([row(), row(), row({ bazaarId: 2, itemId: 206 })], { rows: [row(), row({ bazaarId: 2, itemId: 206 })], start: 0 });
    expect(all).toHaveLength(2);
  });

  it('无 bazaarID 的行不参与去重、各自保留', () => {
    const merged = accumulateRows(
      [row({ bazaarId: 0, itemId: 5 }), row({ bazaarId: 0, itemId: 6 })],
      { rows: [row({ bazaarId: 0, itemId: 7 })], start: null },
    );
    expect(merged).toHaveLength(3);
  });
});

describe('storeSwitched（换店判定）', () => {
  it('ownerId 从已知值变成另一个非空值 → 换店，需清空旧店累积', () => {
    expect(storeSwitched(4046030, 4046030)).toBe(false);
    expect(storeSwitched(4046030, 2345678)).toBe(true);
  });
  it('ownerId 未知（null）时不动，避免 getBazaarContent 缺 owner 时误清', () => {
    expect(storeSwitched(null, 4046030)).toBe(false);
    expect(storeSwitched(4046030, null)).toBe(false);
    expect(storeSwitched(null, null)).toBe(false);
  });
});

describe('evaluateBazaarRows（侧栏判定）', () => {
  it('池内配置 A：用页面实时 sell 作基准，按全买总利润过展示门槛', () => {
    const pool = new Map([[1084, item()]]);
    // sell 100 × qty 10 − price 1 × 10 = 990 利润（≥ A 展示 $500 / 最低赚 $300）
    const deals = evaluateBazaarRows([row({ sell: 100, price: 1, qty: 10 })], pool, S());
    expect(deals).toHaveLength(1);
    expect(deals[0]).toMatchObject({ reason: 'pool', inPool: true, base: 100, baseSource: 'sellPrice', profit: 990, profileId: 'A' });
  });

  it('池内配置 B：基准取 weav3r 缓存，source 不匹配或缺失不算机会', () => {
    const good = item({ profileId: 'B', lastKnownBase: { value: 1_000_000, source: 'market_price', at: 0 } });
    const deals = evaluateBazaarRows([row({ itemId: 206, sell: 100, price: 990_000, qty: 1 })], new Map([[206, good]]), S());
    expect(deals).toHaveLength(1);
    expect(deals[0]).toMatchObject({ reason: 'pool', base: 1_000_000, baseSource: 'market_price', profit: 10_000, profileId: 'B' });

    const stale = item({ profileId: 'B', lastKnownBase: { value: 1_000_000, source: 'bazaar_average', at: 0 } });
    expect(evaluateBazaarRows([row({ itemId: 206, price: 990_000 })], new Map([[206, stale]]), S())).toHaveLength(0);
    expect(evaluateBazaarRows([row({ itemId: 206, price: 990_000 })], new Map([[206, item({ profileId: 'B' })]]), S())).toHaveLength(0);
  });

  it('池内 A 无 sell（N/A）不参与，且不再叠加 NPC 判定', () => {
    const pool = new Map([[1084, item()]]);
    expect(evaluateBazaarRows([row({ sell: null, price: 1 })], pool, S())).toHaveLength(0);
  });

  it('池外：低于页面 NPC 回收价且利润过下限才展示', () => {
    const empty = new Map<number, DealsItem>();
    const cheap = evaluateBazaarRows([row({ sell: 700, price: 1, qty: 2 })], empty, S(), 1000);
    expect(cheap).toHaveLength(1);
    expect(cheap[0]).toMatchObject({ reason: 'npc', inPool: false, base: 700, baseSource: 'sellPrice', profit: 1398, profileId: 'A' });
    // 利润不足下限 / 高于回收价 / sell N/A 都不展示
    expect(evaluateBazaarRows([row({ sell: 700, price: 699 })], empty, S())).toHaveLength(0);
    expect(evaluateBazaarRows([row({ sell: 700, price: 800 })], empty, S())).toHaveLength(0);
    expect(evaluateBazaarRows([row({ sell: null })], empty, S())).toHaveLength(0);
  });

  it('截图锚点：Bottle of Pumpkin Brew 页面 Sell:N/A → 不进列表（原误报 +$3,000）', () => {
    // 页面 sell=0（N/A）→ 解析为 null；后台不得用 catalog 快照补基准，否则会虚报利润
    const feed = parseBazaarDetail({
      page: 'bazaar',
      json: { start: 0, list: [{ bazaarID: 9, itemID: 15058, name: 'Bottle of Pumpkin Brew', price: 39000, amount: 3, sell: 0 }] },
    });
    expect(feed?.rows[0].sell).toBeNull();
    // sell 为 null 时无论池内外都不产机会（池内 A 无基准、池外无回收价）
    const pool = new Map([[15058, item({ itemId: 15058, profileId: 'A' })]]);
    expect(evaluateBazaarRows(feed?.rows ?? [], pool, S())).toHaveLength(0);
    expect(evaluateBazaarRows(feed?.rows ?? [], new Map(), S())).toHaveLength(0);
  });

  it('截图锚点：Box of Medical Supplies 挂单 sell=300000 但 catalog 回收=null → 不进列表', () => {
    // Torn 挂单行的 sell 不是 NPC 回收价：该物品详情 Sell:N/A、catalog sellPrice=null，
    // 但挂单行给了 300000。旧实现拿它当回收价 → 虚报 +$8,507。
    const misleading = row({ itemId: 365, name: 'Box of Medical Supplies', sell: 300_000, catalogSell: null, price: 291_493, qty: 1 });
    const poolA = new Map([[365, item({ itemId: 365, profileId: 'A' })]]);
    expect(evaluateBazaarRows([misleading], poolA, S())).toHaveLength(0);
    expect(evaluateBazaarRows([misleading], new Map(), S())).toHaveLength(0);
    // 若 catalog 确实有回收价（如 Shark Fin $66,000），正常产出：
    const shark = row({ itemId: 1485, name: 'Shark Fin', sell: 66_000, catalogSell: 66_000, price: 65_095, qty: 18 });
    const deals = evaluateBazaarRows([shark], new Map(), S());
    expect(deals).toHaveLength(1);
    expect(deals[0]).toMatchObject({ profit: 16_290, base: 66_000, baseSource: 'sellPrice' });
  });

  it('按总利润降序；失效物品落回池外口径', () => {
    const pool = new Map([[1084, item({ invalid: true })]]);
    const deals = evaluateBazaarRows([
      row({ bazaarId: 1, itemId: 206, sell: 1000, price: 1, qty: 2 }),
      row({ bazaarId: 2, itemId: 1084, sell: 2000, price: 1, qty: 2 }),
    ], pool, S(), 1000);
    expect(deals.map((d) => d.itemId)).toEqual([1084, 206]);
    expect(deals[0].reason).toBe('npc');
  });

  it('poolBase：A 用页面 sell，B 只认匹配 source 的缓存', () => {
    expect(poolBase(500, effectiveThresholds(item(), S()), item())).toEqual({ value: 500, source: 'sellPrice' });
    expect(poolBase(null, effectiveThresholds(item(), S()), item())).toBeNull();
  });

  it('最高价卖点：注入 bestRecycle 后基准与地点（国家/店名）取白名单最高价', () => {
    const pool = new Map([[1084, item()]]);
    const r = row({ sell: 75, price: 1, qty: 10, bestRecycle: { value: 120, country: 'Japan', shop: 'General Store' } });
    const deals = evaluateBazaarRows([r], pool, S());
    expect(deals).toHaveLength(1);
    expect(deals[0]).toMatchObject({ base: 120, baseSource: 'sellPrice', baseCountry: 'Japan', baseShop: 'General Store' });
  });

  it('池外 NPC：同样用 bestRecycle 的最高价与地点', () => {
    const r = row({
      itemId: 1485, name: 'Shark Fin', sell: 66_000, catalogSell: 66_000, price: 60_000, qty: 1,
      bestRecycle: { value: 70_000, country: 'Hawaii', shop: 'Arms Dealer' },
    });
    const deals = evaluateBazaarRows([r], new Map(), S());
    expect(deals).toHaveLength(1);
    expect(deals[0]).toMatchObject({ reason: 'npc', base: 70_000, baseCountry: 'Hawaii', baseShop: 'Arms Dealer' });
  });

  it('配置 B（市场价）无地点字段；未注入 bestRecycle 时回落 catalogSell → Torn 无店名', () => {
    const b = item({ profileId: 'B', lastKnownBase: { value: 1_000_000, source: 'market_price', at: 0 } });
    const dealsB = evaluateBazaarRows([row({ itemId: 206, sell: 100, price: 990_000, qty: 1 })], new Map([[206, b]]), S());
    expect(dealsB[0]).toMatchObject({ baseSource: 'market_price', baseCountry: null, baseShop: null });

    const dealsA = evaluateBazaarRows([row({ sell: 100, price: 1, qty: 10 })], new Map([[1084, item()]]), S());
    expect(dealsA[0]).toMatchObject({ baseCountry: 'Torn', baseShop: null });
  });

  it('groupBazaarRows：组内取首个非空 bestRecycle', () => {
    const g = groupBazaarRows([
      row({ bazaarId: 1, bestRecycle: null }),
      row({ bazaarId: 2, bestRecycle: { value: 120, country: 'Japan', shop: 'General Store' } }),
      row({ bazaarId: 3, bestRecycle: { value: 130, country: 'Mexico', shop: 'Arms Dealer' } }),
    ]);
    expect(g[0].bestRecycle).toEqual({ value: 120, country: 'Japan', shop: 'General Store' });
  });
});

describe('锁定商品（$1 抽奖）：isBlockedForBuying 直接排除', () => {
  it('解析 isBlockedForBuying=true → blocked，界面可计数', () => {
    const f = parseBazaarDetail({
      page: 'bazaar',
      json: { start: 0, list: [
        { bazaarID: 1, itemID: 196, name: 'Cannabis', price: 1, amount: 1, sell: 10000, isBlockedForBuying: true, percentage: -100 },
        { bazaarID: 2, itemID: 1084, name: 'Credit Card', price: 1, amount: 1, sell: 75, isBlockedForBuying: false },
      ] },
    });
    expect(f?.rows[0].blocked).toBe(true);
    expect(f?.rows[1].blocked).toBe(false);
    expect(countBlocked(f?.rows ?? [])).toBe(1);
  });

  it('截图锚点：Cannabis $1 / 回收 $10,000 带锁 → 不进列表（原会虚报 +$9,999）', () => {
    const locked = row({ itemId: 196, name: 'Cannabis', price: 1, sell: 10000, blocked: true });
    expect(evaluateBazaarRows([locked], new Map(), S())).toHaveLength(0);
    // 同一物品未锁定则正常判定
    expect(evaluateBazaarRows([{ ...locked, blocked: false }], new Map(), S())).toHaveLength(1);
  });

  it('同物品混合挂单：锁定的不计入合计，只算可买部分', () => {
    // 5 条可买 $880 + 5 条锁定 $880，sell=1000：合计应只算 5 条 = profit $600
    const rows = [
      ...Array.from({ length: 5 }, (_, i) => row({ bazaarId: i + 1, itemId: 1084, sell: 1000, price: 880, qty: 1 })),
      ...Array.from({ length: 5 }, (_, i) => row({ bazaarId: i + 6, itemId: 1084, sell: 1000, price: 880, qty: 1, blocked: true })),
    ];
    const deals = evaluateBazaarRows(rows, new Map([[1084, item()]]), S());
    expect(deals).toHaveLength(1);
    expect(deals[0]).toMatchObject({ qty: 5, rows: 5, profit: 600 });
  });
});

describe('不可堆叠物品：同名全部挂单合计后再判定（D21 对齐）', () => {
  it('单条不达标、合计达标：池内配置 A 出结果', () => {
    // 同一物品 5 条 qty=1 挂单，每条 profit $120（< A 展示门槛 $500 / 3%）；
    // 合计 qty=5、cost $4,400、base $1,000 → profit $600、点位 12% → 达标
    const rows = Array.from({ length: 5 }, (_, i) => row({ bazaarId: i + 1, itemId: 1084, sell: 1000, price: 880, qty: 1 }));
    const pool = new Map([[1084, item()]]);
    const single = evaluateBazaarRows([rows[0]], pool, S());
    expect(single).toHaveLength(0);
    const deals = evaluateBazaarRows(rows, pool, S());
    expect(deals).toHaveLength(1);
    expect(deals[0]).toMatchObject({ itemId: 1084, qty: 5, rows: 5, price: 880, base: 1000, profit: 600, reason: 'pool' });
  });

  it('池外 NPC 判定同样按合计：单条差价不足 $300、合计够', () => {
    // 6 条 sell=700、price=640（单条差价 $60），合计 profit $360 ≥ $300
    const rows = Array.from({ length: 6 }, (_, i) => row({ bazaarId: i + 1, itemId: 206, sell: 700, price: 640, qty: 1 }));
    expect(evaluateBazaarRows([rows[0]], new Map(), S(), 300)).toHaveLength(0);
    const deals = evaluateBazaarRows(rows, new Map(), S(), 300);
    expect(deals).toHaveLength(1);
    expect(deals[0]).toMatchObject({ qty: 6, rows: 6, profit: 360, baseSource: 'sellPrice', reason: 'npc' });
  });

  it('合计含亏本行：全买不赚就不展示', () => {
    // 一条便宜一条贵：sell=1000，price 500 与 1400 → 合计 profit = 2000 − 1900 = 100 < $300 下限
    const rows = [row({ bazaarId: 1, itemId: 206, sell: 1000, price: 500 }), row({ bazaarId: 2, itemId: 206, sell: 1000, price: 1400 })];
    expect(evaluateBazaarRows(rows, new Map(), S(), 300)).toHaveLength(0);
  });

  it('groupBazaarRows：按 itemId 分组，取组内最低单价与最新时间戳', () => {
    const groups = groupBazaarRows([
      row({ bazaarId: 1, itemId: 5, price: 10, qty: 1, sell: 20, timestamp: 100 }),
      row({ bazaarId: 2, itemId: 5, price: 8, qty: 1, sell: 20, timestamp: 300 }),
      row({ bazaarId: 3, itemId: 6, price: 3, qty: 2, sell: 9, timestamp: 200 }),
    ]);
    expect(groups).toHaveLength(2);
    expect(groups[0]).toMatchObject({ itemId: 5, timestamp: 300 });
    expect(groups[0].metrics).toMatchObject({ qty: 2, cost: 18, minPrice: 8, rows: 2 });
    expect(groups[0].catalogSell).toBe(20);
  });

  it('不同物品不合并；同一物品出现在多个分页仍只出一条', () => {
    const rows = [
      row({ bazaarId: 1, itemId: 5, sell: 1000, price: 880, qty: 1 }),
      row({ bazaarId: 2, itemId: 6, sell: 1000, price: 880, qty: 1 }),
    ];
    const deals = evaluateBazaarRows(rows, new Map([[5, item({ itemId: 5 })]]), S());
    expect(deals).toHaveLength(0); // 两条各自不达标，不因不同物品而合并
    const pool = new Map([[5, item({ itemId: 5 }), ], [6, item({ itemId: 6 })]]);
    expect(evaluateBazaarRows([...rows, ...rows], pool, S())).toHaveLength(0);
  });
});
