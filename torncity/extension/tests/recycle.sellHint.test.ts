// 海外回收 · 卖货页「海外更贵」提示单测（索引 / 基准 / 判定 / 文案 / 汇总 / 店名识别）
import { describe, expect, it } from 'vitest';
import { buildPoolRows } from '../lib/itemprices/model';
import {
  buildSellHintIndex, detectShopFromText, hintForItem, knownTornShops, parseRowPrice,
  poolFromCatalogItems, resolveBase, sellHintText, shopNameFromLocation, summarizeSellHints,
} from '../lib/recycle';

const AS_OF = 1_700_000_000_000;

/** 断言非空后取值（避免 lint 禁用的非空断言 !） */
function must<T>(v: T | null): T {
  if (v == null) throw new Error('expected non-null');
  return v;
}

function poolOf(items: unknown[]) {
  return { schema: 2, asOf: AS_OF, rows: buildPoolRows(items, AS_OF) };
}

/** 回收中心样本（2026-12-22 静态快照：Recycling Center 35,000；日本 General Store 37,500） */
const maneki = {
  id: 678, name: 'Maneki Neko', type: 'Plushie',
  value: {
    vendor: { country: 'Torn', name: 'Recycling Center' },
    sell_price: 35000, market_price: 30000,
    shops: [
      { country: 'Torn', shop: 'Recycling Center', sell_price: 35000 },
      { country: 'Japan', shop: 'General Store', sell_price: 37500 },
      { country: 'Mexico', shop: 'General Store', sell_price: 34000 },
    ],
  },
};

const xanax = {
  id: 206, name: 'Xanax', type: 'Drug',
  value: {
    vendor: { country: 'United Kingdom', name: 'Black Market' },
    sell_price: 825000, market_price: 830231,
    shops: [
      { country: 'South Africa', shop: 'Black Market', sell_price: null },
      { country: 'Japan', shop: 'Black Market', sell_price: null },
      { country: 'United Kingdom', shop: 'Black Market', sell_price: null },
    ],
  },
};

const localOnly = {
  id: 999, name: 'Local Only', type: 'Other',
  value: {
    vendor: { country: 'Torn', name: 'Recycling Center' },
    sell_price: 1000, market_price: 0,
    shops: [{ country: 'Torn', shop: 'Recycling Center', sell_price: 1000 }],
  },
};

describe('卖货页海外提示 · 索引构建 buildSellHintIndex', () => {
  it('只收录有海外回收价的物品；海外/本地各自降序', () => {
    const idx = buildSellHintIndex(poolOf([maneki, xanax, localOnly] as unknown[]));
    expect(Object.keys(idx).sort()).toEqual(['206', '678']);
    const m = idx['678'];
    expect(m.name).toBe('Maneki Neko');
    expect(m.torn).toEqual([{ country: 'Torn', shop: 'Recycling Center', sell: 35000 }]);
    expect(m.abroad.map((s) => s.sell)).toEqual([37500, 34000]);
    expect(m.abroad[0]).toEqual({ country: 'Japan', shop: 'General Store', sell: 37500 });
  });

  it('黑市类：shops[] 全 null → vendor（非 Torn）+ 扁平价兜底，torn 为空', () => {
    const idx = buildSellHintIndex(poolOf([xanax] as unknown[]));
    expect(idx['206'].abroad).toEqual([{ country: 'United Kingdom', shop: 'Black Market', sell: 825000 }]);
    expect(idx['206'].torn).toEqual([]);
  });

  it('静态快照兜底同样能建索引（catalog pool 的 sellShops 有值）', () => {
    const pool = poolFromCatalogItems({
      678: { name: 'Maneki Neko', type: 'Plushie', shops: [
        { country: 'Torn', shop: 'Recycling Center', sell: 35000 },
        { country: 'Japan', shop: 'General Store', sell: 37500 },
      ] },
    }, AS_OF);
    const idx = buildSellHintIndex(pool);
    expect(idx['678'].abroad[0].sell).toBe(37500);
    expect(idx['678'].torn[0].sell).toBe(35000);
  });

  it('空池 / 空输入不抛', () => {
    expect(buildSellHintIndex(null)).toEqual({});
    expect(buildSellHintIndex(undefined)).toEqual({});
  });
});

describe('卖货页海外提示 · 基准与判定', () => {
  const idx = buildSellHintIndex(poolOf([maneki, xanax, localOnly] as unknown[]));

  it('当前店按店名精确匹配（Recycling Center）→ 海外更高才提示', () => {
    const h = must(hintForItem(678, idx['678'], 'Recycling Center', null));
    expect(h.base).toBe(35000);
    expect(h.baseShop).toBe('Recycling Center');
    expect(h.best.sell).toBe(37500);
    expect(h.delta).toBe(2500);
    expect(h.deltaPct).toBeCloseTo(2500 / 35000, 6);
    expect(h.countryZh).toBe('日本');
    expect(h.flag).toBe('🇯🇵');
    expect(h.flightMinutes).toBe(213);
    expect(h.abroad.map((s) => s.sell)).toEqual([37500, 34000]);
  });

  it('店名归一（大小写 / 标点差异）也能匹配当前店', () => {
    expect(resolveBase(idx['678'], 'recycling  center', null)).toEqual({ base: 35000, baseShop: 'Recycling Center' });
  });

  it('当前店匹配不到 → 行内价格兜底；行内价也没有 → Torn 本地最高（保守口径）', () => {
    expect(resolveBase(idx['678'], 'Some Other Shop', 30000)).toEqual({ base: 30000, baseShop: 'Some Other Shop' });
    expect(resolveBase(idx['678'], null, null)).toEqual({ base: 35000, baseShop: 'Torn 本地最高' });
    // 行内价（30,000）低于海外（37,500）→ 提示；baseShop 用当前店名或「当前店」
    expect(must(hintForItem(678, idx['678'], null, 30000)).delta).toBe(7500);
  });

  it('海外最高不高于基准 → 不提示（null）；店名匹配优先于行内价', () => {
    expect(hintForItem(678, idx['678'], null, 40000)).toBeNull();   // 行内价 40,000 ≥ 海外 37,500
    expect(hintForItem(678, idx['678'], null, 37500)).toBeNull();   // 相等不提示
    // 当前店匹配成功时以池子店价为准，行内价只作兜底
    expect(must(hintForItem(678, idx['678'], 'Recycling Center', 40000)).base).toBe(35000);
  });

  it('无海外价 / 无物品 / 黑市类本地无基准时不提示', () => {
    expect(hintForItem(999, idx['999'], 'Recycling Center', null)).toBeNull();
    expect(hintForItem(678, undefined, 'Recycling Center', null)).toBeNull();
    // Xanax：torn 为空，行内价 825,000 = 海外价 → 相等不提示；行内价更低时才提示
    expect(hintForItem(206, idx['206'], 'Recycling Center', 825000)).toBeNull();
    expect(must(hintForItem(206, idx['206'], 'Recycling Center', 800000)).delta).toBe(25000);
  });
});

describe('卖货页海外提示 · 文案与汇总', () => {
  const idx = buildSellHintIndex(poolOf([maneki] as unknown[]));
  const h = must(hintForItem(678, idx['678'], 'Recycling Center', null));

  it('徽标：国旗 + 中文国名 + 海外价 + 差价（紧凑格式）', () => {
    const t = sellHintText(h);
    expect(t.badge).toBe('🇯🇵 日本 $37.5k +$2.5k');
  });

  it('悬停明细：各国价降序 + 当前店价 + 差价/百分比 + 航程 + 来源时点', () => {
    const t = sellHintText(h, { sourceNote: '价格池 6h 缓存', asOfText: '12-22 22:00' });
    const lines = t.tooltip.split('\n');
    expect(lines[0]).toBe('海外回收价（单件，未计机票）');
    expect(lines[1]).toBe('🇯🇵 日本 · General Store  $37,500');
    expect(lines[2]).toBe('🇲🇽 墨西哥 · General Store  $34,000');
    expect(lines[3]).toBe('当前店回收价 $35,000（Recycling Center）');
    expect(lines[4]).toBe('多赚 $2,500/件（7.1%） · 标准航班单程 213 分');
    expect(lines[5]).toBe('价格池 6h 缓存 · 数据时点 12-22 22:00');
  });

  it('汇总按行计：行数 / 单件最大 / 按行合计', () => {
    const h2 = { ...h, delta: 1000 };
    expect(summarizeSellHints([h, h2])).toEqual({ rows: 2, maxDelta: 2500, totalDelta: 3500 });
    expect(summarizeSellHints([])).toEqual({ rows: 0, maxDelta: 0, totalDelta: 0 });
  });
});

describe('卖货页海外提示 · 店名与价格识别', () => {
  it('URL → 当前店名（Recycling Center / Big Al\'s；其余 null）', () => {
    expect(shopNameFromLocation('/shops.php', '?step=recyclingcenter')).toBe('Recycling Center');
    expect(shopNameFromLocation('/shops.php', '?step=recyclingcenter&x=1')).toBe('Recycling Center');
    expect(shopNameFromLocation('/shops.php', '?step=recyclingcenterx')).toBeNull();
    expect(shopNameFromLocation('/bigalgunshop.php', '')).toBe("Big Al's Gun Shop");
    expect(shopNameFromLocation('/shops.php', '?ID=1')).toBeNull();
  });

  it('页面文本 → 已知店名（最长优先，避免短名误命中）', () => {
    const known = ['Recycling Center', 'Center', 'Big Al\'s Gun Shop'];
    expect(detectShopFromText('Torn - Recycling Center', known)).toBe('Recycling Center');
    expect(detectShopFromText('Big Al\'s Gun Shop - Sell Items', known)).toBe('Big Al\'s Gun Shop');
    expect(detectShopFromText('Torn - Inventory', known)).toBeNull();
  });

  it('knownTornShops 去重', () => {
    const idx = buildSellHintIndex(poolOf([maneki, xanax] as unknown[]));
    expect(knownTornShops(idx)).toEqual(['Recycling Center']);
  });

  it('行内文本 → 第一个 $ 金额', () => {
    expect(parseRowPrice('Bulletproof Vest $12,500 x2')).toBe(12500);
    expect(parseRowPrice('$1.5m')).toBeNull();       // 非数字形态不猜
    expect(parseRowPrice('no price')).toBeNull();
  });
});
