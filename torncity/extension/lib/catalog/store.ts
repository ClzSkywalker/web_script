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
  // 旧版快照（扁平 sellPrice 时代）没有 shops 字段：派生出的回收价全为 null，配置 A 会整体失效。
  // 这不是兼容场景而是迁移提醒——重新生成一次即恢复：TORN_API_KEY=xxx node scripts/gen-catalog.mjs --only items
  const rows = Object.values(src.items.items ?? {});
  if (rows.length > 0 && !rows.some((r) => Array.isArray(r.shops))) {
    log.warn('物品表为旧版快照（缺 shops 字段），官方回收价不可用；请执行 TORN_API_KEY=xxx node scripts/gen-catalog.mjs --only items 重新生成');
  }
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
/** 官方回收价 = 主城 Torn 各店收购价最高者（shops 派生）；主城无店收购 → null（游戏内 Sell: N/A） */
export const catalogItemSellPrice = (id: unknown): number | null => catalogItem(id)?.sellPrice ?? null;
/** 官方买入价（各店售价最低者，shops 派生；按单店区分时用 catalogShopPrice） */
export const catalogItemBuyPrice = (id: unknown): number | null => catalogItem(id)?.buyPrice ?? null;
/** 主城回收价出处（哪家店给得最高），UI 溯源用；主城无店收购 → null */
export const catalogItemShopSell = (id: unknown): ItemInfo['shopSell'] => catalogItem(id)?.shopSell ?? null;

/**
 * 某物品「官方国名 → 该国最高收购价」（含主城 Torn；只看 sell > 0 的店）。
 * 回收国家白名单的 catalog 兜底基准从这里取；无店收购的物品返回空对象。
 */
export function catalogItemSellByCountry(id: unknown): Record<string, number> {
  const out: Record<string, number> = {};
  for (const s of catalogItem(id)?.shops ?? []) {
    if (!s || !s.country || s.sell == null || !(s.sell > 0)) continue;
    const cur = out[s.country] ?? 0;
    if (s.sell > cur) out[s.country] = s.sell;
  }
  return out;
}
