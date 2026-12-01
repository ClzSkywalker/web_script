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
    items.set(id, { id, ...raw, image: itemImageOf(id, raw) });
  }

  const stocks = new Map<number, StockInfo>();
  for (const [key, raw] of Object.entries(src.stocks.stocks ?? {})) {
    const id = toId(key);
    if (id === null) continue;
    stocks.set(id, { id, ...raw });
  }

  const shops = new Map<number, ShopInfo>();
  for (const [key, raw] of Object.entries(src.shops.shops ?? {})) {
    const id = toId(key);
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
