// 固定信息查询模块 · 查询入口（同步、无副作用）
// 业务代码统一从这里取名字/图片/官方价格，不要再去问 API，也不要各自维护一份表。
// 数据由 loader.ts 在应用启动时加载一次（loadCatalog），本文件只做查询，因此可被纯逻辑层引用。
import { ref } from 'vue';
import type { Catalog, CatalogMeta, ItemInfo, ShopInfo, StockInfo } from './types';
import { buildCatalog, type CatalogSource } from './build';
import { logger } from '../core/log';

const log = logger('catalog');

let current: Catalog | null = null;
let warned = false;

/**
 * 装载版本号。所有查询函数内部都会读它，所以调用方（computed / render）自动建立依赖：
 * 固定信息表**后置加载**完成后，依赖名称的地方自动重算，不需要在每个调用点手动 watch。
 * 这是「首帧不等 520KB JSON」能成立的全部机制（方案见 docs/总仪表盘/首屏快照-技术方案.md §6 第二批）。
 */
export const catalogVersion = ref(0);

/** 装载（loader / 测试用）；传 null 可清空（测试隔离） */
export function setCatalog(catalog: Catalog | null): void {
  current = catalog;
  warned = false;
  catalogVersion.value++;   // 通知所有依赖方重算
}

/** 测试与调试用：由 JSON 载荷直接构造并装载 */
export function installCatalog(src: CatalogSource): Catalog {
  const catalog = buildCatalog(src);
  setCatalog(catalog);
  return catalog;
}

/** 当前句柄；未加载时返回 null（调用方退化为 #id，不抛异常炸掉渲染） */
export function getCatalog(): Catalog | null {
  void catalogVersion.value;   // 建立响应式依赖（非响应式上下文里就是读一次，无副作用）
  if (!current && !warned) {
    warned = true;
    // 降为 debug：main.ts 的 `void loadCatalog()` 是后置加载，首帧前必然会有一次未就绪查询，
    // 这是设计内的降级（名称退化为 #id，装载后由 catalogVersion 驱动自动重算），不是漏 await
    log.debug('固定信息表尚未加载，名称暂时退化为 #id（装载后自动重算）');
  }
  return current;
}

export const isCatalogReady = (): boolean => {
  void catalogVersion.value;   // 同上：被 computed 使用时能在装载后自动翻转
  return current !== null;
};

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
