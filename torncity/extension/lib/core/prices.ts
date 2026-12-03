// 公共价格模块 —— 全局唯一市场价取数入口（训练规划 / 经济收益共用同一数据源）
// 数据源：v2 /market/{id}/itemmarket、/market/pointsmarket（官方只读，走 API 客户端 1000ms 串行限速）
// 缓存：统一走 core/cache（内存 + IndexedDB cache 表，1h TTL、并发单飞、失败降级旧值）；
//       本模块只负责取数与解析，不再自己维护内存表 / 持久化行（v0.6.27 收敛）
import { API, type TornJson } from './api';
import { defineCache } from './cache';
import { CACHE_POLICIES } from './cachePolicies';

export const XAN_ITEM_ID = 206; // Xanax 物品 ID（经典口径；swagger 核对项见需求 §9）

export interface PriceRec { price: number | null; ts: number; source: 'market' | 'cache' }

const itemPrices = defineCache<number>('prices:item', CACHE_POLICIES['prices:item']);
const pointsPrices = defineCache<number>('prices:points', CACHE_POLICIES['prices:points']);

/**
 * 从 v2 market 响应中提取最低挂单价（纯函数，可测）。
 * 防御性递归：兼容 {listings:[…]} / 裸数组 / 包裹层变体；单价字段为 `price` 或 `cost`
 * （2026-11-29 实测：itemmarket 用 price，pointsmarket 用 cost；`total_cost` 为整单价，
 * 精确匹配字段名自然排除）。取全部正单价的最小值。
 */
export function parseLowestPrice(j: TornJson): number | null {
  let best: number | null = null;
  const visit = (v: unknown, depth: number): void => {
    if (v == null || depth > 6) return;
    if (Array.isArray(v)) {
      for (const x of v) visit(x, depth + 1);
      return;
    }
    if (typeof v === 'object') {
      const o = v as Record<string, unknown>;
      let p = Number(o.price);
      if (!Number.isFinite(p) || p <= 0) p = Number(o.cost);
      if (Number.isFinite(p) && p > 0 && (best === null || p < best)) best = p;
      for (const x of Object.values(o)) visit(x, depth + 1);
    }
  };
  visit(j, 0);
  return best;
}

/** 取一次价 → PriceRec：现取的标 market，命中缓存或降级旧值的标 cache（UI 据此显示「X 前更新」） */
async function resolve(
  cache: typeof itemPrices,
  key: string,
  fetchJson: () => Promise<TornJson>,
): Promise<PriceRec> {
  try {
    const hit = await cache.getOrLoad(key, async () => {
      const price = parseLowestPrice(await fetchJson());
      if (price == null) throw new Error('响应中没有可识别的价格字段');
      return price;
    });
    return { price: hit.value, ts: hit.ts, source: hit.origin === 'load' ? 'market' : 'cache' };
  } catch {
    // 取不到且没有可用旧值：price null，由 UI 引导手填
    return { price: null, ts: 0, source: 'cache' };
  }
}

/** 物品市场最低价（v2 /market/{id}/itemmarket） */
export function getItemPrice(itemId: number): Promise<PriceRec> {
  const id = Math.floor(Number(itemId));
  if (!Number.isFinite(id) || id <= 0) return Promise.resolve({ price: null, ts: 0, source: 'cache' });
  return resolve(itemPrices, String(id), () => API.v2(`/market/${id}/itemmarket`));
}

/** 点数市场最低价（v2 /market/pointsmarket） */
export function getPointsPrice(): Promise<PriceRec> {
  return resolve(pointsPrices, '', () => API.v2('/market/pointsmarket'));
}
