// 海外回收 · 纯函数单测（矩阵 / 利润口径 / 排序 / 国家汇总 / 静态快照兜底）
// 样本形态取自 docs/物品价格/需求文档.md §2 真 key 实测（Type 98 / Xanax / Dozen White Roses / Lemon）
import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { buildPoolRows } from '../lib/itemprices/model';
import {
  RECYCLE_COUNTRIES, RECYCLE_SORTS,
  bestSellIndex, betterSellHint,
  buildRecycleRows, countryMeta, filterRecycleRows, poolFromCatalogItems,
  sortMetric, sortRecycleRows, summarizeCountries, type RecycleRow,
} from '../lib/recycle';

const AS_OF = 1_700_000_000_000;

function poolOf(items: unknown[]) {
  return { schema: 2, asOf: AS_OF, rows: buildPoolRows(items, AS_OF) };
}

describe('海外回收 · 矩阵构建 buildRecycleRows', () => {
  it('Type 98：只出海外行（Hawaii），Torn 本地价作为参考列', () => {
    const rows = buildRecycleRows(poolOf([{
      id: 240, name: 'Type 98 Anti Tank', type: 'Weapon',
      value: {
        vendor: { country: 'Torn', name: "Big Al's Gun Shop" },
        sell_price: 17000000, market_price: 18206025,
        shops: [
          { country: 'Hawaii', shop: 'Arms Dealer', sell_price: 18750000 },
          { country: 'Torn', shop: "Big Al's Gun Shop", sell_price: 17000000 },
        ],
      },
    }] as unknown[]));
    expect(rows).toHaveLength(1);
    const r = rows[0];
    expect(r.itemId).toBe(240);
    expect(r.country).toBe('Hawaii');
    expect(r.countryCode).toBe('haw');
    expect(r.countryZh).toBe('夏威夷');
    expect(r.shop).toBe('Arms Dealer');
    expect(r.sell).toBe(18750000);
    expect(r.tornSell).toBe(17000000);
    expect(r.market).toBe(18206025);
    expect(r.profit).toBe(18750000 - 18206025);
    expect(r.deltaTorn).toBe(1750000);
    expect(r.flightMinutes).toBe(127);
    expect(r.profitPct).toBeCloseTo((18750000 - 18206025) / 18206025, 6);
  });

  it('Xanax 黑市：shops[] 全 null → 用 vendor 兜底产出 UK 一行，不重复', () => {
    const rows = buildRecycleRows(poolOf([{
      id: 206, name: 'Xanax', type: 'Drug',
      value: {
        vendor: { country: 'United Kingdom', name: 'Black Market' },
        sell_price: 825000, market_price: 830231,
        shops: [
          { country: 'South Africa', shop: 'Black Market', sell_price: null },
          { country: 'Japan', shop: 'Black Market', sell_price: null },
          { country: 'Canada', shop: 'Black Market', sell_price: null },
          { country: 'United Kingdom', shop: 'Black Market', sell_price: null },
        ],
      },
    }] as unknown[]));
    expect(rows).toHaveLength(1);
    const r = rows[0];
    expect(r.country).toBe('United Kingdom');
    expect(r.countryCode).toBe('uni');
    expect(r.shop).toBe('Black Market');
    expect(r.sell).toBe(825000);
    expect(r.profit).toBe(825000 - 830231);
    expect(r.tornSell).toBeNull();
    expect(r.deltaTorn).toBeNull();
  });

  it('Torn 本地独有回收（无海外）不出行；同国多店取最高那家', () => {
    const rows = buildRecycleRows(poolOf([
      { id: 1, name: 'Hammer', type: 'Weapon', value: { market_price: 100, shops: [{ country: 'Torn', shop: 'Big Al', sell_price: 50 }] } },
      { id: 2, name: 'Lemon', type: 'Other', value: { market_price: 100, shops: [
        { country: 'Torn', shop: 'The City Shop', sell_price: 55 },
        { country: 'Canada', shop: 'General Store', sell_price: 80 },
        { country: 'Canada', shop: 'Other Store', sell_price: 90 },
        { country: 'Japan', shop: 'General Store', sell_price: 70 },
      ] } },
    ]));
    expect(rows.map((r) => r.name)).toEqual(['Lemon', 'Lemon']);
    const canada = rows.find((r) => r.country === 'Canada') as RecycleRow;
    expect(canada.sell).toBe(90);
    expect(canada.shop).toBe('Other Store');
    expect(canada.tornSell).toBe(55);
    expect(canada.deltaTorn).toBe(35);
    const japan = rows.find((r) => r.country === 'Japan') as RecycleRow;
    expect(japan.sell).toBe(70);
    expect(japan.profit).toBe(-30);
  });

  it('market_price=0 视为无估值：利润 null（不猜），仍保留回收价与较 Torn 差价', () => {
    const rows = buildRecycleRows(poolOf([{
      id: 435, name: 'Dozen White Roses', type: 'Flower',
      value: { market_price: 0, shops: [{ country: 'Switzerland', shop: 'General Store', sell_price: 712500000 }] },
    }] as unknown[]));
    expect(rows).toHaveLength(1);
    const r = rows[0];
    expect(r.market).toBeNull();
    expect(r.profit).toBeNull();
    expect(r.profitPct).toBeNull();
    expect(r.sell).toBe(712500000);
    expect(r.deltaTorn).toBeNull();
    expect(r.countryCode).toBe('swi');
  });

  it('未知国家保留原名、无航程（不静默丢弃）', () => {
    const rows = buildRecycleRows(poolOf([{
      id: 9, name: 'Thing', type: 'Other',
      value: { market_price: 100, shops: [{ country: 'Mars', shop: 'Dome Shop', sell_price: 200 }] },
    }] as unknown[]));
    expect(rows).toHaveLength(1);
    expect(rows[0]?.countryZh).toBe('Mars');
    expect(rows[0]?.countryCode).toBe('');
    expect(rows[0]?.flightMinutes).toBeNull();
  });

  it('11 国静态表齐全（代码与中文名映射）', () => {
    expect(RECYCLE_COUNTRIES).toHaveLength(11);
    expect(countryMeta('United Arab Emirates')).toEqual(countryMeta('UAE'));
    expect(countryMeta('Mexico').flightMinutes).toBe(24);
    expect(countryMeta('South Africa').flightMinutes).toBe(282);
  });
});

describe('海外回收 · 排序与筛选', () => {
  const mk = (over: Partial<RecycleRow>): RecycleRow => ({
    itemId: 1, name: 'A', type: 'Other', country: 'Mexico', countryCode: 'mex', countryZh: '墨西哥', flag: '🇲🇽',
    shop: 'Shop', sell: 1000, tornSell: null, market: 800, profit: 200, profitPct: 0.25, deltaTorn: null,
    flightMinutes: 24, ...over,
  });

  it('默认按单件利润降序，profit=null 沉底；同利润按名', () => {
    const rows = [
      mk({ name: 'Null', profit: null, market: null }),
      mk({ name: 'Low', profit: 100 }),
      mk({ name: 'High', profit: 500 }),
      mk({ name: 'High2', profit: 500 }),
    ];
    const sorted = sortRecycleRows(rows, 'profit');
    expect(sorted.map((r) => r.name)).toEqual(['High', 'High2', 'Low', 'Null']);
  });

  // 2026-12-19 用户：「每分钟的利润不需要，单件利润与满箱切换没区别」——两档已删。
  // 满箱 = 单件 × 28 是同一个常数，降序排名不变，是个空转开关；每分钟那档还依赖静态航程，容易误读。
  it('只剩「单件利润」一档：度量就是单件利润，不再有空转的满箱/每分钟', () => {
    const shortTrip = mk({ name: 'MX', profit: 1000, flightMinutes: 24 });
    const longTrip = mk({ name: 'ZA', profit: 3000, flightMinutes: 282 });
    expect(sortMetric(shortTrip, 'profit')).toBe(1000);
    expect(sortMetric(longTrip, 'profit')).toBe(3000);
    expect(sortRecycleRows([shortTrip, longTrip], 'profit').map((r) => r.name)).toEqual(['ZA', 'MX']);
    expect(sortMetric(mk({ profit: null }), 'profit')).toBeNull();
    expect(RECYCLE_SORTS.map((s) => s.key)).toEqual(['profit']);
  });

  it('国家筛选与只看正利润；null 利润不算正利润', () => {
    const rows = [
      mk({ name: 'MX+', country: 'Mexico', countryZh: '墨西哥', profit: 10 }),
      mk({ name: 'MX-', country: 'Mexico', countryZh: '墨西哥', profit: -10 }),
      mk({ name: 'MX0', country: 'Mexico', countryZh: '墨西哥', profit: null, market: null }),
      mk({ name: 'JP', country: 'Japan', countryCode: 'jap', countryZh: '日本', profit: 50 }),
    ];
    expect(filterRecycleRows(rows, { country: 'Japan' }).map((r) => r.name)).toEqual(['JP']);
    expect(filterRecycleRows(rows, { onlyProfit: true }).map((r) => r.name)).toEqual(['MX+', 'JP']);
    expect(filterRecycleRows(rows, { country: 'Mexico', onlyProfit: true }).map((r) => r.name)).toEqual(['MX+']);
  });
});

describe('海外回收 · 国家汇总 summarizeCountries', () => {
  it('按该国最佳利润降序、计数正确；全 null 利润沉底', () => {
    const mk = (country: string, zh: string, code: string, name: string, profit: number | null): RecycleRow => ({
      itemId: 1, name, type: 'Other', country, countryCode: code, countryZh: zh, flag: '🏳️',
      shop: 'S', sell: 100, tornSell: null, market: profit == null ? null : 100 - profit,
      profit, profitPct: null, deltaTorn: null, flightMinutes: null,
    });
    const s = summarizeCountries([
      mk('Japan', '日本', 'jap', 'J1', 50),
      mk('Japan', '日本', 'jap', 'J2', 500),
      mk('Mexico', '墨西哥', 'mex', 'M1', 20),
      mk('Cuba', '古巴', '', 'C1', null),
    ]);
    expect(s.map((c) => c.country)).toEqual(['Japan', 'Mexico', 'Cuba']);
    expect(s[0]).toMatchObject({ count: 2, bestProfit: 500, bestItem: 'J2' });
    expect(s[2]?.bestProfit).toBeNull();
  });
});

describe('海外回收 · 他区更高价提示 bestSellIndex / betterSellHint', () => {
  const mk = (over: Partial<RecycleRow>): RecycleRow => ({
    itemId: 1, name: 'A', type: 'Other', country: 'Mexico', countryCode: 'mex', countryZh: '墨西哥', flag: '🇲🇽',
    shop: 'Shop', sell: 1000, tornSell: null, market: 800, profit: 200, profitPct: 0.25, deltaTorn: null,
    flightMinutes: 24, ...over,
  });

  it('他国回收价更高 → 提示那边的国名 / 店 / 价格 / 差价（2026-12-24 用户需求）', () => {
    const rows = [
      mk({ itemId: 7, country: 'Canada', countryCode: 'can', countryZh: '加拿大', flag: '🇨🇦', shop: 'General Store', sell: 1000 }),
      mk({ itemId: 7, country: 'Japan', countryCode: 'jap', countryZh: '日本', flag: '🇯🇵', shop: 'Black Market', sell: 1400 }),
      mk({ itemId: 7, country: 'UAE', countryCode: 'uae', countryZh: '阿联酋', flag: '🇦🇪', shop: 'Arms Dealer', sell: 1200 }),
    ];
    const idx = bestSellIndex(rows);
    const h = betterSellHint(rows[0], idx);
    expect(h).toEqual({
      country: 'Japan', countryZh: '日本', flag: '🇯🇵', shop: 'Black Market', sell: 1400, gain: 400,
    });
    // 当前行就是全球最高价 → 无提示
    expect(betterSellHint(rows[1], idx)).toBeNull();
    // 同国索引兜底保护（矩阵已按同国取最高，此情形正常不出现）
    const sameCountry = [mk({ itemId: 9, country: 'Mexico', shop: 'A', sell: 100 }), mk({ itemId: 9, country: 'Mexico', shop: 'B', sell: 200 })];
    expect(betterSellHint(sameCountry[0], bestSellIndex(sameCountry))).toBeNull();
  });

  it('并列最高价不提示；索引跨物品互不串扰；静态快照行（market=null）同样参与比较', () => {
    const rows = [
      mk({ itemId: 1, country: 'Canada', countryCode: 'can', countryZh: '加拿大', flag: '🇨🇦', sell: 1000, market: null, profit: null }),
      mk({ itemId: 1, country: 'Japan', countryCode: 'jap', countryZh: '日本', flag: '🇯🇵', sell: 1000, market: null, profit: null }),
      mk({ itemId: 2, country: 'Mexico', sell: 50 }),
      mk({ itemId: 2, country: 'Japan', countryCode: 'jap', countryZh: '日本', flag: '🇯🇵', sell: 70 }),
    ];
    const idx = bestSellIndex(rows);
    // 并列：严格大于才提示，`>` 比较命中谁取决于遍历顺序——并列时双方都无提示
    expect(betterSellHint(rows[0], idx)).toBeNull();
    expect(betterSellHint(rows[1], idx)).toBeNull();
    // 物品 2：在墨西哥只有 $50，提示日本 $70
    expect(betterSellHint(rows[2], idx)).toMatchObject({ country: 'Japan', sell: 70, gain: 20 });
    expect(betterSellHint(rows[3], idx)).toBeNull();
  });
});

describe('海外回收 · 内容脚本匹配地址', () => {
  it('必须匹配现行 Torn 旅行页 page.php?sid=travel（2026-12-18 截图实测；旧 travelagency.php 兼容）', () => {
    const src = readFileSync(fileURLToPath(new URL('../entrypoints/travel-recycle.content.ts', import.meta.url)), 'utf8');
    expect(src).toContain('https://www.torn.com/page.php?sid=travel*');
    expect(src).toContain('https://www.torn.com/travelagency.php*');
  });
});

describe('海外回收 · 静态快照兜底 poolFromCatalogItems', () => {
  it('包内 items.json 形态（对象映射 + shops[].sell）→ 可生成海外矩阵，market 恒 null', () => {
    const pool = poolFromCatalogItems({
      435: { name: 'Dozen White Roses', type: 'Flower', tradable: true, shops: [{ country: 'Switzerland', shop: 'General Store', buy: 950000000, sell: 712500000 }] },
      1: { name: 'Hammer', type: 'Weapon', shops: [{ country: 'Torn', shop: "Big Al's Gun Shop", buy: 75, sell: 50 }] },
      2: { name: 'Broken', type: 'Other', shops: [{ country: 'Mexico', shop: 'Shop', sell: 0 }] },
    }, AS_OF);
    expect(pool.schema).toBe(2);
    const rows = buildRecycleRows(pool);
    expect(rows).toHaveLength(1);
    const r = rows[0];
    expect(r.name).toBe('Dozen White Roses');
    expect(r.country).toBe('Switzerland');
    expect(r.sell).toBe(712500000);
    expect(r.market).toBeNull();
    expect(r.profit).toBeNull();
    expect(r.tornSell).toBeNull();
    expect(poolFromCatalogItems(null, AS_OF).rows).toEqual({});
  });
});
