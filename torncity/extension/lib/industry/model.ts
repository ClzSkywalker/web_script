// 行业分析域 · 纯算法层（禁 DOM / 存储 / 网络 / 扩展 API，Node 下直测）
// 一切"算"都在这里：周键、聚合、星级分布、晋升门槛 + 可信度、快照差分、成本与派生指标。
// 视图与 store 只调用、不重算（需求 docs/行业分析/需求文档.md §3.3 / §5）。

import type {
  CostBreakdown, CostConfig, Credibility, IndustryAnalysis, IndustryCompany, IndustryWeekRow,
  SnapshotDiff, StarBucket, StockPrices, ThresholdRow,
} from './types';

const pad2 = (n: number): string => String(n).padStart(2, '0');

/** 星级归一：非法值按 0，超过 10 按 10 */
export function starOf(rating: unknown): number {
  const v = Number(rating);
  if (!Number.isFinite(v) || v <= 0) return 0;
  return Math.min(10, Math.round(v));
}

/**
 * 周键：返回该时刻所在 UTC 周的周一（'YYYY-MM-DD'）。
 * 全模块唯一的"周"入口——禁止在别处用本地时区算周（tcm-ext 的本地/UTC 混用即事故来源）。
 */
export function weekKeyUTC(ts: number): string {
  const d = new Date(ts);
  const back = (d.getUTCDay() + 6) % 7;               // 周一 = 0
  const monday = Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate() - back);
  const m = new Date(monday);
  return `${m.getUTCFullYear()}-${pad2(m.getUTCMonth() + 1)}-${pad2(m.getUTCDate())}`;
}

/** 上半中位数（偶数取偏上那个）：与原型/需求口径一致，避免均值分支 */
function medianUpper(sortedAsc: number[]): number {
  if (!sortedAsc.length) return 0;
  return sortedAsc[sortedAsc.length >> 1];
}

/**
 * 正收入公司的中位数（官方数据里大量空壳公司周收入为 0——花店 76%、唱片店 31%、安保 22%，
 * 直接取全量中位会把廉价行业压成 $0，回本周数随之失去意义）。全量口径的统计留给 avg/zeroIncome。
 */
export function medianOfEarning(values: number[]): number {
  const pos = values.filter((v) => v > 0).sort((a, b) => a - b);
  return medianUpper(pos);
}

const mean = (xs: number[]): number => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : 0);

/** 员工填充：Σhired / Σcapacity；空数据 rate=null（视图显示 —） */
export function fillRate(rows: Array<{ hired: number; capacity: number }>): { rate: number | null; vacancies: number } {
  let hired = 0, capacity = 0;
  for (const r of rows) { hired += r.hired || 0; capacity += r.capacity || 0; }
  return { rate: capacity > 0 ? hired / capacity : null, vacancies: Math.max(0, capacity - hired) };
}

/** 星级分布：固定 11 项（10★ → 0★），空档 count=0 */
export function starDistribution(cs: IndustryCompany[]): StarBucket[] {
  const groups: IndustryCompany[][] = Array.from({ length: 11 }, () => []);
  for (const c of cs) groups[starOf(c.rating)].push(c);
  const total = cs.length || 1;
  const out: StarBucket[] = [];
  for (let s = 10; s >= 0; s--) {
    const g = groups[s];
    const w = g.map((c) => c.incomeWeekly).sort((a, b) => a - b);
    const d = g.map((c) => c.incomeDaily).sort((a, b) => a - b);
    const f = fillRate(g);
    out.push({
      star: s,
      count: g.length,
      share: g.length / total,
      minWeekly: w[0] ?? 0,
      maxWeekly: w[w.length - 1] ?? 0,
      medianWeekly: medianOfEarning(w),
      minDaily: d[0] ?? 0,
      maxDaily: d[d.length - 1] ?? 0,
      fill: f.rate ?? 0,
    });
  }
  return out;
}

/** 快照差分：新增 / 消失 / 换导演。prev 为空时三者皆空（恢复后不误判全量新增） */
export function diffSnapshots(prev: IndustryCompany[], next: IndustryCompany[]): SnapshotDiff {
  if (!prev.length) return { added: [], removed: [], directorChanges: [] };
  const prevMap = new Map(prev.map((c) => [c.id, c]));
  const nextIds = new Set(next.map((c) => c.id));
  const added: number[] = [];
  const directorChanges: number[] = [];
  for (const c of next) {
    const p = prevMap.get(c.id);
    if (!p) { added.push(c.id); continue; }
    if (p.directorId != null && c.directorId != null && p.directorId !== c.directorId) directorChanges.push(c.id);
  }
  const removed: number[] = [];
  for (const p of prev) if (!nextIds.has(p.id)) removed.push(p.id);
  return { added, removed, directorChanges };
}

export interface AggregateInput {
  typeId: number;
  week: string;
  companiesTimestamp: number;
  syncedAt: number;
}

/** 周聚合行（纯函数；同周重算即覆盖） */
export function aggregateWeek(cs: IndustryCompany[], input: AggregateInput, diff: SnapshotDiff): IndustryWeekRow {
  const raw = cs.map((c) => c.incomeWeekly);
  const incomes = raw.filter((v) => v > 0).sort((a, b) => a - b);
  return {
    key: `${input.typeId}:${input.week}`,
    typeId: input.typeId,
    week: input.week,
    active: cs.length,
    added: diff.added.length,
    removed: diff.removed.length,
    directorChanges: diff.directorChanges.length,
    avgRating: Number(mean(cs.map((c) => starOf(c.rating))).toFixed(2)),
    tenStar: cs.filter((c) => starOf(c.rating) === 10).length,
    incomeTotal: raw.reduce((a, b) => a + b, 0),
    incomeAvg: Math.round(raw.reduce((a, b) => a + b, 0) / Math.max(1, raw.length)),
    incomeMedian: medianUpper(incomes),
    zeroIncome: raw.filter((v) => v <= 0).length,
    customersWeekly: cs.reduce((a, c) => a + (c.customersWeekly || 0), 0),
    hired: cs.reduce((a, c) => a + (c.hired || 0), 0),
    capacity: cs.reduce((a, c) => a + (c.capacity || 0), 0),
    hiringCount: cs.filter((c) => c.applicationsAllowed).length,
    dataQuality: cs.filter((c) => !Number.isFinite(Number(c.rating)) || Number(c.rating) <= 0 || c.incomeWeekly <= 0).length,
    companiesTimestamp: input.companiesTimestamp,
    syncedAt: input.syncedAt,
  };
}

const CRED_RATIO_MAX = 0.2;
const CRED_DENSITY_MAX = 0.25;

function credibilityOf(
  n: number, target: number, blockers: number, sorted: IndustryCompany[], rank: number,
): { level: Credibility; reasons: string[] } {
  const reasons: string[] = [];
  const okSample = n >= 100;
  const okTarget = target >= 5;
  if (!okSample) reasons.push(`样本仅 ${n} 家`);
  if (!okTarget) reasons.push(`目标档仅 ${target} 家`);
  const okBlockers = target > 0 && blockers / target <= CRED_RATIO_MAX;
  if (!okBlockers) reasons.push(`占位者 ${blockers} 家（${Math.round((blockers / Math.max(1, target)) * 100)}%）`);
  const cur = sorted[rank - 1]?.incomeWeekly ?? 0;
  const far = sorted[rank + 4]?.incomeWeekly;
  const density = cur > 0 && far != null ? Math.abs(cur - far) / cur : 1;
  const okDensity = density <= CRED_DENSITY_MAX;
  if (!okDensity) reasons.push(`门槛附近收入跨度 ${Math.round(density * 100)}%`);

  const level: Credibility = okSample && okTarget && okBlockers && okDensity
    ? 'high'
    : (okSample && okTarget ? 'mid' : 'low');
  return { level, reasons };
}

/**
 * 晋升门槛（估算）：按周收入排名 + 当前星级分布反推名额，占位者顺延。
 * 不变量：quotaFrom ≥ 1、quotaTo ≤ n、thresholdRank ≥ quotaTo、thresholdWeekly 恒 > 0 或 null。
 */
export const MIN_SAMPLE = 10;   // 少于该家数不估算（需求 §5 F2 降级）

export function computeThresholds(cs: IndustryCompany[]): ThresholdRow[] {
  const n = cs.length;
  if (n < MIN_SAMPLE) {
    return Array.from({ length: 10 }, (_, i) => {
      const s = 9 - i;
      return {
        fromStar: s, toStar: s + 1, quotaFrom: 1, quotaTo: 0, blockers: 0,
        thresholdRank: null, thresholdWeekly: null, thresholdDaily: null,
        credibility: 'low', credibilityReasons: [n ? `样本过少（${n} 家 < ${MIN_SAMPLE}）` : '无数据'],
      };
    });
  }

  const sorted = [...cs].sort((a, b) => (b.incomeWeekly - a.incomeWeekly) || (a.id - b.id));
  const cnt = Array.from({ length: 11 }, () => 0);
  for (const c of cs) cnt[starOf(c.rating)]++;

  const rows: ThresholdRow[] = [];
  let cum = 0;
  for (let s = 9; s >= 0; s--) {
    const target = cnt[s + 1];
    const quotaFrom = cum + 1;
    cum += target;
    const quotaTo = Math.min(s === 0 ? n : cum, n);

    if (target === 0) {
      rows.push({
        fromStar: s, toStar: s + 1, quotaFrom, quotaTo, blockers: 0,
        thresholdRank: null, thresholdWeekly: null, thresholdDaily: null,
        credibility: 'low', credibilityReasons: [`该档暂无公司（名额未知）`],
      });
      continue;
    }

    let blockers = 0;
    for (let i = 0; i < quotaTo; i++) if (starOf(sorted[i].rating) < s) blockers++;
    let rank = Math.min(quotaTo + blockers, n);
    while (rank <= n && (sorted[rank - 1]?.incomeWeekly ?? 0) <= 0) rank++;

    const thresholdWeekly = rank <= n ? sorted[rank - 1].incomeWeekly : null;
    const thresholdRank = thresholdWeekly != null ? rank : null;
    const cred = thresholdWeekly != null
      ? credibilityOf(n, target, blockers, sorted, rank)
      : { level: 'low' as Credibility, reasons: ['门槛位置无有效收入'] };

    rows.push({
      fromStar: s, toStar: s + 1, quotaFrom, quotaTo, blockers,
      thresholdRank,
      thresholdWeekly,
      thresholdDaily: thresholdWeekly != null ? Math.ceil(thresholdWeekly / 7) : null,
      credibility: cred.level,
      credibilityReasons: cred.reasons,
    });
  }
  return rows;
}

/** 详情页一次算完：分布 + 门槛 + 汇总（视图零计算） */
export function analyzeIndustry(cs: IndustryCompany[]): IndustryAnalysis {
  const raw = cs.map((c) => c.incomeWeekly);
  const incomes = raw.filter((v) => v > 0).sort((a, b) => a - b);
  return {
    n: cs.length,
    distribution: starDistribution(cs),
    thresholds: computeThresholds(cs),
    totalIncome: raw.reduce((a, b) => a + b, 0),
    avgIncome: Math.round(raw.reduce((a, b) => a + b, 0) / Math.max(1, raw.length)),
    medianIncome: medianUpper(incomes),
    avgRating: Number(mean(cs.map((c) => starOf(c.rating))).toFixed(2)),
    tenStar: cs.filter((c) => starOf(c.rating) === 10).length,
    hired: cs.reduce((a, c) => a + (c.hired || 0), 0),
    capacity: cs.reduce((a, c) => a + (c.capacity || 0), 0),
    hiringCount: cs.filter((c) => c.applicationsAllowed).length,
    dataQuality: cs.filter((c) => !Number.isFinite(Number(c.rating)) || Number(c.rating) <= 0 || c.incomeWeekly <= 0).length,
  };
}

// ───────── 成本与派生（F5） ─────────

/** 规模档位：占启动成本比例 / 人数倍率 */
export const SIZE_TIERS = [0, 0.10, 0.20, 0.30, 0.40, 0.50, 0.60];
export const SIZE_RATIO = [1, 1.25, 1.5, 1.75, 2, 2.25, 2.5];
export const STAFF_TIERS = [0, 0.025, 0.05, 0.075, 0.10, 0.125, 0.15];
export const WH_TIERS = [0, 0.05, 0.10, 0.15, 0.20, 0.25, 0.30];

/** 末两档需 BUS3130（仓库 wiki 未标，待游戏内核对） */
export const EDU_GATED = { size: [5, 6], staff: [5, 6], wh: [] as number[] };

/** 升满倍率：1 + 210% + 52.5% + 105% */
export const FULL_RATIO = 1 + SIZE_TIERS.reduce((a, b) => a + b, 0) + STAFF_TIERS.reduce((a, b) => a + b, 0)
  + WH_TIERS.reduce((a, b) => a + b, 0);

export function tierEmployees(defaultSize: number, sizeIndex: number): number {
  const ratio = SIZE_RATIO[sizeIndex] ?? 1;
  return Math.floor(defaultSize * ratio);
}

/** 单档升级步进价（价格表里的那一行：升到该档要额外付的钱） */
export function tierCost(startupCost: number, track: 'size' | 'staff' | 'wh', index: number): number {
  const table = track === 'size' ? SIZE_TIERS : track === 'staff' ? STAFF_TIERS : WH_TIERS;
  return Math.round(startupCost * (table[index] ?? 0));
}

/** 升到第 index 档的累计花费（1..index 的步进之和；index=0 → 0） */
export function cumulativeTierCost(startupCost: number, track: 'size' | 'staff' | 'wh', index: number): number {
  const table = track === 'size' ? SIZE_TIERS : track === 'staff' ? STAFF_TIERS : WH_TIERS;
  return Math.round(startupCost * table.slice(1, index + 1).reduce((a, b) => a + b, 0));
}

export function fullCost(startupCost: number): number {
  return Math.round(startupCost * FULL_RATIO);
}

/** 股票加成成本：持股数 × 现价，取不到价的按 0（视图标注） */
export const STOCK_SHARES = { TGP: 2_500_000, TCP: 1_000_000, SYS: 3_000_000 } as const;

export function costBreakdown(cfg: CostConfig, startupCost: number, prices: StockPrices | null): CostBreakdown {
  const size = cumulativeTierCost(startupCost, 'size', cfg.size);
  const staff = cumulativeTierCost(startupCost, 'staff', cfg.staff);
  const wh = cumulativeTierCost(startupCost, 'wh', cfg.wh);
  const px = (k: keyof typeof STOCK_SHARES, on: boolean): number =>
    on && prices && prices[k] != null ? STOCK_SHARES[k] * Number(prices[k]) : 0;
  const stocks = px('TGP', cfg.tgp) + px('TCP', cfg.tcp) + px('SYS', cfg.sys);
  return { base: startupCost, size, staff, wh, stocks, total: startupCost + size + staff + wh + stocks };
}

/** 回本周数（毛利口径）：置办成本 ÷ 中位周收入；中位为 0 返回 null */
export function paybackWeeks(full: number, medianWeekly: number): number | null {
  if (!Number.isFinite(full) || !Number.isFinite(medianWeekly) || medianWeekly <= 0) return null;
  return full / medianWeekly;
}

export function defaultCostConfig(): CostConfig {
  return { size: 0, staff: 0, wh: 0, tgp: false, tcp: false, sys: false, eduDone: true };
}

/** 三态排序：dir 0 = 默认序（调用方兜底），1 = 升，2 = 降（与 lib/ui/triSort 契约一致） */
export function sortByKey<T extends Record<string, unknown>>(rows: T[], key: string | null, dir: 0 | 1 | 2): T[] {
  if (!key || !dir) return rows;
  const mul = dir === 1 ? 1 : -1;
  return [...rows].sort((a, b) => {
    const x = a[key], y = b[key];
    if (typeof x === 'string' || typeof y === 'string') return String(x ?? '').localeCompare(String(y ?? '')) * mul;
    return ((Number(x) || 0) - (Number(y) || 0)) * mul;
  });
}
