// 扫货域 · bazaar 侧栏后台评定（IO 层：只读扩展 IndexedDB + catalog + 价格池，零网络请求）
// 内容脚本在 torn.com 源，读不到扩展源的 IndexedDB——评定统一走 SW 的 runtime 消息。
import { DB, getSetting } from '../core/db';
import { catalogItemSellPrice, catalogItemShopSell, loadCatalog } from '../catalog';
import { loadFreshSellBasis } from '../app/dealsBasis';
import { DEFAULT_SETTINGS, type DealsItem, type DealsSettings } from './types';
import { basisHasData, basisIn, type SellBasis } from './countryFilter';
import { buildCatalogBasis } from './poller';
import { evaluateBazaarRows, MSG_BAZAAR_EVAL, type BazaarDeal, type BazaarRow } from './bazaarAssist';

export interface BazaarEvalRequest {
  type: typeof MSG_BAZAAR_EVAL;
  rows: BazaarRow[];
}
export interface BazaarEvalResponse {
  deals?: BazaarDeal[];
  error?: string;
}

/** 评定当前 bazaar 页商品：池内走物品归属配置的展示门槛，池外走实时 NPC 回收价 */
export async function evaluateBazaar(rows: BazaarRow[]): Promise<BazaarDeal[]> {
  if (!Array.isArray(rows) || rows.length === 0) return [];
  await DB.init();
  const [saved, pool] = await Promise.all([
    getSetting<DealsSettings>('deals.settings'),
    DB.getAll<DealsItem>('deals_items'),
  ]);
  const settings: DealsSettings = { ...DEFAULT_SETTINGS, ...(saved ?? {}) };
  // 官方回收价的唯一权威源 = 官方 shops 派生价（O1 已剔除废弃 sell_price 字段的幽灵价）。
  // ⚠️ 绝不能用挂单行的 sell：实测 Box of Medical Supplies 挂单行给 300000，但详情 Sell:N/A、
  //    catalog sellPrice=null——挂单 sell 不是 NPC 回收价，用它就会虚报利润。
  // catalog 不可回收（null）→ catalogSell=null → 判定层直接跳过，不用任何值补。
  await loadCatalog();
  // 回收基准矩阵：价格池新鲜源优先（6h 缓存，与扫货页配置 A 同源），不可用退回 catalog 静态快照。
  // 白名单内最高回收价 + 出处（国家/店名）作为 bestRecycle 注入每行（展示「在哪个地方卖最高」）。
  const ids = [...new Set(rows.map((r) => r.itemId))];
  let basis: SellBasis | null = null;
  try { basis = await loadFreshSellBasis(); } catch { basis = null; }
  if (!basisHasData(basis)) basis = buildCatalogBasis(ids);
  const whitelist = settings.recoveryCountries;
  const enriched = rows.map((r) => {
    const catalogSell = catalogItemSellPrice(r.itemId);
    const rowsOfItem = basis?.get(r.itemId);
    const hasItem = !!rowsOfItem && rowsOfItem.length > 0;
    const hit = hasItem ? basisIn(basis, r.itemId, whitelist) : null;
    const shopSell = catalogItemShopSell(r.itemId);
    // basis 有该物品 → 以白名单取高结果为准（准入不过 = null，不产机会，与扫货页配置 A 一致）；
    // basis 无该物品数据（如黑市类 shops 全 null）→ 回落 catalog 主城价（地点 Torn + 主城最高店名）
    const bestRecycle = hasItem
      ? (hit ? { value: hit.value, country: hit.country, shop: hit.shop } : null)
      : (catalogSell != null ? { value: catalogSell, country: 'Torn', shop: shopSell?.shop ?? null } : null);
    return { ...r, catalogSell, bestRecycle };
  });
  const poolMap = new Map(pool.map((i) => [i.itemId, i]));
  return evaluateBazaarRows(enriched, poolMap, settings, settings.profiles.A?.minProfit ?? 1_000);
}
