// 经济收益模块 · 物品元数据与估值（需求 §4：单价 = max(官方回收价, 官方估值 Value)）
// 名字 / 官方回收价 / Value 统一来自物品价格池 lib/itemprices：全量 /torn/items 一次拉全站、6h 缓存；
// 回收价口径 = Torn 本地店 → 海外最高店 → 官方 vendor 扁平价（黑市类物品不再丢回收价），见 docs/物品价格/需求文档.md。
// catalog（lib/catalog）降级为兜底：池子不可用（首次安装 + 断网 / 限速）时用静态快照的官方价。
// 不取 /market/{id}/itemmarket 的最低挂单：那是「现在能买到的最便宜一条」，既容易被钓鱼单拉低，
// 也不是玩家在游戏里看到的市值（用户口径：用弹窗里的 Value）。
// 逐物品估值结果仍走 econ:quote 缓存（无价不落盘）；逐物品的 econ:itemValue 已被价格池取代退役（2026-12-09）。
import { API } from '../core/api';
import { defineCache } from '../core/cache';
import { CACHE_POLICIES } from '../core/cachePolicies';
import { catalogItemName, catalogItemSellPrice } from '../catalog/store';
import { getPricePool, poolName } from '../itemprices/pool';
import type { PricePool } from '../itemprices/model';
import type { ItemQuote } from './types';
import { logger } from '../core/log';

const log = logger('economy');

/**
 * 点数单价（估值用）。不用「最低挂单」：点市场经常挂 1 点的钓鱼单（实测 3,547 vs 市价 33,547），
 * 取「数量 ≥ 10 的挂单单价中位数」更能代表真实成交价。1 次请求，缓存 1h。
 */
const pointsPrice = defineCache<number>('econ:pointsPrice', CACHE_POLICIES['econ:pointsPrice']);

export async function getPointsUnitPrice(): Promise<number | null> {
  try {
    const hit = await pointsPrice.getOrLoad(undefined, async () => {
      const j = await API.v2('/market/pointsmarket') as { pointsmarket?: { quantity?: number; cost?: number }[] };
      const rows = (j.pointsmarket ?? []).filter((r) => Number(r.quantity) >= 10)
        .map((r) => Number(r.cost)).filter((n) => Number.isFinite(n) && n > 0).sort((a, b) => a - b);
      const price = rows.length
        ? rows[Math.floor(rows.length / 2)]
        : (j.pointsmarket ?? []).map((r) => Number(r.cost)).filter((n) => n > 0).sort((a, b) => a - b)[0] ?? null;
      if (price == null) throw new Error('点市场没有可用的挂单');
      return price;
    });
    return hit.value;
  } catch {
    return null;
  }
}

export interface ItemMeta {
  id: number;
  name: string;
  official: number | null;    // 官方回收价（价格池：Torn 本地店 → 海外最高店 → vendor 扁平价；catalog 兜底）
  market: number | null;      // 官方估值 Value（value.market_price，池子 6h 统一刷新）
  ts: number;                 // 池子的拉取时刻（market 的取值时间）
}

/** catalog 里的名字与官方回收价（离线快照，池子不可用时的兜底） */
function fromCatalog(id: number): { name: string; official: number | null } | null {
  const name = catalogItemName(id);
  if (!name) return null;
  return { name, official: catalogItemSellPrice(id) };
}

/**
 * 批量取物品元数据（名字 / 官方回收价 / Value）——全部读价格池（全量 1 请求 / 6h，单飞），
 * 不再逐物品按批打 API。池子不可用时 official 退 catalog 快照、market 置 null（估值显示「无价」，
 * 与旧实现的兜底下限一致；quoteCache 的「无价不落盘」语义保证下一轮还会重试）。
 */
export async function loadItemMeta(ids: number[]): Promise<Map<number, ItemMeta>> {
  const out = new Map<number, ItemMeta>();
  let pool: PricePool | null = null;
  try {
    pool = (await getPricePool()).pool;
  } catch (e) {
    log.debug('价格池不可用，估值退化为 catalog 兜底', e);
  }
  for (const id of ids) {
    const row = pool?.rows[String(id)];
    const loc = fromCatalog(id);
    out.set(id, {
      id,
      name: poolName(pool, id),
      official: row?.recycle ?? loc?.official ?? null,
      market: row?.market ?? null,
      ts: pool?.asOf ?? 0,
    });
  }
  return out;
}

/** 单价：官方回收价与官方估值 Value 取高；只有一边就用那一边 */
export function unitPriceOf(official: number | null, market: number | null): number | null {
  if (official != null && market != null) return Math.max(official, market);
  return official ?? market ?? null;
}

/** 逐物品估值缓存（算出来才写，无价不落盘） */
const quoteCache = defineCache<ItemQuote>('econ:quote', CACHE_POLICIES['econ:quote']);

/**
 * 解析一组物品的估值：单价 = max(官方回收价, 官方估值 Value)，只有一边就用那一边。
 * 元数据全部来自价格池（6h 内 0 请求），所以一次打开页面通常 0 个行情请求。
 * onProgress 用于页面展示进度（n/total）。
 */
export async function resolveQuotes(ids: number[], onProgress?: (done: number, total: number) => void): Promise<Map<number, ItemQuote>> {
  const uniq = [...new Set(ids.filter((n) => Number.isFinite(n) && n > 0))];
  onProgress?.(0, uniq.length);
  const meta = await loadItemMeta(uniq);
  const out = new Map<number, ItemQuote>();
  const cached = await quoteCache.getMany(uniq.map(String));
  const fresh: ItemQuote[] = [];
  let done = 0;
  for (const id of uniq) {
    const hit = cached.get(String(id));
    // 只有「真的估出价」的缓存才算命中：曾经把 null 价也缓存 6 小时，一次限速 / 断网 /
    // 中途关页面就会让一批物品在 6 小时里一直显示「无价」（用户看到的犯罪物品无价就是这个）。
    if (hit?.fresh && hit.value.unitPrice != null) {
      out.set(id, hit.value);
      onProgress?.(++done, uniq.length);
      continue;
    }
    const m = meta.get(id);
    const official = m?.official ?? null;
    const market = m?.market ?? null;
    const unitPrice = unitPriceOf(official, market);
    const quote: ItemQuote = {
      itemId: id,
      name: m?.name ?? `#${id}`,
      official,
      market,
      unitPrice,
    };
    out.set(id, quote);
    if (quote.unitPrice != null) fresh.push(quote);   // 无价的别落缓存，下次进来要重新取
    onProgress?.(++done, uniq.length);
  }
  if (fresh.length) await Promise.all(fresh.map((q) => quoteCache.set(String(q.itemId), q)));
  return out;
}
