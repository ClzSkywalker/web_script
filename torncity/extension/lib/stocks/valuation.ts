// 股票域 · 估值与 ROI 纯函数（无 IO；口径见 docs/股票/需求文档.md §5.1 / §5.2 / §5.7）
// - perPeriodValue / annualValue：每期与年化收益（按收益类型与估值参数折算）
// - blockShares / cumulativeShares / ROI_n：第 n 块增量股数、累计股数、边际 ROI（= ROI₁ / 2^(n-1)）
// - listOpportunities：主动 + 可估值股的全部「机会」（股票 × 第 n 块），按边际 ROI 降序
// - nextBlockOf：已持仓的「下一块」（增量股数 / 成本 / 边际 ROI；闲置股只补缺口）
// - gradeOf：ROI 与门槛比较 → A/B/C/D（只用于标记，不影响排序）

import type { Grade, ParsedBonus, StockRow, ValuationInputs } from './types';

/** 物品分红估值器：由应用层用物品价格池构造（名称 → 单价；查不到返回 null） */
export interface PriceResolver {
  itemValue(name: string): number | null;
}

export interface Opportunity {
  stock: StockRow;
  /** 第几块（1 起） */
  block: number;
  /** 这一块的增量股数（= requirement × 2^(block-1)） */
  shares: number;
  /** 成本 = 增量股数 × 现价 */
  cost: number;
  perPeriod: number;
  annual: number;
  roiPct: number;
  grade: Grade;
}

export interface NextBlock {
  /** 当前已激活块数（floor(log2(shares/requirement + 1))） */
  blocks: number;
  /** 未计入整块的闲置股数（已投入，不参与下一块成本） */
  idleShares: number;
  /** 到下一块还需再买的股数 */
  needShares: number;
  cost: number;
  /** 下一块的边际 ROI（annual 未知时为 null） */
  roiPct: number | null;
}

/** 第 n 块的增量股数：requirement × 2^(n−1) */
export function blockShares(requirement: number, block: number): number {
  if (!(requirement > 0) || !(block >= 1)) return 0;
  return requirement * Math.pow(2, block - 1);
}

/** 第 n 块的累计股数：requirement × (2^n − 1) */
export function cumulativeShares(requirement: number, block: number): number {
  if (!(requirement > 0) || !(block >= 1)) return 0;
  return requirement * (Math.pow(2, block) - 1);
}

/** 机会块数上限：UI 默认 3 块（需求 §4.2.1）；纯函数上限 6 块（「展开更多」预留，当前 UI 未开放） */
export const DEFAULT_MAX_BLOCKS = 3;
export const MAX_BLOCKS_CAP = 6;

/** 已激活块数（active 口径）：floor(log2(shares / requirement + 1))，上限 40 块 */
export function activeBlocks(requirement: number, shares: number): number {
  if (!(requirement > 0) || !(shares > 0)) return 0;
  return Math.min(40, Math.max(0, Math.floor(Math.log2(shares / requirement + 1))));
}

/** 闲置股数：已持股数 − 整块累计（已投入、不计入下一块成本） */
export function idleSharesOf(requirement: number, blocks: number, shares: number): number {
  if (!(requirement > 0) || !(shares > 0)) return 0;
  return Math.max(0, shares - cumulativeShares(requirement, blocks));
}

/** 年化收益（每期 × 365 / frequency；frequency 非法返回 null） */
export function annualValue(s: StockRow, b: ParsedBonus, v: ValuationInputs, r: PriceResolver): number | null {
  const per = perPeriodValue(s, b, v, r);
  if (per == null || !(s.frequency > 0)) return null;
  return (per * 365) / s.frequency;
}

/**
 * 每期收益（null = 不估值 / 被动）：
 * - cash → amount；item → qty × (价格池单价 ?? 手填每期估值) × (1 − 折价%)；
 * - points → amount × pointsUnit；energy / nerve / happy → 数量 × 自填单价（单价 0 → null）；
 * - perk / passive → null
 */
export function perPeriodValue(s: StockRow, b: ParsedBonus, v: ValuationInputs, r: PriceResolver): number | null {
  if (s.passive || b.kind === 'perk') return null;
  const disc = 1 - clampPct(v.itemDiscountPct) / 100;
  switch (b.kind) {
    case 'cash':
      return b.amount > 0 ? b.amount : null;
    case 'item': {
      const qty = b.qty && b.qty > 0 ? b.qty : 1;
      const unit = b.itemName ? r.itemValue(b.itemName) : null;
      const manual = v.manualItemValue[s.id];
      if (unit != null && unit > 0) return unit * qty * disc;
      if (manual != null && manual > 0) return manual * disc; // 手填的是「每期总估值」
      return null;
    }
    case 'points':
      return v.pointsUnit != null && v.pointsUnit > 0 ? b.amount * v.pointsUnit : null;
    case 'energy':
      return v.energyPer100 > 0 ? b.amount * (v.energyPer100 / 100) : null;
    case 'nerve':
      return v.nervePer50 > 0 ? b.amount * (v.nervePer50 / 50) : null;
    case 'happy':
      return v.happyPer1000 > 0 ? b.amount * (v.happyPer1000 / 1000) : null;
    default:
      return null;
  }
}

function clampPct(x: number): number {
  if (!Number.isFinite(x)) return 0;
  return Math.max(0, Math.min(100, x));
}

/** ROI（%）；cost 非法 → 0 */
export function roiPct(annual: number, cost: number): number {
  return cost > 0 ? (annual / cost) * 100 : 0;
}

/** 收益档：A ≥1.25×门槛｜B 1.0–1.25×｜C 0.75–1.0×（临界）｜D <0.75×（门槛 ≤0 视为 0） */
export function gradeOf(roi: number, thresholdPct: number): Grade {
  const th = thresholdPct > 0 ? thresholdPct : 0;
  const ratio = th > 0 ? roi / th : roi > 0 ? Infinity : 0;
  if (ratio >= 1.25) return 'A';
  if (ratio >= 1.0) return 'B';
  if (ratio >= 0.75) return 'C';
  return 'D';
}

export interface OpportunityOptions {
  maxBlocks: number;
  thresholdPct: number;
}

/**
 * 生成「机会」列表：每只主动、可估值的股票生成第 1..maxBlocks 块（增量股数 / 成本 / 边际 ROI / 档位）。
 * 排序：ROI 降序，同 ROI 成本升序。被动股、缺解析、估值不到的股票不进。
 */
export function listOpportunities(
  stocks: StockRow[],
  parsed: Map<number, ParsedBonus>,
  v: ValuationInputs,
  r: PriceResolver,
  opts: OpportunityOptions,
): Opportunity[] {
  const out: Opportunity[] = [];
  const maxBlocks = Math.max(1, Math.floor(opts.maxBlocks));
  for (const s of stocks) {
    if (s.passive) continue;
    const b = parsed.get(s.id);
    if (!b) continue;
    const per = perPeriodValue(s, b, v, r);
    if (per == null) continue;
    if (!(s.frequency > 0) || !(s.requirement > 0) || !(s.price > 0)) continue;
    const annual = (per * 365) / s.frequency;
    for (let n = 1; n <= maxBlocks; n++) {
      const shares = blockShares(s.requirement, n);
      const cost = shares * s.price;
      const roi = roiPct(annual, cost);
      out.push({ stock: s, block: n, shares, cost, perPeriod: per, annual, roiPct: roi, grade: gradeOf(roi, opts.thresholdPct) });
    }
  }
  out.sort((a, b) => b.roiPct - a.roiPct || a.cost - b.cost || a.stock.id - b.stock.id || a.block - b.block);
  return out;
}

/**
 * 已持仓的「下一块」：边际投入只算「到下一块还差的股数」（闲置股已投入，不计成本）。
 * 被动股返回 null（由调用方处理「还差 N 股激活」）。
 */
export function nextBlockOf(s: StockRow, shares: number, price: number, annual: number | null): NextBlock | null {
  if (s.passive || !(s.requirement > 0)) return null;
  const req = s.requirement;
  const held = Math.max(0, Number.isFinite(shares) ? shares : 0);
  const blocks = activeBlocks(req, held);
  const idleShares = idleSharesOf(req, blocks, held);
  const needShares = Math.max(0, cumulativeShares(req, blocks + 1) - held);
  const cost = needShares * Math.max(0, price);
  const roi = annual != null && cost > 0 ? roiPct(annual, cost) : null;
  return { blocks, idleShares, needShares, cost, roiPct: roi };
}
