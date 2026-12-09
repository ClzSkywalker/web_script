// 固定信息查询模块 · 纯构造层
// 把四个 JSON 文件编译成带 Map 索引的 Catalog；不做任何网络/存储/DOM 访问，测试与业务都直接调用。
import type {
  Catalog, CityshopsFile, ItemInfo, ItemsFile, MetaFile, RawItem, StockInfo, StocksFile, ShopInfo,
} from './types';

/** 数字 id 归一：'206' / 206 → 206；非数字、NaN、空串 → null */
const toId = (id: unknown): number | null => {
  if (typeof id === 'number') return Number.isFinite(id) ? id : null;
  if (typeof id === 'string' && id.trim()) {
    const n = Number(id);
    return Number.isFinite(n) ? n : null;
  }
  return null;
};

/** 官方回收价 = 主城 Torn 各店收购价最高者；主城无店收购 → null。海外价只留在 shops[]，在主城卖不到，不作基准 */
const deriveShopSell = (raw: RawItem): ItemInfo['shopSell'] => {
  let best: ItemInfo['shopSell'] = null;
  for (const s of raw.shops ?? []) {
    if (s.country !== 'Torn' || s.sell === null || !s.shop) continue;
    if (!best || s.sell > best.price) best = { price: s.sell, country: s.country, shop: s.shop };
  }
  return best;
};

/** 官方买入价 = 各店售价最低者；无店出售 → null */
const deriveBuyPrice = (raw: RawItem): number | null => {
  let min: number | null = null;
  for (const s of raw.shops ?? []) {
    if (s.buy === null) continue;
    if (min === null || s.buy < min) min = s.buy;
  }
  return min;
};

export interface CatalogSource {
  items: ItemsFile;
  stocks: StocksFile;
  shops: CityshopsFile;
  meta: MetaFile;
}

/**
 * 由 JSON 载荷构造查询句柄。
 * 条目 id 一律来自 JSON 的键（官方 id），非数字键直接跳过，不猜测。
 */
/** 官方 details 防御性归一：kind 与 type 对不上、或 base_stats 不全是数字 → null（手改过的 JSON 不把查询层带崩）。
 *  规范原文：只有 Weapon / Armor 有 details，其余类型官方返回 null；这里按 type 反查，类型不符一律丢弃。 */
function normalizeItemDetails(raw: RawItem['details'], type: string | null): ItemInfo['details'] {
  if (!raw || typeof raw !== 'object') return null;
  const expect = type === 'Weapon' ? 'weapon' : type === 'Armor' ? 'armor' : null;
  if (!expect || raw.kind !== expect) return null;
  const stats = (raw as { baseStats?: unknown }).baseStats;
  if (!stats || typeof stats !== 'object') return null;
  const s = stats as Record<string, unknown>;
  if (![s.damage, s.accuracy, s.armor].every((n) => typeof n === 'number' && Number.isFinite(n))) return null;
  const baseStats = { damage: s.damage as number, accuracy: s.accuracy as number, armor: s.armor as number };
  if (raw.kind === 'weapon') {
    const ammo = raw.ammo && typeof raw.ammo === 'object' ? raw.ammo : null;
    return {
      kind: 'weapon',
      baseStats,
      category: raw.category ?? null,
      stealth: typeof raw.stealth === 'number' ? raw.stealth : null,
      ammo: ammo
        ? {
          name: String(ammo.name ?? ''),
          rounds: Number(ammo.rounds) || 0,
          rofMin: Number(ammo.rofMin) || 0,
          rofMax: Number(ammo.rofMax) || 0,
        }
        : null,
      mods: Array.isArray(raw.mods) ? raw.mods.filter((m) => Number.isFinite(m)) : [],
    };
  }
  if (raw.kind === 'armor') {
    return {
      kind: 'armor',
      baseStats,
      coverage: Array.isArray(raw.coverage)
        ? raw.coverage.filter((c) => c && typeof c.name === 'string' && Number.isFinite(c.value))
        : [],
    };
  }
  return null;
}

export function buildCatalog(src: CatalogSource): Catalog {
  const itemImageOf = (id: number, raw?: RawItem): string => {
    const override = src.meta.imageOverrides?.[String(id)];
    if (override) return override;
    return src.meta.itemImageRule.replace('{id}', String(id));
  };

  const items = new Map<number, ItemInfo>();
  for (const [key, raw] of Object.entries(src.items.items ?? {})) {
    const id = toId(key);
    if (id === null) continue;
    const shopSell = deriveShopSell(raw);
    items.set(id, {
      id, ...raw,
      // 老快照（schema 2）没有这两个字段：统一补 null，查询层不用判 undefined
      description: raw.description ?? null,
      details: normalizeItemDetails(raw.details, raw.type),
      buyPrice: deriveBuyPrice(raw),
      sellPrice: shopSell?.price ?? null,
      shopSell,
      image: itemImageOf(id, raw),
    });
  }

  const stocks = new Map<number, StockInfo>();
  for (const [key, raw] of Object.entries(src.stocks.stocks ?? {})) {
    const id = toId(key);
    if (id === null) continue;
    stocks.set(id, { id, ...raw });
  }

  const shops = new Map<number, ShopInfo>();
  for (const [key, raw] of Object.entries(src.shops.shops ?? {})) {    const id = toId(key);
    if (id === null) continue;
    const prices: Record<number, number> = {};
    for (const [itemKey, price] of Object.entries(raw.items ?? {})) {
      const itemId = toId(itemKey);
      if (itemId !== null && Number.isFinite(price)) prices[itemId] = price;
    }
    shops.set(id, { id, name: raw.name, items: prices });
  }

  const lookup = <T>(map: Map<number, T>, id: unknown): T | null => {
    const n = toId(id);
    return n === null ? null : map.get(n) ?? null;
  };

  return {
    meta: {
      generatedAt: src.meta.generatedAt,
      counts: {
        items: Object.keys(src.items.items ?? {}).length,
        stocks: Object.keys(src.stocks.stocks ?? {}).length,
        shops: Object.keys(src.shops.shops ?? {}).length,
      },
      itemImageRule: src.meta.itemImageRule,
    },
    item: (id) => lookup(items, id),
    stock: (id) => lookup(stocks, id),
    shop: (id) => lookup(shops, id),
    itemName: (id) => lookup(items, id)?.name ?? null,
    stockName: (id) => lookup(stocks, id)?.name ?? null,
    shopName: (id) => lookup(shops, id)?.name ?? null,
    itemImage: (id) => lookup(items, id)?.image ?? null,
    shopPrice: (shopId, itemId) => {
      const shop = lookup(shops, shopId);
      const n = toId(itemId);
      if (!shop || n === null) return null;
      return shop.items[n] ?? null;
    },
    allItems: () => [...items.values()],
    allStocks: () => [...stocks.values()],
    allShops: () => [...shops.values()],
  };
}

/** 主城回收价覆盖率（快照健康度）：旧版扁平快照缺 shops → 全表 null；上游改版可能整表空 shops。 */
export function tornSellCoverage(catalog: Catalog): { items: number; sellable: number } {
  const items = catalog.allItems();
  return { items: items.length, sellable: items.filter((i) => i.sellPrice !== null).length };
}
