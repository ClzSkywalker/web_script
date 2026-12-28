// 扫货域 · 卖家点击置灰（纯函数，Node 可测）—— 需求 D26 / 技术文档 §7.1
// 2026-12-27 用户要求：扫货页点过卖家 bazaar 的用户置灰，1 分钟后若扫到他的新物品则解除。
// 口径：
//  · 点击后 1 分钟内一律置灰（即使中途扫到新挂单也等满 1 分钟再亮）；
//  · 满 1 分钟后，若该卖家出现点击时没有的新物品（快照里扫到新的 itemId）→ 解除置灰，按正常机会展示；
//  · 没有新物品则保持置灰，直到扫到新物品为止（已处理过的老物品不再反复亮起）。
// 点击记录由 store 持久化到 chrome.storage.local（不进配置同步 / 备份）。
import type { ListingsSnapshot } from './types';

/** 点击后至少置灰的时长（ms） */
export const SELLER_CLICK_GREY_MS = 60_000;
/** 点击记录保留上限（ms）：超过后自动清理，避免长期堆积 */
export const SELLER_CLICK_TTL_MS = 24 * 3_600_000;

export interface SellerClickMark {
  /** 点击时刻（ms） */
  clickedAt: number;
  /** 点击时该卖家在快照里已有的物品 ID（itemId），用于判断之后是否扫到它的新物品 */
  baseline: number[];
}

/** key = sellerId（字符串形式，便于 JSON 持久化） */
export type SellerClickMarks = Record<string, SellerClickMark>;

/** 采集某卖家当前全部快照里已有的物品 ID，作为「点击时已知」基线 */
export function sellerBaseline(
  snapshots: Readonly<Record<number, ListingsSnapshot>>,
  sellerId: number,
): number[] {
  const out: number[] = [];
  for (const [key, snap] of Object.entries(snapshots)) {
    const itemId = Number(key);
    if (!Number.isFinite(itemId)) continue;
    if (snap.listings.some((l) => l.sellerId === sellerId)) out.push(itemId);
  }
  return out;
}

/** 点击以来扫到的新物品（基线之外的 itemId）的最晚快照时刻（ms）；没有新物品返回 null */
export function sellerNewStockAt(
  snapshots: Readonly<Record<number, ListingsSnapshot>>,
  sellerId: number,
  baseline: ReadonlyArray<number>,
): number | null {
  const known = new Set(baseline);
  let latest: number | null = null;
  for (const [key, snap] of Object.entries(snapshots)) {
    const itemId = Number(key);
    if (!Number.isFinite(itemId) || known.has(itemId)) continue;
    if (!snap.listings.some((l) => l.sellerId === sellerId)) continue;
    if (latest == null || snap.at > latest) latest = snap.at;
  }
  return latest;
}

/** 该点击记录当前是否置灰：1 分钟内恒灰；满 1 分钟后有基线外新挂单 → 解除，否则继续灰 */
export function isSellerGreyed(
  mark: SellerClickMark | undefined,
  nowMs: number,
  newStockAt: number | null,
): boolean {
  if (!mark) return false;
  if (nowMs - mark.clickedAt < SELLER_CLICK_GREY_MS) return true;
  return newStockAt == null;
}

/** 清理记录：剔除已解除置灰（满 1 分钟且露出新挂单）与超过 TTL 的条目，返回新对象 */
export function settleClickMarks(
  marks: Readonly<Record<string, SellerClickMark>>,
  snapshots: Readonly<Record<number, ListingsSnapshot>>,
  nowMs: number,
): SellerClickMarks {
  const out: SellerClickMarks = {};
  for (const [key, mark] of Object.entries(marks)) {
    const sellerId = Number(key);
    if (!Number.isFinite(sellerId) || sellerId <= 0 || !mark) continue;
    if (!Number.isFinite(mark.clickedAt) || nowMs - mark.clickedAt > SELLER_CLICK_TTL_MS) continue;
    const newAt = sellerNewStockAt(snapshots, sellerId, mark.baseline ?? []);
    if (!isSellerGreyed(mark, nowMs, newAt)) continue;
    out[key] = mark;
  }
  return out;
}
