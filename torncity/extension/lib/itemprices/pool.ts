// 物品价格池 · 取数（行情唯一真相源；需求见 docs/物品价格/需求文档.md §4）
//
// 刷新整池 = 1 次全量 /v2/torn/items（gen-catalog 同款端点，~1500 条），
// 走 core/cache 的单飞 / 失败降级旧值 / storeIf 防空池落盘，TTL 6h。
// catalog 静态价降级为兜底（D4 职责划线：目录静态、行情动态）——名称兜底链也在这里：
// 池子 name（接口永远最新，覆盖官方改名）→ catalog name（池子未就绪 / 无 key）→ #id。
import { API } from '../core/api';
import { defineCache } from '../core/cache';
import { CACHE_POLICIES } from '../core/cachePolicies';
import { catalogItemName } from '../catalog/store';
import { buildPoolRows, isPoolCurrent, PRICE_POOL_SCHEMA, type PricePool } from './model';

const pricePool = defineCache<PricePool>('items:pricePool', CACHE_POLICIES['items:pricePool']);

export interface PoolSnapshot {
  pool: PricePool;
  /** 是否在 6h 新鲜期内（false = 旧值降级 / 过期，UI 标「旧」） */
  fresh: boolean;
}

async function loadPool(): Promise<PricePool> {
  const j = await API.v2('/torn/items') as { items?: unknown };
  const rows = buildPoolRows(j.items ?? [], Date.now());
  if (!Object.keys(rows).length) throw new Error('官方物品目录为空（响应无 items）');
  return { schema: PRICE_POOL_SCHEMA, asOf: Date.now(), rows };
}

/** 拉价格池（6h 内 0 请求；force = 手动刷新，单飞合并并发调用）。
 *  旧结构缓存（无 schema / 缺分店明细）不算命中：自动重拉一次（失败仍按旧值降级，下游自判）。 */
export async function getPricePool(opts: { force?: boolean } = {}): Promise<PoolSnapshot> {
  let hit = await pricePool.getOrLoad(undefined, loadPool, { force: opts.force === true });
  if (!isPoolCurrent(hit.value)) {
    hit = await pricePool.getOrLoad(undefined, loadPool, { force: true });
  }
  return { pool: hit.value, fresh: hit.fresh };
}

/**
 * 名称兜底链：池子 name → catalog name → #id。
 * 池子的 name 是官方响应原文（含新物品），catalog 是随包快照——池子优先能覆盖官方罕见的改名。
 */
export function poolName(pool: PricePool | null, id: number): string {
  const row = pool?.rows[String(id)];
  const fromPool = row?.name;
  if (fromPool && !fromPool.startsWith('#')) return fromPool;
  return catalogItemName(id) ?? fromPool ?? `#${id}`;
}
