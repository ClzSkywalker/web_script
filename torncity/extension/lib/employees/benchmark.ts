// 同行岗位基准（需求 §12）：队列筛选 → 逐岗统计 → 共识编制 → 与我司差异
// 纯函数，Node 可测；不碰 DOM/存储/网络（跨域数据由 lib/app/staffing.ts 取好再传进来）。
//
// 口径（§12.3/§12.5，2026-12-03 用户确认）：
//   队列 = 同行业 + 同容量 + **满编（hired = capacity）** + 正周收入；按周收入降序取 Top 10（固定，不按比例）
//          —— 未满编的只露出残缺编制，不算「前 10」，直接排除（2026-12-03 用户裁定：必须塞满人）
//   星级 = 默认只看**同星**（§13.3，2026-12-05 用户裁定：10 星与 7 星的优质员工含量差太多，参考意义不大）；
//          同星合格池不足 5 家 → 放宽到相邻 1 星并标注；我司不进自己的基准。「不限星级」= §12.3 原口径
//   统计 = 逐岗中位 / 均值 / 众数 / 共识度（支持中位的家数 ÷ 样本数）
//   推荐 = 中位取整 + 最大余数法填满容量；中位 ≥1 的岗位保底 1（头部有、你配 0 等于没抄到）
//   不给任何岗位特权：不区分硬编制/弹性/生产

import { CONFIG } from '../core/config';

/** 队列候选（IndustryCompany 结构上直接满足；本域不 import industry 域） */
export interface CohortCandidate {
  id: number;
  name: string;
  rating: number;
  incomeWeekly: number;
  hired: number;
  capacity: number;
}

/** 采到构成的一家公司 */
export interface BenchSample extends CohortCandidate {
  positions: Record<string, number>;
}

export interface BenchStat {
  name: string;
  /** 中位人数（10 家满编样本取中位；可能带 .5） */
  median: number;
  mean: number;
  /** 众数（整数，胶囊与直方图用） */
  mode: number;
  /** 共识度：支持中位的家数（四舍五入后比较） */
  agree: number;
  n: number;
  vals: number[];
}

export interface BenchDiff {
  name: string;
  current: number;
  target: number;
  delta: number;
}

export interface BenchConfidence {
  level: 'high' | 'mid' | 'low';
  label: string;
  /** 触发该档的原因（UI 悬停 / 结论条小字） */
  reason: string;
}

/** 队列筛选条件（星级部分可省略：省略 = 不限星级，即 §12.3 原口径） */
export interface CohortFilter {
  /** 星级；null / undefined = 不限星级 */
  rating?: number | null;
  /** 星级容差：0 = 只看同星（默认）；1 = 放宽到相邻 1 星 */
  widen?: 0 | 1;
  /** 排除的公司 id（我司不进自己的基准） */
  excludeId?: number | null;
}

/** 实际采用的队列口径（resolveCohortScope 的产物；自带排除项，可直接当 CohortFilter 用） */
export interface CohortScope extends CohortFilter {
  rating: number | null;
  widen: 0 | 1;
  excludeId: number | null;
  /** 同星合格池不足时放宽到了相邻 1 星（界面要标注） */
  widened: boolean;
  /** 同星（不放宽）的合格池家数；不限星级时 = pool */
  sameStar: number;
  /** 该口径下的合格池家数 */
  pool: number;
}

/** 某星级的合格池家数（星级档按钮用；全部来自本地名录，0 请求） */
export interface StarPool {
  rating: number;
  pool: number;
}

export const BENCH_SAMPLE = CONFIG.BENCH_SAMPLE;        // 固定样本量（用户 D1 = 10 家）
export const BENCH_MIN_SAMPLE = CONFIG.BENCH_MIN_SAMPLE; // 少于该家数标「低可信」；同星池不足也是这条线 → 放宽
export const BENCH_TTL_MS = CONFIG.TTL_STAFF_MS;       // 单公司构成缓存 7 天
export const BENCH_COVERAGE_WARN = 0.2;                // 覆盖率警示线（仅提示，不拦）

const round1 = (v: number): number => Math.round(v * 10) / 10;

/**
 * 合格池（准入条件，先筛后取）：
 *   ① `capacity = 我方容量`（岗位数一致，收入才可横向比）
 *   ② `hired >= capacity`（满编——未满编的只露出残缺编制，18 人档只见 17 个坑，折算只是猜，直接不算）
 *   ③ `incomeWeekly > 0`（0 收入多为空壳/停摆）
 *   ④ 星级（可选）：|rating − 选定星级| ≤ widen；以及排除我司（§13.3）
 * 顺序固定为 **先筛池、再按周收入降序**（并列看星级、再按 id 稳定）；
 * 不是「先取 Top 10 再剔除不合格的」——那样会白丢样本（2026-12-03 用户裁定）。
 */
export function qualifiedPool<T extends CohortCandidate>(list: T[], capacity: number, filter?: CohortFilter): T[] {
  if (!Number.isFinite(capacity) || capacity <= 0) return [];
  const rating = filter?.rating ?? null;
  const widen = filter?.widen ?? 0;
  const excludeId = filter?.excludeId ?? null;
  return list
    .filter((c) => Number(c.capacity) === capacity && Number(c.hired) >= capacity && Number(c.incomeWeekly) > 0
      && (rating == null || Math.abs(Number(c.rating) - rating) <= widen)
      && (excludeId == null || Number(c.id) !== excludeId))
    .sort((a, b) => (b.incomeWeekly - a.incomeWeekly) || (b.rating - a.rating) || (a.id - b.id));
}

/**
 * 样本 = 合格池里周收入最强的 N 家（池里有 10 家就一定是 10 家）。
 * 放宽到相邻 1 星时**同星优先**：同星的先按周收入取，不够再用相邻星按周收入补（同星更可比）。
 */
export function selectCohort<T extends CohortCandidate>(
  list: T[],
  capacity: number,
  limit: number = BENCH_SAMPLE,
  filter?: CohortFilter,
): T[] {
  const pool = qualifiedPool(list, capacity, filter);
  if (filter?.rating == null || !filter.widen) return pool.slice(0, Math.max(1, limit));
  const star = filter.rating;
  return pool.sort((a, b) => Math.abs(Number(a.rating) - star) - Math.abs(Number(b.rating) - star)).slice(0, Math.max(1, limit));
}

/** 各星级的合格池家数（升序，只列有公司的星级；0 请求） */
export function starPoolCounts(list: CohortCandidate[], capacity: number, excludeId?: number | null): StarPool[] {
  const byRating = new Map<number, number>();
  for (const c of qualifiedPool(list, capacity, { excludeId })) {
    const r = Number(c.rating) || 0;
    byRating.set(r, (byRating.get(r) ?? 0) + 1);
  }
  return [...byRating.entries()].sort((a, b) => a[0] - b[0]).map(([rating, pool]) => ({ rating, pool }));
}

/**
 * 队列口径（§13.3）：给了星级 → 同星池 ≥ minSample 就用同星；不足 → 放宽到相邻 1 星（widened = true，
 * 界面必须标注）。没给星级（或非法）→ 不限星级，即 §12.3 原口径。放宽后仍不足的，交给 benchConfidence 标低可信。
 */
export function resolveCohortScope(
  list: CohortCandidate[],
  capacity: number,
  opts: { rating?: number | null; minSample?: number; excludeId?: number | null } = {},
): CohortScope {
  const excludeId = opts.excludeId ?? null;
  const rating = Number(opts.rating);
  if (!Number.isFinite(rating) || rating <= 0) {
    const pool = qualifiedPool(list, capacity, { excludeId }).length;
    return { rating: null, widen: 0, excludeId, widened: false, sameStar: pool, pool };
  }
  const sameStar = qualifiedPool(list, capacity, { rating, widen: 0, excludeId }).length;
  if (sameStar >= (opts.minSample ?? BENCH_MIN_SAMPLE)) {
    return { rating, widen: 0, excludeId, widened: false, sameStar, pool: sameStar };
  }
  const pool = qualifiedPool(list, capacity, { rating, widen: 1, excludeId }).length;
  // 相邻星一家都没有时放宽等于没放宽：不标 widened，免得界面白挂一个「放宽」标注
  const widened = pool > sameStar;
  return { rating, widen: widened ? 1 : 0, excludeId, widened, sameStar, pool };
}

/** 口径的一句话（结论条 / 悬停）：同星 8★ · 放宽到相邻 1 星（7–9★）· 不限星级 */
export function cohortScopeLabel(scope: CohortFilter): string {
  if (scope.rating == null) return '不限星级';
  const r = Number(scope.rating);
  if (!scope.widen) return `同星 ${r}★`;
  const lo = Math.max(1, r - 1), hi = Math.min(10, r + 1);
  return `放宽到相邻 1 星（${lo}–${hi}★）`;
}

/** 同容量但未满编、已被排除的公司数（队列说明用） */
export function countUnfilled(list: CohortCandidate[], capacity: number): number {
  return list.filter((c) => Number(c.capacity) === capacity && Number(c.hired) < capacity).length;
}

/** 同容量但无正收入的公司数（队列说明用：0 收入多为空壳） */
export function countZeroIncome(list: CohortCandidate[], capacity: number): number {
  return list.filter((c) => Number(c.capacity) === capacity && !(Number(c.incomeWeekly) > 0)).length;
}

/** 逐岗统计；names 决定输出顺序（catalog 顺序在前，样本里出现的未知岗位追加在后） */
export function aggregateStaff(samples: BenchSample[], names: string[]): BenchStat[] {
  const seen = new Set(names);
  const extra: string[] = [];
  for (const s of samples) {
    for (const name of Object.keys(s.positions)) {
      if (seen.has(name)) continue;
      seen.add(name);
      extra.push(name);
    }
  }
  const order = [...names, ...extra.sort((a, b) => a.localeCompare(b))];
  return order.map((name) => {
    const vals = samples.map((s) => Math.max(0, Math.round(Number(s.positions[name]) || 0)));
    const n = vals.length;
    if (!n) return { name, median: 0, mean: 0, mode: 0, agree: 0, n: 0, vals: [] };
    const sorted = [...vals].sort((a, b) => a - b);
    const mid = sorted[Math.floor(n / 2)];
    const median = n % 2 ? mid : round1((sorted[n / 2 - 1] + sorted[n / 2]) / 2);
    const mean = round1(vals.reduce((a, b) => a + b, 0) / n);
    const freq = new Map<number, number>();
    for (const v of vals) freq.set(v, (freq.get(v) ?? 0) + 1);
    let mode = sorted[0], best = 0;
    for (const [v, k] of freq) if (k > best || (k === best && v > mode)) { mode = v; best = k; }
    const medKey = Math.round(median);
    const agree = vals.filter((v) => v === medKey).length;
    return { name, median, mean, mode, agree, n, vals };
  });
}

/**
 * 共识编制：逐岗中位 → 取整 → 最大余数法填到容量。
 * 1) base = floor(median)，中位 ≥1 的岗位保底 1；2) 余量按小数部分降序补 1；
 * 3) 超编时从最大的岗位（>1）往下削。保证 Σ = capacity。
 */
export function buildTargets(stats: BenchStat[], capacity: number): Record<string, number> {
  const cap = Math.max(0, Math.floor(Number(capacity) || 0));
  const out: Record<string, number> = {};
  if (!cap) return out;
  const rows = stats.map((s, index) => {
    const median = Math.max(0, Number(s.median) || 0);
    let base = Math.floor(median);
    if (median >= 1 && base < 1) base = 1;
    return { name: s.name, index, median, base, frac: median - Math.floor(median) };
  });
  let sum = rows.reduce((a, r) => a + r.base, 0);
  if (sum < cap) {
    // 余量按小数部分降序；并列时中位大者优先，再按 catalog 顺序
    const ranked = [...rows].sort((a, b) => (b.frac - a.frac) || (b.median - a.median) || (a.index - b.index));
    for (let i = 0; sum < cap && ranked.length; i++, sum++) ranked[i % ranked.length].base += 1;
  } else if (sum > cap) {
    // 超编：从基准人数最多的岗位开始削（>1 才削，避免把岗位削没）
    while (sum > cap) {
      const cand = [...rows].filter((r) => r.base > 1).sort((a, b) => (b.base - a.base) || (a.index - b.index))[0];
      if (!cand) break;
      cand.base -= 1;
      sum -= 1;
    }
  }
  for (const r of rows) out[r.name] = r.base;
  return out;
}

/** 与我司现值逐岗差异（含 0 值岗位，UI 才能显示「我司 0」） */
export function diffTargets(
  targets: Record<string, number>,
  current: Record<string, number> | null | undefined,
  names?: string[],
): BenchDiff[] {
  const order = names?.length ? names : Object.keys(targets);
  return order.map((name) => {
    const target = Number(targets[name]) || 0;
    const cur = Number(current?.[name]) || 0;
    return { name, current: cur, target, delta: target - cur };
  });
}

/**
 * 样本可信度（§12.5 第 6 步）：最差岗位的共识度决定整份编制。
 * ≥8/10 高 · 5–7/10 中 · <5/10 低（低 = 头部自己都没统一，别把折中当答案）。
 */
export function benchConfidence(stats: BenchStat[]): BenchConfidence {
  const n = stats[0]?.n ?? 0;
  if (n < BENCH_MIN_SAMPLE) {
    return { level: 'low', label: '低', reason: `样本仅 ${n} 家（少于 ${BENCH_MIN_SAMPLE} 家，只作参考）` };
  }
  const used = stats.filter((s) => Number(s.median) > 0 || s.agree > 0);
  const worst = [...used].sort((a, b) => a.agree / Math.max(1, a.n) - b.agree / Math.max(1, b.n))[0];
  if (!worst) return { level: 'low', label: '低', reason: '样本无有效岗位数据' };
  const ratio = worst.agree / Math.max(1, worst.n);
  if (ratio >= 0.8) {
    return { level: 'high', label: '高', reason: `${used.length} 个岗位的共识度都 ≥8/10，头部编制高度一致` };
  }
  if (ratio >= 0.5) {
    const split = used.filter((s) => s.agree / Math.max(1, s.n) < 0.8).map((s) => s.name);
    return { level: 'mid', label: '中', reason: `${split.slice(0, 3).join('、')} 存在分歧（最低 ${worst.agree}/${worst.n}）` };
  }
  return {
    level: 'low',
    label: '低',
    reason: `${worst.name} 只有 ${worst.agree}/${worst.n} 家一致，头部自己都没统一，别把折中当答案`,
  };
}

/** 覆盖率（Top 10 ÷ 同容量队列） */
export function coverageOf(sampleSize: number, cohortSize: number): number | null {
  if (!cohortSize || cohortSize <= 0) return null;
  return sampleSize / cohortSize;
}

export { round1 };
