// 固定信息查询模块 · 查询入口（同步、无副作用）
// 业务代码统一从这里取名字/图片/官方价格，不要再去问 API，也不要各自维护一份表。
// 数据由 loader.ts 在应用启动时加载一次（loadCatalog），本文件只做查询，因此可被纯逻辑层引用。
import type { Catalog, CatalogMeta, ItemInfo, ShopInfo, StockInfo } from './types';
import { buildCatalog, type CatalogSource } from './build';
import { logger } from '../core/log';

const log = logger('catalog');

let current: Catalog | null = null;
let warned = false;

/** 装载（loader / 测试用）；传 null 可清空（测试隔离） */
export function setCatalog(catalog: Catalog | null): void {
  current = catalog;
  warned = false;
}

/** 测试与调试用：由 JSON 载荷直接构造并装载 */
export function installCatalog(src: CatalogSource): Catalog {
  const catalog = buildCatalog(src);
  setCatalog(catalog);
  return catalog;
}

/** 当前句柄；未加载时告警一次并返回 null（调用方退化为 #id，不抛异常炸掉渲染） */
export function getCatalog(): Catalog | null {
  if (!current && !warned) {
    warned = true;
    log.warn('固定信息表尚未加载：请先 await loadCatalog()（应用启动或测试 setup）');
  }
  return current;
}

export const isCatalogReady = (): boolean => current !== null;

export const catalogMeta = (): CatalogMeta | null => getCatalog()?.meta ?? null;
export const catalogItem = (id: unknown): ItemInfo | null => getCatalog()?.item(id) ?? null;
export const catalogStock = (id: unknown): StockInfo | null => getCatalog()?.stock(id) ?? null;
export const catalogShop = (id: unknown): ShopInfo | null => getCatalog()?.shop(id) ?? null;
export const catalogItemName = (id: unknown): string | null => getCatalog()?.itemName(id) ?? null;
export const catalogStockName = (id: unknown): string | null => getCatalog()?.stockName(id) ?? null;
export const catalogShopName = (id: unknown): string | null => getCatalog()?.shopName(id) ?? null;
export const catalogItemImage = (id: unknown): string | null => getCatalog()?.itemImage(id) ?? null;
export const catalogShopPrice = (shopId: unknown, itemId: unknown): number | null =>
  getCatalog()?.shopPrice(shopId, itemId) ?? null;
/** 官方回收价（能卖给 NPC 商店的物品才有，其余 null） */
export const catalogItemSellPrice = (id: unknown): number | null => catalogItem(id)?.sellPrice ?? null;
/** 官方买入价（NPC 商店售价，非卖品 null；按商店区分时用 catalogShopPrice） */
export const catalogItemBuyPrice = (id: unknown): number | null => catalogItem(id)?.buyPrice ?? null;
