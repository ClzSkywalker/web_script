// 股票域 · TCI 银行满额加成专项（纯函数，无 IO）
// 口径（docs/股票/需求文档.md §5.1 TCI 专项 / §5.3 银行门槛）：
//   基础有效 APR（不含 TCI）= rate × (1 + 0.05 × merit)（复用 effectiveApr）
//   含 TCI 有效 APR = 基础有效 APR × (1 + bonusPct / 100)（默认 10%，社区口径，可手填覆盖）
//   单利：利息 = 本金 × APR × days / 365
//   额外年化 = 满额年化（含 TCI）− 满额年化（不含 TCI）
//   TCI 单独 ROI = 额外年化 ÷ （TCI 门槛股数 × 现价）；回收期 = 成本 ÷ 额外年化
import type { BankRate, StockRow, TciDepositMode } from './types';
import { effectiveApr } from './bank';

/** TCI 股票 id（官方 /v2/torn/stocks：2 = Torn City Investments，被动 +10% 银行利息） */
export const TCI_STOCK_ID = 2;
export const TCI_REQUIRED_SHARES = 1_500_000;
/** 银行满额上限：基础 $2B；拥有 Oil Rig 房产后 $3B（社区口径，见需求 §5.1） */
export const BANK_DEPOSIT_MAX = 2_000_000_000;
export const BANK_DEPOSIT_OIL_RIG = 3_000_000_000;
export const DEFAULT_TCI_BONUS_PCT = 10;
export const DEFAULT_TCI_TERM_DAYS = 90;

export interface TciTermRow {
  days: number;
  /** /v2/torn/bank 原始基础 APR（%） */
  baseRatePct: number;
  /** 含 merit、不含 TCI 的有效 APR（%） */
  aprBasePct: number;
  /** 含 merit 与 TCI 的有效 APR（%） */
  aprWithTciPct: number;
  /** 满额年化利息（不含 TCI） */
  annualBase: number;
  /** 满额年化利息（含 TCI） */
  annualWithTci: number;
  /** TCI 带来的额外年化 */
  extraAnnual: number;
  /** 单期（该期限）利息 */
  periodBase: number;
  periodWithTci: number;
  periodExtra: number;
}

export interface TciScenarioInput {
  /** 行情里的 TCI 行；未取到 / 非 TCI 传 null */
  stock: StockRow | null;
  rates: BankRate[];
  meritLevel: number;
  /** 已解析的存款本金（满额 2B / 3B / 实际定存 / 手填） */
  deposit: number;
  /** 期望期限；默认 90；null = 自动选有效 APR 最高期限；不存在的期限回退最佳 */
  termDays: number | null;
  /** TCI 加成 %（默认 10） */
  bonusPct?: number;
}

export interface TciScenario {
  /** 可计算（有 TCI 行情 + 银行利率 + 正存款） */
  ok: boolean;
  reason: 'ok' | 'no-tci' | 'no-bank' | 'no-deposit';
  deposit: number;
  /** 实际采用的期限（天）；无银行利率 → 0 */
  termDays: number;
  /** 实际采用期限是否为有效 APR 最高期限 */
  termIsBest: boolean;
  bonusPct: number;
  terms: TciTermRow[];
  selected: TciTermRow | null;
  requiredShares: number;
  price: number;
  /** TCI 门槛股数 × 现价 */
  cost: number;
  extraAnnual: number;
  /** 额外年化 ÷ 成本（%）；成本无效 → null */
  roiPct: number | null;
  /** 成本 ÷ 额外年化（年）；额外年化 ≤ 0 → null */
  paybackYears: number | null;
}

/** 加成 % 归一化：空 / 非法 → 10；夹紧 0–100 */
export function normalizeTciBonusPct(raw: unknown): number {
  if (raw == null || raw === '') return DEFAULT_TCI_BONUS_PCT;
  const n = Number(raw);
  if (!Number.isFinite(n)) return DEFAULT_TCI_BONUS_PCT;
  return Math.max(0, Math.min(100, n));
}

/** 存款基数解析：actual 缺失 / manual 非法 → 回落满额 $2B */
export function resolveTciDeposit(
  mode: TciDepositMode,
  manual: number | null,
  actualPrincipal: number | null,
): number {
  if (mode === 'oilRig') return BANK_DEPOSIT_OIL_RIG;
  if (mode === 'manual') {
    const n = Number(manual);
    return Number.isFinite(n) && n > 0 ? n : BANK_DEPOSIT_MAX;
  }
  if (mode === 'actual') {
    const n = Number(actualPrincipal);
    return Number.isFinite(n) && n > 0 ? n : BANK_DEPOSIT_MAX;
  }
  return BANK_DEPOSIT_MAX;
}

/** 各期限的满额利息对比（按 days 升序；非法项过滤；存款非法按 0） */
export function tciTerms(
  rates: BankRate[],
  meritLevel: number,
  deposit: number,
  bonusPct: number = DEFAULT_TCI_BONUS_PCT,
): TciTermRow[] {
  const dep = Number.isFinite(deposit) && deposit > 0 ? deposit : 0;
  const bonus = normalizeTciBonusPct(bonusPct);
  const out: TciTermRow[] = [];
  for (const r of rates) {
    const days = Number(r?.days);
    const rate = Number(r?.rate);
    if (!(days > 0) || !Number.isFinite(rate) || rate < 0) continue;
    const aprBasePct = effectiveApr(rate, meritLevel, false);
    const aprWithTciPct = aprBasePct * (1 + bonus / 100);
    const annualBase = (dep * aprBasePct) / 100;
    const annualWithTci = (dep * aprWithTciPct) / 100;
    const extraAnnual = annualWithTci - annualBase;
    out.push({
      days,
      baseRatePct: rate,
      aprBasePct,
      aprWithTciPct,
      annualBase,
      annualWithTci,
      extraAnnual,
      periodBase: (annualBase * days) / 365,
      periodWithTci: (annualWithTci * days) / 365,
      periodExtra: (extraAnnual * days) / 365,
    });
  }
  out.sort((a, b) => a.days - b.days);
  return out;
}

/** 有效 APR 最高的期限（同值取短期限；空表 → null） */
export function bestTciTerm(terms: TciTermRow[]): TciTermRow | null {
  let best: TciTermRow | null = null;
  for (const t of terms) {
    if (!(t.aprWithTciPct > 0)) continue;
    if (!best || t.aprWithTciPct > best.aprWithTciPct) best = t;
  }
  return best;
}

/** 选定期限：给定 termDays 命中则用之；null / 未命中 → 回退最佳 */
export function pickTciTerm(terms: TciTermRow[], termDays: number | null): { term: TciTermRow | null; isBest: boolean } {
  const best = bestTciTerm(terms);
  if (!best) return { term: null, isBest: false };
  if (termDays != null && Number.isFinite(termDays)) {
    const hit = terms.find((t) => t.days === termDays) ?? null;
    if (hit) return { term: hit, isBest: hit.days === best.days };
  }
  return { term: best, isBest: true };
}

/** TCI 专项汇总（全期限 + 选定期限 + 额外年化 / 成本 / 单独 ROI / 回收期） */
export function buildTciScenario(input: TciScenarioInput): TciScenario {
  const bonusPct = normalizeTciBonusPct(input.bonusPct);
  const deposit = Number.isFinite(input.deposit) && input.deposit > 0 ? input.deposit : 0;
  const terms = tciTerms(input.rates ?? [], input.meritLevel, deposit, bonusPct);
  const { term, isBest } = pickTciTerm(terms, input.termDays);
  const stock = input.stock && input.stock.id === TCI_STOCK_ID ? input.stock : null;
  const requiredShares = stock && stock.requirement > 0 ? stock.requirement : TCI_REQUIRED_SHARES;
  const price = stock && stock.price > 0 ? stock.price : 0;
  const cost = requiredShares * price;
  const ok = !!(stock && term && deposit > 0 && cost > 0);
  const extraAnnual = ok && term ? term.extraAnnual : 0;

  let reason: TciScenario['reason'] = 'ok';
  if (!stock || !(stock.requirement > 0) || !(stock.price > 0)) reason = 'no-tci';
  else if (!term) reason = 'no-bank';
  else if (!(deposit > 0)) reason = 'no-deposit';

  return {
    ok,
    reason,
    deposit,
    termDays: term ? term.days : 0,
    termIsBest: term ? isBest : false,
    bonusPct,
    terms,
    selected: term,
    requiredShares,
    price,
    cost,
    extraAnnual,
    roiPct: cost > 0 ? (extraAnnual / cost) * 100 : null,
    paybackYears: extraAnnual > 0 && cost > 0 ? cost / extraAnnual : null,
  };
}

/** 「已持有 TCI」判据：持有股数 ≥ 门槛且被动加成已激活（bonus.available=true） */
export function isTciActive(stock: Pick<StockRow, 'id' | 'passive' | 'requirement'> | null, shares: number, available: boolean): boolean {
  if (!stock || stock.id !== TCI_STOCK_ID || !(stock.requirement > 0)) return false;
  return shares >= stock.requirement && available === true;
}
