// 扫货域 · 阈值判定（纯函数，Node 可测）—— 需求 F5 / 技术文档 §2 threshold.ts
// 口径（D8）：每层 = 绝对金额 $ 与百分比 % 任一满足，且必须 ≥ 配置级「最低收益额」（AND 底线）。
// 展示门槛与通知门槛是唯一阈值轴；物品级覆盖只作用于所属配置的这两层与数量门槛（F5 #3）。
//
// 判定单位 = 物品 × 卖家（D21）：同一卖家的全部挂单按「全买」合计后再比门槛——
//   总利润 = 基准价 × 合计数量 − Σ(挂单价 × 数量)；点位 = 总利润 ÷ (基准价 × 合计数量)。
// 不可堆叠物品只能一条条上架，卖家挂 10 件就是 10 条 qty=1 的行；逐条判定永远卡在门槛外，
// 合计后才反映「这一趟跑下来能赚多少」。
import { legacyBaseToBook, marketValue, recycleValue, type PriceBook } from './prices';
import { basisIn, type SellBasis } from './countryFilter';
import type { DealsItem, DealsProfile, DealsSettings, ProfileId, SubBase } from './types';

/** 物品归属配置合并后的生效阈值（覆盖不跨配置） */
export interface ResolvedThresholds {
  profileId: ProfileId;
  subBase: SubBase;
  showAmt: number;
  showPct: number;
  notifyAmt: number;
  notifyPct: number;
  minProfit: number;
  qtyMin: number;
  /** 特殊价值过滤（可选）：命中即提示，独立于利润门槛，OR 合并 */
  special?: DealsItem['special'] | null;
}

export function effectiveThresholds(item: DealsItem, settings: DealsSettings): ResolvedThresholds {
  const p: DealsProfile = settings.profiles[item.profileId] ?? settings.profiles.B;
  const ov = item.ovOn && item.ov ? item.ov : null;
  return {
    profileId: item.profileId,
    subBase: p.subBase,
    showAmt: ov?.showAmt ?? p.showAmt,
    showPct: ov?.showPct ?? p.showPct,
    notifyAmt: ov?.notifyAmt ?? p.notifyAmt,
    notifyPct: ov?.notifyPct ?? p.notifyPct,
    minProfit: p.minProfit,
    qtyMin: ov?.qtyMin ?? p.qtyMin,
    special: item.special ?? null,
  };
}

export interface EvaluateResult {
  /** 总利润 = 基准价 × 合计数量 − 合计成本（全买该卖家该物品） */
  profit: number;
  /** 利润点位 = 总利润 ÷ (基准价 × 合计数量) × 100 */
  pct: number;
  /** 卖家合计数量 */
  qty: number;
  /** 达到展示门槛（进列表） */
  shown: boolean;
  /** 达到通知门槛（提示候选） */
  notify: boolean;
  /** 数量门槛不满足（visible 但不算机会） */
  qtyShort: boolean;
  /** 特殊价值过滤命中（价格/折价规则，独立于利润门槛） */
  specialHit: boolean;
}

/** 参与合计的一行挂单 */
export interface GroupInput {
  price: number;
  qty: number;
}

/** 一组挂单（同一卖家）合计后的度量 */
export interface GroupMetrics {
  /** 合计数量 Σqty */
  qty: number;
  /** 合计买入成本 Σ(price × qty) */
  cost: number;
  /** 最低单价（展示与去重的「挂单价」口径） */
  minPrice: number;
  /** 挂单条数 */
  rows: number;
}

export function aggregateRows(rows: ReadonlyArray<GroupInput>): GroupMetrics {
  let qty = 0;
  let cost = 0;
  let minPrice = 0;
  for (const [i, r] of rows.entries()) {
    qty += r.qty;
    cost += r.price * r.qty;
    if (i === 0 || r.price < minPrice) minPrice = r.price;
  }
  return { qty, cost, minPrice, rows: rows.length };
}

/**
 * 特殊价值过滤命中判定（纯函数，docs/weav3r/特殊价值过滤-方案.md §3）：
 *  · priceBelow：卖家最低单价 < value（严格小于，不需要基准）
 *  · discountVsBase：回收价基准 − 卖家最低单价 ≥ value（按单价，含等号；基准缺失 → 不命中，保守不误报）
 * @param specialBase discountVsBase 专用基准（全地点最高回收价含 vendor）；**不退回配置基准 base**
 *   （配置 B 的市场价不能冒充回收价，否则折价口径失真；2026-12-30 检视 🟡）
 */
export function checkSpecial(
  m: GroupMetrics,
  base: number | null,
  special: DealsItem['special'] | null | undefined,
  specialBase?: number | null,
): boolean {
  if (!special || !(special.value > 0) || m.qty <= 0 || !(m.minPrice > 0)) return false;
  if (special.mode === 'priceBelow') return m.minPrice < special.value;
  if (specialBase == null || !(specialBase > 0)) return false;
  return specialBase - m.minPrice >= special.value;
}

/**
 * 一组挂单判定：base 为卖出基准价（参考价，不保证成交——口径注释见 F5 #7）。
 * 特殊价值过滤命中（specialHit）与利润门槛 OR 合并，且绕过 minProfit / qtyMin（方案 S2/S3）。
 */
export function evaluateGroup(
  m: GroupMetrics,
  base: number | null,
  t: ResolvedThresholds,
  specialBase?: number | null,
): EvaluateResult {
  const qtyShort = m.qty < t.qtyMin;
  const specialHit = checkSpecial(m, base, t.special ?? null, specialBase);
  const specialNotify = specialHit && (t.special?.notify ?? false);
  if (base == null || base <= 0 || m.qty <= 0) {
    // 基准待补：利润口径不产机会，但 priceBelow 一类特殊规则（无需基准）仍可命中
    return { profit: 0, pct: 0, qty: m.qty, shown: specialHit, notify: specialNotify, qtyShort, specialHit };
  }
  const revenue = base * m.qty;
  const profit = revenue - m.cost;
  const pct = (profit / revenue) * 100;
  // $/% 任一满足（0 = 不启用该条件），且绝对利润 ≥ 最低收益额（D8 AND 底线）。
  // 展示层两栏全 0 → 退化为仅按最低收益额筛：用户「只配利润门槛」必须能出结果
  //（v0.6 实机反馈：原实现两栏全 0 = 恒假，永无命中且无任何提示）。通知层两栏全 0 = 不通知（保留「只展示不弹」的语义）。
  const hasShowLayer = t.showAmt > 0 || t.showPct > 0;
  const shownLevel = hasShowLayer
    ? (profit >= t.showAmt && t.showAmt > 0) || (t.showPct > 0 && pct >= t.showPct)
    : t.minProfit > 0 && profit >= t.minProfit;
  const notifyLevel = (profit >= t.notifyAmt && t.notifyAmt > 0) || (t.notifyPct > 0 && pct >= t.notifyPct);
  const floorOk = profit >= t.minProfit;
  const qtyOk = !t.qtyMin || m.qty >= t.qtyMin;
  return {
    profit,
    pct,
    qty: m.qty,
    shown: (shownLevel && floorOk && qtyOk) || specialHit,
    notify: (notifyLevel && floorOk && qtyOk) || specialNotify,
    qtyShort: !qtyOk,
    specialHit,
  };
}

/** 单行判定（= 只有一个卖家、且该卖家只有这一条挂单时的特例） */
export function evaluate(price: number, qty: number, base: number | null, t: ResolvedThresholds, specialBase?: number | null): EvaluateResult {
  return evaluateGroup(aggregateRows([{ price, qty }]), base, t, specialBase);
}

/** 可按卖家聚合的挂单行（完整查询归一化后的行） */
export interface GroupableRow extends GroupInput {
  sellerId: number | null;
  sellerName: string | null;
  /** last_checked（Unix 秒） */
  checkedAt: number;
}

export interface SellerGroup<R> {
  sellerId: number | null;
  sellerName: string | null;
  /** 该卖家的全部挂单行（原始行，UI 明细用） */
  rows: R[];
  metrics: GroupMetrics;
  /** 组内最新数据时点（Unix 秒）：展示用 */
  checkedAt: number;
  /** 组内最旧数据时点（Unix 秒）：整组是否过期的判据 */
  oldestCheckedAt: number;
}

/** 按卖家聚合挂单行；sellerId 缺失的行无法归属卖家，各自成组（保持单行口径） */
export function groupBySeller<R extends GroupableRow>(rows: ReadonlyArray<R>): SellerGroup<R>[] {
  const bySeller = new Map<number, R[]>();
  const singles: R[] = [];
  for (const r of rows) {
    if (r.sellerId != null && Number.isFinite(r.sellerId) && r.sellerId > 0) {
      const list = bySeller.get(r.sellerId);
      if (list) list.push(r);
      else bySeller.set(r.sellerId, [r]);
    } else {
      singles.push(r);
    }
  }
  const out: SellerGroup<R>[] = [];
  for (const [sellerId, list] of bySeller) out.push(makeGroup(sellerId, list[0].sellerName, list));
  for (const r of singles) out.push(makeGroup(null, r.sellerName, [r]));
  return out;
}

function makeGroup<R extends GroupableRow>(sellerId: number | null, sellerName: string | null, rows: R[]): SellerGroup<R> {
  let checkedAt = rows[0].checkedAt;
  let oldestCheckedAt = rows[0].checkedAt;
  for (const r of rows) {
    if (r.checkedAt > checkedAt) checkedAt = r.checkedAt;
    if (r.checkedAt < oldestCheckedAt) oldestCheckedAt = r.checkedAt;
  }
  return { sellerId, sellerName, rows, metrics: aggregateRows(rows), checkedAt, oldestCheckedAt };
}

/**
 * 业务层：按配置的细分基准，从 PriceBook 里**显式选一套体系**。
 * 铁律：只从选中的体系取值；该体系 value 为 null（N/A / 无数据）就返回 null，
 * 绝不读另一体系、不做 ?? 兜底。回收价与市场价的对应关系由 subBase 唯一决定。
 */
export function pickBase(subBase: SubBase, book: PriceBook): { value: number; source: SubBase } | null {
  if (subBase === 'sellPrice') {
    const v = recycleValue(book);
    return v != null && v > 0 ? { value: v, source: 'sellPrice' } : null;
  }
  const v = marketValue(book, subBase);
  return v != null && v > 0 ? { value: v, source: subBase } : null;
}

/**
 * filler 粗筛估算基准（A8）：按物品归属配置从 priceBook 选体系。
 * 缺 priceBook（旧数据）时按 source 迁移旧缓存到对应体系，迁移后仍只从选中体系取值。
 */
export function estimateBase(item: DealsItem, settings: DealsSettings): { value: number; source: SubBase } | null {
  const t = effectiveThresholds(item, settings);
  const book = item.priceBook ?? legacyBaseToBook(item.lastKnownBase);
  return pickBase(t.subBase, book);
}

/**
 * filler 粗筛估算基准（回收国家白名单版，需求 D23）：
 *  · 配置 A（sellPrice）：直接用本拍注入的「白名单内最高回收价」基准矩阵，**不读 priceBook 旧缓存**——
 *    白名单一改立即生效，不会拿旧口径的回收价估算；
 *  · 配置 B：沿用 priceBook 的市场价缓存。
 */
export function estimateBaseWithBasis(
  item: DealsItem,
  settings: DealsSettings,
  basis: SellBasis | null | undefined,
): { value: number; source: SubBase } | null {
  const t = effectiveThresholds(item, settings);
  if (t.subBase === 'sellPrice') {
    const b = basisIn(basis, item.itemId, settings.recoveryCountries);
    return b ? { value: b.value, source: 'sellPrice' } : null;
  }
  return estimateBase(item, settings);
}

export function fmtMoney(n: number): string {
  return '$' + Math.round(n).toLocaleString('en-US');
}
