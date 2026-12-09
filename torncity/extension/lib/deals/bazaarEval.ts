// 扫货域 · bazaar 侧栏后台评定（IO 层：只读扩展 IndexedDB + catalog，零网络请求）
// 内容脚本在 torn.com 源，读不到扩展源的 IndexedDB——评定统一走 SW 的 runtime 消息。
import { DB, getSetting } from '../core/db';
import { catalogItemSellPrice, loadCatalog } from '../catalog';
import { DEFAULT_SETTINGS, type DealsItem, type DealsSettings } from './types';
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
  // 官方回收价的唯一权威源 = catalog 的 shops 派生价（O1 已剔除废弃 sell_price 字段的幽灵价）。
  // ⚠️ 绝不能用挂单行的 sell：实测 Box of Medical Supplies 挂单行给 300000，但详情 Sell:N/A、
  //    catalog sellPrice=null——挂单 sell 不是 NPC 回收价，用它就会虚报利润。
  // catalog 不可回收（null）→ catalogSell=null → 判定层直接跳过，不用任何值补。
  await loadCatalog();
  const enriched = rows.map((r) => ({ ...r, catalogSell: catalogItemSellPrice(r.itemId) }));
  const poolMap = new Map(pool.map((i) => [i.itemId, i]));
  return evaluateBazaarRows(enriched, poolMap, settings, settings.profiles.A?.minProfit ?? 1_000);
}
