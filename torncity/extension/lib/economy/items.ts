// 经济收益模块 · 物品元数据与估值（需求 §4：单价 = max(官方回收价, 官方估值 Value)）
// 官方回收价与名字：共享固定信息模块 lib/catalog（public/data/catalog/items.json，离线查，零请求零失败）。
// Value（游戏物品弹窗里那个 Value，官方算的市值）：/v2/torn/{ids}/items 的 value.market_price，
// 每批 50 个 id、6h 缓存——它会变，所以不进 catalog 快照，只在运行时取。
// 不取 /market/{id}/itemmarket 的最低挂单：那是「现在能买到的最便宜一条」，既容易被钓鱼单拉低，
// 也不是玩家在游戏里看到的市值（用户口径：用弹窗里的 Value）。
// 缓存统一走 core/cache（v0.6.27）：逐物品一条（`econ:itemValue` / `econ:quote`），不再整表读改写。
import { API } from '../core/api';
import { defineCache } from '../core/cache';
import { CACHE_POLICIES } from '../core/cachePolicies';
import { catalogItemName, catalogItemSellPrice } from '../catalog/store';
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
  official: number | null;    // 官方回收价（NPC 商店最高回收价，来自 catalog）
  market: number | null;      // 官方估值 Value（value.market_price，会变，6h 缓存）
  ts: number;                 // market 的取值时间
}

/** 官方估值 Value（唯一会变的部分，逐物品缓存；取不到价不落盘） */
const itemValue = defineCache<number>('econ:itemValue', CACHE_POLICIES['econ:itemValue']);

const maxSell = (shops: unknown): number | null => {
  if (!Array.isArray(shops)) return null;
  let best: number | null = null;
  for (const s of shops) {
    const p = Number((s as { sell_price?: unknown })?.sell_price);
    if (Number.isFinite(p) && p > 0 && (best === null || p > best)) best = p;
  }
  return best;
};

/** catalog 里的名字与官方回收价（离线）；取不到返回 null */
function fromCatalog(id: number): { name: string; official: number | null } | null {
  const name = catalogItemName(id);
  if (!name) return null;
  return { name, official: catalogItemSellPrice(id) };
}

/**
 * 批量取物品元数据（名字 / 官方回收价 / Value）。
 * 名字与官方回收价来自 catalog（离线）；Value 只能来自 API，每批 50 个 id、6h 缓存。
 */
export async function loadItemMeta(ids: number[]): Promise<Map<number, ItemMeta>> {
  const out = new Map<number, ItemMeta>();
  const cached = await itemValue.getMany(ids.map(String));
  const need: number[] = [];
  for (const id of ids) {
    const loc = fromCatalog(id);
    const hit = cached.get(String(id));
    const fresh = hit?.fresh ? hit : null;
    // catalog 优先于任何缓存：它是随扩展打包的官方快照，先查它既能省掉名字与官方价的请求，
    // 也不会被旧版本写坏的缓存（official 为 null 的行）挡住。
    const base: ItemMeta | null = loc
      ? { id, name: loc.name, official: loc.official, market: fresh?.value ?? null, ts: fresh?.ts ?? 0 }
      : fresh ? { id, name: `#${id}`, official: null, market: fresh.value, ts: fresh.ts } : null;
    if (base) out.set(id, base);
    if (base?.market == null) need.push(id);   // Value 缺了（或过期）才值得请求
  }
  for (let i = 0; i < need.length; i += 50) {
    const batch = need.slice(i, i + 50);
    try {
      const j = await API.v2(`/torn/${batch.join(',')}/items`) as { items?: unknown[] };
      const items = Array.isArray(j.items) ? j.items : [];
      for (const raw of items) {
        const it = raw as { id?: number; name?: string; type?: string; value?: { shops?: unknown; sell_price?: unknown; market_price?: unknown } };
        const id = Number(it.id);
        if (!Number.isFinite(id)) continue;
        const shopsSell = maxSell(it.value?.shops);
        const legacySell = Number(it.value?.sell_price);
        const netOfficial = shopsSell ?? (Number.isFinite(legacySell) && legacySell > 0 ? legacySell : null);
        const marketValue = Number(it.value?.market_price);
        const market = Number.isFinite(marketValue) && marketValue > 0 ? marketValue : null;
        if (market == null) continue;            // 无价不落缓存（否则 6h 内一直是「无价」）
        const prev = out.get(id);
        const meta: ItemMeta = {
          id,
          name: prev?.name ?? it.name ?? `#${id}`,
          official: prev?.official ?? netOfficial,
          market,
          ts: Date.now(),
        };
        out.set(id, meta);
        await itemValue.set(String(id), market);  // 只写这一条，不再整表重写
      }
    } catch (e) {
      // 单批失败：该批物品本轮无元数据、估值退化为「无价」——留一条 debug，否则用户只能看到「无价」猜原因
      log.debug('物品元数据批次失败（估值退化为兜底）', e);
    }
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
 * 两条腿都有缓存（官方价离线、Value 6h），所以一次打开页面最多 5 个请求（每批 50 个 id）。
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
