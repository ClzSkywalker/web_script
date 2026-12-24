// 海外回收域 · 卖货页「海外更贵」提示（纯函数，Node 可测；禁 DOM / 存储 / 网络）
//
// 场景（docs/海外回收/卖货页提示.md）：
//   在 Torn 本地收购店（回收中心 / Big Al's 等）卖货时，页面每行只有当前店回收价；
//   某些物品在海外商店（General Store / Arms Dealer / Black Market）回收价更高。
//   本模块负责：价格池 → 每物品「海外各店价 + 本地各店价」索引、与当前店价的对比、
//   徽标 / 悬停明细文案、顶部汇总。DOM 注入在 entrypoints/sell-abroad-hint.content.ts。
//
// 口径：
//   · 基准 = 当前店对该物品的回收价（池子里 Torn 本地店按店名精确匹配）→ 行内价格 → Torn 本地最高；
//   · 提示条件 = 海外最高回收价 > 基准（严格大于）；不更高 → 不提示；
//   · 黑市类物品（shops[] 全 null）用 vendor（country !== 'Torn'）+ 扁平 sell_price 兜底，
//     与 lib/recycle/model.ts 的 overseasEntries 同口径；
//   · 未计机票 / 飞行时间（单程分钟随徽标 tooltip 给出）。

import type { PricePool } from '../itemprices/model';
import { fmtMoney, fmtShort } from '../utils/format';
import { countryMeta } from './model';

/** 一家店的回收报价（country / shop 为官方 shops[] 原文） */
export interface SellHintShop {
  country: string;
  shop: string;
  sell: number;
}

/** 一个物品的海外/本地回收价索引（海外降序、本地降序） */
export interface SellHintItem {
  name: string;
  /** 海外各店回收价（非 Torn；降序；空数组 = 无海外回收） */
  abroad: SellHintShop[];
  /** Torn 本地各店回收价（降序） */
  torn: SellHintShop[];
}

/** itemId（字符串键）→ 索引；只收录「存在海外回收价」的物品 */
export type SellHintIndex = Record<string, SellHintItem>;

/** 店名归一：小写 + 非字母数字折成空格（"Big Al's Gun Shop" → "big al s gun shop"） */
export function normShopName(s: string): string {
  return String(s ?? '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
}

const bySellDesc = (a: SellHintShop, b: SellHintShop): number => b.sell - a.sell;

/**
 * 价格池 → 卖货提示索引。
 * 只收录海外有回收价的物品（无海外价 = 永远不提示，不占索引）。
 * 海外价优先取 shops[] 里 country !== 'Torn' 的 sell_price；全部为空（黑市类）时用
 * vendor（country !== 'Torn'）+ 扁平 vendorSell 兜底（与 overseasEntries 同口径）。
 */
export function buildSellHintIndex(pool: PricePool | null | undefined): SellHintIndex {
  const out: SellHintIndex = {};
  const rows = pool?.rows ?? {};
  for (const [idKey, row] of Object.entries(rows)) {
    const itemId = Number(idKey);
    if (!Number.isFinite(itemId) || itemId <= 0 || !row) continue;
    const torn: SellHintShop[] = [];
    const abroad: SellHintShop[] = [];
    for (const s of row.sellShops ?? []) {
      if (!s || !(s.sell > 0)) continue;
      const shop = s.shop || '?';
      const country = s.country || '?';
      if (country === 'Torn') torn.push({ country, shop, sell: s.sell });
      else abroad.push({ country, shop, sell: s.sell });
    }
    if (!abroad.length) {
      const v = row.vendor;
      if (v && v.country && v.country !== 'Torn' && row.vendorSell != null && row.vendorSell > 0) {
        abroad.push({ country: v.country, shop: v.name || '?', sell: row.vendorSell });
      }
    }
    if (!abroad.length) continue;
    torn.sort(bySellDesc);
    abroad.sort(bySellDesc);
    out[String(itemId)] = { name: row.name, torn, abroad };
  }
  return out;
}

export interface SellHint {
  itemId: number;
  name: string;
  /** 对比基准（当前店回收价；来源见 baseShop） */
  base: number;
  /** 基准来源：当前店名 / '当前店'（行内价）/ 'Torn 本地最高' */
  baseShop: string;
  /** 海外最高回收价 */
  best: SellHintShop;
  /** 海外最高 − 基准（恒 > 0） */
  delta: number;
  /** 差价率 = delta ÷ 基准 */
  deltaPct: number;
  /** 全部海外回收价（降序，含 best） */
  abroad: SellHintShop[];
  /** 海外最高价所在国的展示元数据 */
  flag: string;
  countryZh: string;
  flightMinutes: number | null;
}

/**
 * 解析对比基准：当前店（按店名精确匹配本地店价）→ 行内读到的价格 → Torn 本地最高。
 * 匹配不到当前店时用「本地最高」是保守口径：海外 > 本地最高 ⇒ 海外必然 > 当前店，
 * 不会误报（只可能漏掉「当前店价 < 海外 ≤ 本地最高」这种本来也该去本地别家的情况）。
 */
export function resolveBase(
  item: SellHintItem,
  currentShop: string | null,
  rowPrice: number | null,
): { base: number; baseShop: string } | null {
  if (currentShop) {
    const key = normShopName(currentShop);
    const hit = item.torn.find((s) => normShopName(s.shop) === key);
    if (hit) return { base: hit.sell, baseShop: hit.shop };
  }
  if (rowPrice != null && Number.isFinite(rowPrice) && rowPrice > 0) {
    return { base: rowPrice, baseShop: currentShop || '当前店' };
  }
  if (item.torn.length) return { base: item.torn[0].sell, baseShop: 'Torn 本地最高' };
  return null;
}

/** 单物品提示判定：海外最高价严格大于基准才返回，否则 null（不提示） */
export function hintForItem(
  itemId: number,
  item: SellHintItem | undefined,
  currentShop: string | null,
  rowPrice: number | null,
): SellHint | null {
  if (!item || !item.abroad.length) return null;
  const resolved = resolveBase(item, currentShop, rowPrice);
  if (!resolved) return null;
  const best = item.abroad[0];
  if (!(best.sell > resolved.base)) return null;
  const meta = countryMeta(best.country);
  return {
    itemId,
    name: item.name,
    base: resolved.base,
    baseShop: resolved.baseShop,
    best,
    delta: best.sell - resolved.base,
    deltaPct: resolved.base > 0 ? (best.sell - resolved.base) / resolved.base : 0,
    abroad: item.abroad,
    flag: meta.flag,
    countryZh: meta.countryZh,
    flightMinutes: meta.flightMinutes,
  };
}

/** 带符号紧凑金额：+$3.6k / -$1.2m */
export function signedShort(n: number): string {
  const sign = n > 0 ? '+' : n < 0 ? '-' : '';
  return `${sign}$${fmtShort(Math.abs(n))}`;
}

export interface SellHintText {
  /** 行内徽标：`🇬🇧 英国 $12.5k +$3.6k` */
  badge: string;
  /** 悬停明细（纯文本，换行用 \n，直接进 title 属性） */
  tooltip: string;
}

export interface SellHintTextCtx {
  /** 数据来源说明，如「价格池 6h 缓存」/「静态快照（旧）」 */
  sourceNote?: string;
  /** 数据时点文字 */
  asOfText?: string;
}

/** 徽标 + 悬停明细文案（纯函数，便于单测锁住口径） */
export function sellHintText(h: SellHint, ctx: SellHintTextCtx = {}): SellHintText {
  const badge = `${h.flag} ${h.countryZh} $${fmtShort(h.best.sell)} ${signedShort(h.delta)}`;
  const lines: string[] = [`海外回收价（单件，未计机票）`];
  for (const s of h.abroad) {
    const meta = countryMeta(s.country);
    lines.push(`${meta.flag} ${meta.countryZh} · ${s.shop}  ${fmtMoney(s.sell)}`);
  }
  lines.push(`当前店回收价 ${fmtMoney(h.base)}${h.baseShop && h.baseShop !== '当前店' ? `（${h.baseShop}）` : ''}`);
  lines.push(`多赚 ${fmtMoney(h.delta)}/件（${Math.round(h.deltaPct * 1000) / 10}%）${h.flightMinutes != null ? ` · 标准航班单程 ${h.flightMinutes} 分` : ''}`);
  const tail = [ctx.sourceNote, ctx.asOfText ? `数据时点 ${ctx.asOfText}` : ''].filter(Boolean).join(' · ');
  if (tail) lines.push(tail);
  return { badge, tooltip: lines.join('\n') };
}

export interface SellHintSummary {
  /** 本页命中的行数（每行 = 一个物品实例） */
  rows: number;
  /** 单件最大差价 */
  maxDelta: number;
  /** 按行合计差价（每行按 1 件计） */
  totalDelta: number;
}

/** 顶部汇总：按行计（卖货页一行 = 一个实例；不做数量猜测） */
export function summarizeSellHints(hints: readonly SellHint[]): SellHintSummary {
  let maxDelta = 0;
  let totalDelta = 0;
  for (const h of hints) {
    if (h.delta > maxDelta) maxDelta = h.delta;
    totalDelta += h.delta;
  }
  return { rows: hints.length, maxDelta, totalDelta };
}

/**
 * URL → 当前店名（只认已确认的路径；其余返回 null，由页面文本兜底）。
 * 2026-12-22 用户确认：Recycling Center 是 https://www.torn.com/shops.php?step=recyclingcenter
 */
export function shopNameFromLocation(pathname: string, search: string): string | null {
  const p = String(pathname ?? '').toLowerCase();
  const q = String(search ?? '').toLowerCase();
  if (p.includes('bigalgunshop.php')) return "Big Al's Gun Shop";
  if (p.includes('shops.php') && /(?:^|[?&])step=recyclingcenter(?:&|$)/.test(q)) return 'Recycling Center';
  return null;
}

/**
 * 页面文本 → 当前店名：在已知 Torn 本地店名里找页面文本中出现过的那个（最长名优先）。
 * 已知店名来自价格池索引（torn[].shop 去重），不写死；找不到返回 null。
 */
export function detectShopFromText(text: string, knownShops: readonly string[]): string | null {
  const t = String(text ?? '').toLowerCase();
  if (!t) return null;
  const sorted = [...new Set(knownShops.filter(Boolean))].sort((a, b) => b.length - a.length);
  for (const s of sorted) {
    if (t.includes(s.toLowerCase())) return s;
  }
  return null;
}

/** 行内文本 → 第一个 $ 金额（仅作当前店名匹配不到时的兜底基准；读不到返回 null） */
export function parseRowPrice(text: string): number | null {
  const m = /\$\s*([\d,]+(?:\.\d+)?)([a-zA-Z]?)/.exec(String(text ?? ''));
  if (!m) return null;
  if (m[2]) return null;                    // "$1.5m" 这类紧凑写法不猜，等店名匹配或本地最高兜底
  const n = Number(m[1].replace(/,/g, ''));
  return Number.isFinite(n) && n > 0 ? n : null;
}

/** 索引里出现过的全部 Torn 本地店名（去重；detectShopFromText 的候选表） */
export function knownTornShops(index: SellHintIndex): string[] {
  const set = new Set<string>();
  for (const item of Object.values(index)) {
    for (const s of item.torn) if (s.shop) set.add(s.shop);
  }
  return [...set];
}
