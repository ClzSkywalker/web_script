// 股票域 · 持仓派生纯函数（/v2/user/stocks → 持仓视图 / 组合汇总 / 下一步推荐候选）
// 字段语义（2026-12-27 实测）：bonus.progress = 本轮已过天数（0..frequency），bonus.available = 可领（被动 = 已激活），
// bonus.increment = 已激活块数，transactions 只含买入流水（卖出在日志，P1）。
import type { Grade, GradeOrNa, ParsedBonus, StockRow, UserMoney, UserStock, ValuationInputs } from './types';
import { activeBlocks, annualValue, gradeOf, idleSharesOf, nextBlockOf, roiPct, type PriceResolver } from './valuation';

export interface HoldingView {
  stock: StockRow;
  parsed: ParsedBonus | null;
  shares: number;
  /** active：floor(log2(shares/req + 1))；passive：≥ 门槛记 1，否则 0 */
  blocks: number;
  /** 未计入整块的闲置股数（active 才可能有） */
  idleShares: number;
  /** 买入均价（transactions 加权；无流水 → null） */
  avgCost: number | null;
  marketValue: number;
  /** 买入成本合计 = Σ 买入流水 shares × price（未扣已卖出；无流水 = 0） */
  cost: number;
  pnl: number;
  pnlPct: number;
  /** 本轮已过天数 / 周期（可领徽标用 available） */
  progress: number;
  available: boolean;
  /** 年化分红估算：active 可估值 → annual × blocks（闲置股不计）；其余 null */
  annualEst: number | null;
  /** 下一块：active = 增量股数 / 成本 / 边际 ROI；passive 未达门槛 = 还差股数（roiPct null） */
  next: { needShares: number; cost: number; roiPct: number | null } | null;
}

export interface PortfolioSummary {
  marketValue: number;
  cost: number;
  pnl: number;
  pnlPct: number;
  annualEst: number;
  /** 年化分红 ÷ 买入成本；成本为 0 时 0 */
  comboRoiPct: number;
  /** 可领分红的股票（active 且 available；被动 available=已激活，不算可领） */
  claimable: StockRow[];
  /** 有持仓缺买入流水 → 成本按 0 计，UI 标「成本未知」 */
  costUnknown: boolean;
}

export interface NextPick {
  stock: StockRow;
  /** 你的情况文案：已持 k 块 → 第 k+1 块 / 未满 1 块 → 第 1 块 / 未持有 → 第 1 块 */
  from: string;
  needShares: number;
  cost: number;
  roiPct: number;
  grade: Grade;
  /** 可用现金是否够（wallet 未知 → false） */
  affordable: boolean;
  idleShares: number;
}

/** /v2/user/stocks → UserStock[]（宽容解析：缺字段补 0 / 过滤非法项） */
export function parseUserStocks(json: unknown): UserStock[] {
  const arr = (json as { stocks?: unknown })?.stocks;
  if (!Array.isArray(arr)) return [];
  const out: UserStock[] = [];
  for (const raw of arr) {
    const r = raw as Record<string, unknown>;
    const id = Number(r?.id);
    if (!Number.isFinite(id) || id <= 0) continue;
    const b = (r?.bonus ?? {}) as Record<string, unknown>;
    const txsRaw = Array.isArray(r?.transactions) ? r.transactions : [];
    const transactions = txsRaw.map((t) => {
      const x = t as Record<string, unknown>;
      return {
        id: Number(x?.id) || 0,
        shares: Number(x?.shares) || 0,
        price: Number(x?.price) || 0,
        timestamp: Number(x?.timestamp) || 0,
      };
    }).filter((t) => t.shares > 0);
    out.push({
      id,
      shares: Number(r?.shares) || 0,
      increment: Number(b?.increment) || 0,
      progress: Number(b?.progress) || 0,
      frequency: Number(b?.frequency) || 0,
      available: b?.available === true,
      transactions,
    });
  }
  return out;
}

/** /v2/user/money → { wallet, cityBank }（定存本金 = amount − profit；实测 amount 含已计利息） */
export function parseUserMoney(json: unknown): UserMoney | null {
  const m = (json as { money?: unknown })?.money;
  if (!m || typeof m !== 'object') return null;
  const x = m as Record<string, unknown>;
  const walletN = Number(x.wallet);
  let cityBank: UserMoney['cityBank'] = null;
  const cb = x.city_bank;
  if (cb && typeof cb === 'object') {
    const c = cb as Record<string, unknown>;
    const amount = Number(c.amount) || 0;
    const profit = Number(c.profit) || 0;
    const durationDays = Number(c.duration) || 0;
    const aprPct = Number(c.interest_rate) || 0;
    // 刚存入的定存 profit = 0（duration 也可能为 0）也要认：否则「我的当前定存」永远选不到（需求 §5.3 / §7）
    if (amount > 0 && profit >= 0) {
      cityBank = { principal: Math.max(0, amount - profit), profit, durationDays, aprPct };
    }
  }
  return { wallet: Number.isFinite(walletN) && walletN > 0 ? walletN : 0, cityBank };
}

/** 持股 + 门槛 → 已激活块数（active 用对数；passive ≥ 门槛记 1） */
export function blocksOf(stock: StockRow, shares: number): number {
  if (!(stock.requirement > 0) || !(shares > 0)) return 0;
  if (stock.passive) return shares >= stock.requirement ? 1 : 0;
  return activeBlocks(stock.requirement, shares);
}

/** 买入成本合计 = Σ transactions[].shares × price（需求 §4.3 / §5.5：按买入流水，未扣已卖出） */
function buyCostOf(u: UserStock): number {
  let cost = 0;
  for (const t of u.transactions) cost += t.shares * t.price;
  return cost;
}

/** 买入均价（transactions 加权；无流水 → null） */
function avgCostOf(u: UserStock): number | null {
  let qty = 0;
  for (const t of u.transactions) qty += t.shares;
  return qty > 0 ? buyCostOf(u) / qty : null;
}

/** 逐只持仓 → 视图（按 holdings 顺序；找不到目录行的跳过） */
export function holdingViews(
  stocks: StockRow[],
  users: UserStock[],
  parsed: Map<number, ParsedBonus>,
  v: ValuationInputs,
  r: PriceResolver,
): HoldingView[] {
  const byId = new Map(stocks.map((s) => [s.id, s] as const));
  const out: HoldingView[] = [];
  for (const u of users) {
    const s = byId.get(u.id);
    if (!s) continue;
    const b = parsed.get(s.id) ?? null;
    const blocks = blocksOf(s, u.shares);
    const idleShares = s.passive ? 0 : idleSharesOf(s.requirement, blocks, u.shares);
    const avgCost = avgCostOf(u);
    const marketValue = u.shares * s.price;
    // 买入成本按买入流水合计（未扣已卖出；需求 §4.3 / §5.5）
    const cost = buyCostOf(u);
    const pnl = marketValue - cost;
    const annual = !s.passive && b ? annualValue(s, b, v, r) : null;
    const annualEst = annual != null ? annual * blocks : null;
    let next: HoldingView['next'] = null;
    if (!s.passive) {
      const nb = nextBlockOf(s, u.shares, s.price, annual);
      if (nb) next = { needShares: nb.needShares, cost: nb.cost, roiPct: nb.roiPct };
    } else if (s.requirement > u.shares) {
      const need = s.requirement - u.shares;
      next = { needShares: need, cost: need * s.price, roiPct: null };
    }
    out.push({
      stock: s,
      parsed: b,
      shares: u.shares,
      blocks,
      idleShares,
      avgCost,
      marketValue,
      cost,
      pnl,
      pnlPct: cost > 0 ? (pnl / cost) * 100 : 0,
      progress: u.progress,
      available: u.available,
      annualEst,
      next,
    });
  }
  return out;
}

/** 组合汇总（口径：市值按现价；成本按买入流水；年化按已达标块数） */
export function summarize(views: HoldingView[]): PortfolioSummary {
  let marketValue = 0;
  let cost = 0;
  let annualEst = 0;
  let costUnknown = false;
  const claimable: StockRow[] = [];
  for (const h of views) {
    marketValue += h.marketValue;
    cost += h.cost;
    if (h.avgCost == null) costUnknown = true;
    if (h.annualEst != null) annualEst += h.annualEst;
    if (!h.stock.passive && h.available) claimable.push(h.stock);
  }
  costUnknown = costUnknown || (views.length > 0 && cost === 0);
  const pnl = marketValue - cost;
  return {
    marketValue,
    cost,
    pnl,
    pnlPct: cost > 0 ? (pnl / cost) * 100 : 0,
    annualEst,
    comboRoiPct: cost > 0 ? (annualEst / cost) * 100 : 0,
    claimable,
    costUnknown,
  };
}

/**
 * 「下一步买什么」候选：每只主动可估值股取「我的下一块」——
 * 已持 k 块 → 第 k+1 块（增量股数，含闲置股只补缺口）；未持有 → 第 1 块。按边际 ROI 降序（全量返回，UI 取前 N）。
 */
export function nextPicks(
  stocks: StockRow[],
  users: UserStock[],
  parsed: Map<number, ParsedBonus>,
  v: ValuationInputs,
  r: PriceResolver,
  wallet: number | null,
  thresholdPct: number,
): NextPick[] {
  const byId = new Map(users.map((u) => [u.id, u] as const));
  const out: NextPick[] = [];
  for (const s of stocks) {
    if (s.passive) continue;
    const b = parsed.get(s.id);
    if (!b) continue;
    const annual = annualValue(s, b, v, r);
    if (annual == null) continue;
    const u = byId.get(s.id);
    let needShares: number;
    let from: string;
    let idleShares = 0;
    if (u) {
      const nb = nextBlockOf(s, u.shares, s.price, annual);
      if (!nb || nb.needShares <= 0) continue;
      needShares = nb.needShares;
      idleShares = nb.idleShares;
      from = nb.blocks > 0 ? `已持 ${nb.blocks} 块 → 第 ${nb.blocks + 1} 块` : '未满 1 块 → 第 1 块';
    } else {
      needShares = s.requirement;
      from = '未持有 → 第 1 块';
    }
    const cost = needShares * s.price;
    if (!(cost > 0)) continue;
    const roi = roiPct(annual, cost);
    out.push({
      stock: s,
      from,
      needShares,
      cost,
      roiPct: roi,
      grade: gradeOf(roi, thresholdPct),
      affordable: wallet != null && cost <= wallet,
      idleShares,
    });
  }
  out.sort((a, b) => b.roiPct - a.roiPct || a.cost - b.cost || a.stock.id - b.stock.id);
  return out;
}

/** 给 UI 的档位联合：被动 → na；可估值 → A–D；不可估 → unvalued */
export function gradeFor(stock: StockRow, annual: number | null, cost: number, thresholdPct: number): GradeOrNa {
  if (stock.passive) return 'na';
  if (annual == null || !(cost > 0)) return 'unvalued';
  return gradeOf(roiPct(annual, cost), thresholdPct);
}
