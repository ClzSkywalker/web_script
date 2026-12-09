// 锁定物品 · 详情载荷内存 LRU（纯函数：只操作传入的 Map，不碰 DOM / 存储 / 网络）
//
// 详情只在用户点开物品时由页面自己发 tt-xhr；不落库（字段随改版变，长期存会误导），
// 锁定时若缓存命中就并入快照并标 source:'detail'（方案 §4.4）。
import type { ParsedDetail } from './parse';

export const DETAIL_CACHE_LIMIT = 60;

export type DetailCache = Map<number, ParsedDetail>;

export function createDetailCache(): DetailCache {
  return new Map<number, ParsedDetail>();
}

/** 命中后挪到队尾（最近使用）；超过上限丢最旧的 */
export function putDetail(cache: DetailCache, detail: ParsedDetail, limit = DETAIL_CACHE_LIMIT): void {
  if (detail.itemId === null) return;
  cache.delete(detail.itemId);
  cache.set(detail.itemId, detail);
  while (cache.size > limit) {
    const oldest = cache.keys().next();
    if (oldest.done) break;
    cache.delete(oldest.value);
  }
}

export function getDetail(cache: DetailCache, itemId: number | null): ParsedDetail | undefined {
  if (itemId === null) return undefined;
  const found = cache.get(itemId);
  if (!found) return undefined;
  cache.delete(itemId);
  cache.set(itemId, found);
  return found;
}
