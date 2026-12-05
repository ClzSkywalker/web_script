// 同行排班基准（需求 §13.4–13.6）：谁坐哪个座 → 司内强 / 中 / 弱 → 逐岗强人率 → 优先岗排序
// 纯函数，Node 可测；他司员工的属性总量由 lib/app/peerSeating.ts 取好再传进来，本文件不碰存储/网络。
//
// 数据现实（官方规范快照 docs/torn-openapi.json，2026-12-05 复核）：
//   他司名单 /company/{id}/employees 只有 id / 姓名 / 岗位 / 在司天数，没有属性；三项分项 workstats 只能读自己；
//   对他人公开可读的只有 /user/{id}/hof 的 working_stats（三项之和）。所以「强弱」只能按属性总量论，
//   分项够不够某个岗位（拟合）只有我司自己算得出（mySeatStats）。
//
// 口径（2026-12-05 用户裁定：优先岗不手工标，由同行的实际排班数据排出）：
//   属性总量 = MAN + INT + END；强 / 弱 = 各公司内部按总量排前 ⌈n/3⌉ / 后 ⌈n/3⌉ 的人（司内相对，公司之间训练水平不同不影响）
//   强人率 = 该岗位「强的人坐的座位 ÷ 有总量数据的座位」；随机排班的期望是 1/3
//   必然不足 = 属性总量 < 岗位两项要求之和 → 分项再怎么分也到不了 100%
//   优先岗 = 强人率高出随机水平「足够多」的岗位：判定线 = 基准 + z × 标准差，座位越少线越高（5 个座位要 ≥80%，45 个要 ≥47%）
//   数据不足不出优先岗：有排班数据的样本公司 < 3 家 → 一个都不出；岗位在样本里不足 3 个座位 → 该岗位不进
//   只做描述、不下因果结论：同行都这么做 ≠ 这样做收入更高（收益用经营数据的客户/日事后验证）

import { CONFIG } from '../core/config';
import { fitRatio, type Stats } from './effectiveness';
import type { PositionDef } from './company/adapter';

/** 司内强弱档：high = 属性总量前 1/3，low = 后 1/3，mid = 其余 */
export type Strength = 'high' | 'mid' | 'low';

/** 一个座位：某人坐在某岗位，他的属性总量与司内强弱档 */
export interface SeatStrength {
  position: string;
  /** 属性总量（MAN + INT + END）；null = 没取到 */
  total: number | null;
  /** 司内强弱档；没总量 → null */
  strength: Strength | null;
}

/** 一家样本公司的排班（名录字段随行，表里并列给出，只做描述） */
export interface SeatingSample {
  id: number;
  name?: string;
  rating: number;
  incomeWeekly: number;
  customersDaily: number;
  seats: SeatStrength[];
}

export interface SeatStat {
  name: string;
  /** 有属性总量的座位数（各比率的分母） */
  seats: number;
  /** 有该岗位座位的公司数（不论有没有总量） */
  companies: number;
  high: number;
  mid: number;
  low: number;
  /** 强人率 = high ÷ seats（0~1）；没有可比座位时 null */
  highRate: number | null;
  /** 弱者率 = low ÷ seats */
  lowRate: number | null;
  /** 属性总量中位数（下中位，保守） */
  medianTotal: number | null;
  /** 属性总量 < 岗位两项要求之和（必然不达标）的座位数 */
  short: number;
  /** 必然不足占比；岗位不在岗位表里（没有要求可比）时 null */
  shortRate: number | null;
}

/** 优先岗一行：由同行强人率排出，不是人工标的 */
export interface PriorityRow {
  name: string;
  /** 优先级档：1 最高；强人率并列的岗位同档 */
  tier: number;
  /** 同行强人率（0~1） */
  rate: number;
  /** 该岗位这次的判定线（随座位数变：座位越少线越高） */
  cut: number;
  medianTotal: number | null;
  companies: number;
  seats: number;
}

export const SEATING_STRENGTH_CUT = 3;          // 前 1 / 3 为强、后 1 / 3 为弱
export const SEATING_MIN_COMPANIES = 3;         // 有排班数据的样本公司少于此家数 → 不出优先岗
export const SEATING_MIN_SEATS = 3;             // 岗位在样本里少于此座位数 → 不进优先岗（1 个座位碰巧坐着强人不作数）
/** 优先岗判定的宽严：单侧正态分位 z（宽松 ≈ 80% 把握 / 标准 ≈ 95% / 严格 ≈ 99% 不是随机排出来的） */
export const SEATING_LEVELS = { loose: 0.84, standard: 1.65, strict: 2.33 } as const;
export type SeatingLevel = keyof typeof SEATING_LEVELS;

const STAT_KEYS = ['MAN', 'INT', 'END'] as const;

/** 属性总量 = MAN + INT + END；三项缺任一项 → null（算「没数据」，不能当成 0 拉低强弱档） */
export function workTotalOf(stats: Partial<Stats> | null | undefined): number | null {
  if (!stats) return null;
  let sum = 0;
  for (const k of STAT_KEYS) {
    const v = stats[k];
    if (v == null || !Number.isFinite(v)) return null;
    sum += v;
  }
  return sum;
}

/**
 * 司内强弱分档：有总量的人按降序，前 ⌈n/3⌉ 为强、后 ⌈n/3⌉ 为弱，其余为中。
 * 返回与入参同序的档位（没总量的位置为 null）；总量相同按原顺序，结果稳定。
 *
 * 人少时的取整后果（代码审核 2026-12-05 注）：⌈n/3⌉ 向上取整，n = 1 / 4 / 7 时「中」档分别为 0 / 0 / 1 人——
 * 4 人的公司全员非强即弱，强人占比是 50% 而不是 1/3。判定线用的基准是 `pooledBaseRate`（样本里实际的强人占比），
 * 所以小公司样本多时基准会自己抬高，不需要另做修正；但读「强人率」时要知道它对小公司天然偏高。
 */
export function strengthTiers(totals: (number | null | undefined)[]): (Strength | null)[] {
  const out: (Strength | null)[] = totals.map(() => null);
  const known = totals
    .map((t, i) => ({ t, i }))
    .filter((x): x is { t: number; i: number } => x.t != null && Number.isFinite(x.t));
  const n = known.length;
  if (!n) return out;
  known.sort((a, b) => b.t - a.t || a.i - b.i);
  const k = Math.ceil(n / SEATING_STRENGTH_CUT);
  known.forEach((x, rank) => {
    out[x.i] = rank < k ? 'high' : rank >= n - k ? 'low' : 'mid';
  });
  return out;
}

/** 岗位两项要求之和（主 + 副）；岗位不在岗位表里 / 没有要求 → null */
export function reqSumOf(pos: PositionDef | null | undefined): number | null {
  if (!pos) return null;
  const sum = (pos.primary && pos.req > 0 ? pos.req : 0) + (pos.secondary && pos.req2 > 0 ? pos.req2 : 0);
  return sum > 0 ? sum : null;
}

/** 名单（逐人的岗位名）+ 属性总量表 → 一家公司的排班（强弱档在这一步按司内排出） */
export function buildSeats(
  roster: { position: string }[],
  totalOf: (index: number) => number | null | undefined,
): SeatStrength[] {
  const totals = roster.map((_, i) => {
    const t = totalOf(i);
    return t != null && Number.isFinite(t) ? t : null;
  });
  const tiers = strengthTiers(totals);
  return roster.map((e, i) => ({ position: e.position, total: totals[i], strength: tiers[i] }));
}

/** 有排班数据（至少一个有总量的座位）的样本公司数——「数据不足不出优先岗」看的是这个 */
export function seatedCompanyCount(samples: SeatingSample[]): number {
  return samples.filter((s) => s.seats.some((x) => x.total != null)).length;
}

/** 是否达标（拟合 ≥100%）；没数据按不达标 */
export const isQualifiedFit = (fit: number | null | undefined): boolean => (fit ?? 0) >= CONFIG.RATIO_SUFFICIENT;

/** 下中位数（偶数个取偏低者，保守） */
function lowerMedian(xs: number[]): number {
  const s = [...xs].sort((a, b) => a - b);
  return s[Math.floor((s.length - 1) / 2)] ?? 0;
}

/**
 * 逐岗统计；names 决定输出顺序（catalog 顺序在前，样本里出现的未知岗位追加在后）。
 * 样本里没有座位的岗位也保留一行（seats = 0、各比率 null），界面才好显示「无数据」。
 */
export function aggregateSeating(samples: SeatingSample[], names: string[], posMap: Record<string, PositionDef>): SeatStat[] {
  const byName = new Map<string, { totals: number[]; high: number; mid: number; low: number; companies: Set<number> }>();
  for (const s of samples) {
    const seen = new Set<string>();
    for (const seat of s.seats) {
      let g = byName.get(seat.position);
      if (!g) { g = { totals: [], high: 0, mid: 0, low: 0, companies: new Set() }; byName.set(seat.position, g); }
      if (!seen.has(seat.position)) { seen.add(seat.position); g.companies.add(s.id); }
      if (seat.total != null) g.totals.push(seat.total);
      if (seat.strength === 'high') g.high++;
      else if (seat.strength === 'mid') g.mid++;
      else if (seat.strength === 'low') g.low++;
    }
  }
  const extra = [...byName.keys()].filter((n) => !names.includes(n)).sort((a, b) => a.localeCompare(b));
  return [...names, ...extra].map((name) => {
    const g = byName.get(name);
    const totals = g?.totals ?? [];
    const seats = totals.length;
    const req = reqSumOf(posMap[name]);
    const short = req == null ? 0 : totals.filter((t) => t < req).length;
    const high = g?.high ?? 0;
    const low = g?.low ?? 0;
    return {
      name,
      seats,
      companies: g?.companies.size ?? 0,
      high,
      mid: g?.mid ?? 0,
      low,
      highRate: seats ? high / seats : null,
      lowRate: seats ? low / seats : null,
      medianTotal: seats ? lowerMedian(totals) : null,
      short,
      shortRate: seats && req != null ? short / seats : null,
    };
  });
}

/** 全样本的强人基准 = 强的人坐的座位 ÷ 有总量的座位（理论上 1/3；公司人数不能被 3 整除时略高） */
export function pooledBaseRate(stats: SeatStat[]): number {
  const seats = stats.reduce((s, x) => s + x.seats, 0);
  return seats ? stats.reduce((s, x) => s + x.high, 0) / seats : 1 / 3;
}

/** 一家样本公司的属性总量中位数（没有有数据的座位 → null）；证据区并列给出，只做描述 */
export function sampleMedianTotal(sample: SeatingSample): number | null {
  const totals = sample.seats.flatMap((s) => (s.total != null ? [s.total] : []));
  return totals.length ? lowerMedian(totals) : null;
}

/** 一家样本公司里，强的人（司内前 1/3）坐在哪些岗位：岗位名 → 人数 */
export function strongSeatsOf(sample: SeatingSample): Record<string, number> {
  const out: Record<string, number> = {};
  for (const s of sample.seats) {
    if (s.strength === 'high') out[s.position] = (out[s.position] ?? 0) + 1;
  }
  return out;
}

/** 优先岗判定线：基准 + z × 标准差（单侧正态近似），封顶 100%——座位越少，线越高 */
export function priorityCut(seats: number, baseRate: number, z: number): number {
  const n = Math.max(1, Number(seats) || 0);
  const p = Number.isFinite(baseRate) ? Math.min(1, Math.max(0, baseRate)) : 1 / 3;
  return Math.min(1, p + z * Math.sqrt((p * (1 - p)) / n));
}

/**
 * 优先岗（§13.6）：强人率 ≥ 判定线的岗位，按强人率降序；并列看中位总量，再按入参顺序。
 * 强人率相同的岗位归同一档（tier），同档平权。
 * @param opts.level         判定宽严（默认标准）；也可直接给 z
 * @param opts.baseRate      强人基准；省略 = 按本表实际比例
 * @param opts.sampleCompanies 有排班数据的样本公司数；省略时按各行 companies 的最大值估
 */
export function priorityPositions(
  stats: SeatStat[],
  opts: { level?: SeatingLevel; z?: number; baseRate?: number; minCompanies?: number; minSeats?: number; sampleCompanies?: number } = {},
): PriorityRow[] {
  const companies = opts.sampleCompanies ?? stats.reduce((m, s) => Math.max(m, s.companies), 0);
  if (companies < (opts.minCompanies ?? SEATING_MIN_COMPANIES)) return [];
  const z = opts.z ?? SEATING_LEVELS[opts.level ?? 'standard'];
  const base = opts.baseRate ?? pooledBaseRate(stats);
  const minSeats = opts.minSeats ?? SEATING_MIN_SEATS;
  const picked = stats
    .map((s, index) => ({ s, index, cut: priorityCut(s.seats, base, z) }))
    .filter((x) => x.s.seats >= minSeats && x.s.highRate != null && x.s.highRate >= x.cut)
    .sort((a, b) => (b.s.highRate ?? 0) - (a.s.highRate ?? 0) || (b.s.medianTotal ?? 0) - (a.s.medianTotal ?? 0) || a.index - b.index);
  const rows: PriorityRow[] = [];
  let tier = 0;
  let prev = Number.NaN;
  for (const { s, cut } of picked) {
    const rate = s.highRate ?? 0;
    if (rate !== prev) { tier++; prev = rate; }
    rows.push({ name: s.name, tier, rate, cut, medianTotal: s.medianTotal, companies: s.companies, seats: s.seats });
  }
  return rows;
}

/** 我司逐岗情况（排班表「我司」列用）：达标看精确拟合（我司有三项分项），强弱档与同行同口径 */
export interface MySeatStat {
  /** 在职人数 */
  seats: number;
  /** 精确拟合 ≥100% 的人数 */
  ok: number;
  rate: number | null;
  /** 有属性总量的人数（强弱比率的分母） */
  known: number;
  high: number;
  mid: number;
  low: number;
}

/**
 * 我司逐岗统计：在职员工 × 岗位要求。rows = 员工页 makeRow 产物的最小子集；
 * 达标口径与员工表「拟合」列一致（fitRatio），强弱档按我司全员总量排前 / 后 1/3。
 */
export function mySeatStats(
  rows: { position: string; stats: Partial<Stats> }[],
  posMap: Record<string, PositionDef>,
): Record<string, MySeatStat> {
  const tiers = strengthTiers(rows.map((r) => workTotalOf(r.stats)));
  const out: Record<string, MySeatStat> = {};
  rows.forEach((r, i) => {
    const g = out[r.position] ?? (out[r.position] = { seats: 0, ok: 0, rate: null, known: 0, high: 0, mid: 0, low: 0 });
    g.seats++;
    const pos = posMap[r.position];
    if (pos && isQualifiedFit(fitRatio(r.stats, pos))) g.ok++;
    const t = tiers[i];
    if (t) { g.known++; g[t]++; }
  });
  for (const g of Object.values(out)) g.rate = g.seats ? g.ok / g.seats : null;
  return out;
}
