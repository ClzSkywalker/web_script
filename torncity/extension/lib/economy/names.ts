// 日志 data 里的 id → 人话名字（纯查表，无网络）
// 物品 / 股票 / 城市商店的固定信息统一由 lib/catalog 提供（public/data/catalog/*.json 生成的
// 官方快照，见 scripts/gen-catalog.mjs）；本文件只保留经济账特有的 id 口径映射：
//   点数 = -1，股票占 -1001 起的负号段（STOCK_ITEM_BASE），海外目的地是官方未公开的下标表。
import { STOCK_ITEM_BASE, stockIdOfItem } from './types';
import { catalogItemName, catalogShopName, catalogStockName } from '../catalog/store';

/**
 * 海外目的地下标：`Travel depart/arrive` 的 origin/destination 与 `Item abroad buy` 的 area 共用同一套。
 * 官方没有公开这张表，取值靠日志实证：用「买到的东西只在某国卖」反推——
 *   area 2 = 墨西哥（Dahlia / Jaguar Plushie）、3 = 夏威夷（Turtle Shell / Shark Fin / Orchid）、
 *   5 = 日本（Cherry Blossom / Counterfeit Manga / Whale Meat）、7 = 阿根廷（Ceibo Flower / Monkey Plushie）、
 *   8 = 瑞士（Edelweiss / Chamois Plushie）、9 = 加拿大（Insulin / Crocus / Wolverine Plushie）、
 *   10 = 英国（Heather / Nessie Plushie）、12 = 开曼（Banana Orchid / Stingray Plushie）。
 * 4 / 6 / 11 还没旅行过没样本，按社区脚本（与上面 8 个实测值完全一致的那张表）取南非 / 中国 / 阿联酋。
 * v0.6.21 及以前这张表把 3 当成加拿大，导致 Turtle Shell、Shark Fin 等夏威夷货显示成「Canada」。
 */
const DESTINATIONS: Record<number, string> = {
  1: 'Torn',
  2: 'Mexico',
  3: 'Hawaii',
  4: 'South Africa',
  5: 'Japan',
  6: 'China',
  7: 'Argentina',
  8: 'Switzerland',
  9: 'Canada',
  10: 'United Kingdom',
  11: 'UAE',
  12: 'Cayman Islands',
};

/** 物品名（点数 = -1，股票占 -1001 起的负号段）；查不到返回 null */
export function itemName(id: unknown): string | null {
  const n = Number(id);
  if (!Number.isFinite(n)) return null;
  if (n === -1) return '点数';
  if (n <= STOCK_ITEM_BASE) return catalogStockName(stockIdOfItem(n));
  return catalogItemName(n);
}

/** 股票名（`Stock buy` 等日志里的 stock 是股票 id，不是物品）；查不到返回 null */
export function stockName(id: unknown): string | null {
  return catalogStockName(id);
}

/** 地点名：字符串原样（如 `to Jewelry Store`），数字先查海外目的地（1~12）再查城市商店（100 起） */
export function placeName(area: unknown): string | null {
  if (typeof area === 'string') return area.trim() || null;
  const n = Number(area);
  if (!Number.isFinite(n)) return null;
  if (n === 0) return 'Torn';
  if (DESTINATIONS[n]) return DESTINATIONS[n];
  return catalogShopName(n);
}
