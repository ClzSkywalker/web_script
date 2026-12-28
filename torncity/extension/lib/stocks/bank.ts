// 股票域 · 银行门槛（hurdle）纯函数
// 实测口径（docs/股票/需求文档.md §5.3 / §10-3）：
//   /v2/torn/bank → [{days, rate}]，rate = 该期限的基础年化 APR（%），不含加成；
//   Bank Interest merit 的 id = 7（/torn/merits 的 id/name），/user/merits 返回 upgrades:[{id, level}]；
//   有效 APR = rate × (1 + 0.05 × level) × (1 + 0.10 若持有 TCI)。TCI 的 ×1.1 为 Wiki / 社区口径（未实测，可勾选、可手填覆盖）。
import type { BankRate, StocksConfig } from './types';

export const BANK_INTEREST_MERIT_ID = 7;

/** /v2/torn/bank → BankRate[]（按 days 升序；非法项过滤） */
export function parseBankRates(json: unknown): BankRate[] {
  const arr = (json as { bank?: unknown })?.bank;
  if (!Array.isArray(arr)) return [];
  const out: BankRate[] = [];
  for (const raw of arr) {
    const r = (raw ?? {}) as Record<string, unknown>;
    const days = Number(r.days);
    const rate = Number(r.rate);
    if (!(days > 0) || !Number.isFinite(rate) || rate < 0) continue;
    out.push({ days, rate });
  }
  out.sort((a, b) => a.days - b.days);
  return out;
}

/** /v2/user/merits → Bank Interest 等级（0–10；找不到 / 结构异常 → 0） */
export function bankMeritLevel(json: unknown): number {
  const merits = (json as { merits?: unknown })?.merits ?? json;
  const upgrades = (merits as { upgrades?: unknown })?.upgrades;
  if (!Array.isArray(upgrades)) return 0;
  for (const raw of upgrades) {
    const u = (raw ?? {}) as Record<string, unknown>;
    if (Number(u.id) === BANK_INTEREST_MERIT_ID) {
      const level = Number(u.level);
      if (Number.isFinite(level)) return Math.max(0, Math.min(10, Math.floor(level)));
    }
  }
  return 0;
}

/** 有效 APR（%）：基础 × (1 + 0.05 × merits) × (1 + 0.10 若 TCI) */
export function effectiveApr(baseRatePct: number, merits: number, hasTci: boolean): number {
  const m = Number.isFinite(merits) ? Math.max(0, Math.min(10, merits)) : 0;
  const base = Number.isFinite(baseRatePct) && baseRatePct > 0 ? baseRatePct : 0;
  return base * (1 + 0.05 * m) * (hasTci ? 1.1 : 1);
}

export interface BankHurdle {
  days: number;
  baseRatePct: number;
  effectiveAprPct: number;
}

/** 各期限有效 APR 取最高（同值取期限短的？保持首个最大：按 days 升序，>` 才替换 → 同值取最短期限） */
export function hurdleFromBank(rates: BankRate[], meritLevel: number, hasTci: boolean): BankHurdle | null {
  let best: BankHurdle | null = null;
  for (const r of rates) {
    const eff = effectiveApr(r.rate, meritLevel, hasTci);
    if (!(eff > 0)) continue;
    if (!best || eff > best.effectiveAprPct) {
      best = { days: r.days, baseRatePct: r.rate, effectiveAprPct: eff };
    }
  }
  return best;
}

/** 门槛取值：thresholdMode='bank' 且银行可用 → 用银行有效 APR；否则手填（负数 / 非法按 0） */
export function resolveHurdle(
  cfg: Pick<StocksConfig, 'thresholdMode' | 'manualThresholdPct'>,
  bankHurdle: number | null,
): number {
  if (cfg.thresholdMode === 'bank' && bankHurdle != null && bankHurdle > 0) return bankHurdle;
  const m = Number(cfg.manualThresholdPct);
  return Number.isFinite(m) && m > 0 ? m : 0;
}
