// 应用层用例：公司详情（需求 docs/公司详情/需求文档.md）—— 跨域编排的唯一位置
// 依赖方向：app → industry 域（档案 / 名单 / WS / 名录） + employees 域（编制 / 强弱档纯函数）。
// 合规：只读官方 v2 端点，全部走 lib/core/api.ts 同一闸门；单次硬上限 40；他司员工只落本机不进备份。
// 缓存：档案 6h（cache 表），名单 + WS 复用 industry_company_staff 7 天（与排班调研互通）。

import { ApiError } from '../core/api';
import { CACHE_POLICIES } from '../core/cachePolicies';
import { defineCache, type CacheHit } from '../core/cache';
import { CONFIG } from '../core/config';
import { logger } from '../core/log';
import {
  findIndustryCompany, isStaffFresh, loadCompanies, loadPrevCompanies, loadStaff, saveStaff,
  fetchCompanyProfile, fetchCompanySeats, fetchWorkStats,
} from '../industry';
import type { CompanyProfileDetail, CompanyStaff, IndustryCompany, StaffSeat, StatTriple } from '../industry';
import { strengthTiers, SEATING_STRENGTH_CUT } from '../employees';
import { myStaffingTargets } from './staffing';

const log = logger('company-detail');

/** 单次硬上限（需求 §6.1；含重试余量，触顶即停） */
export const COMPANY_DETAIL_MAX_REQUESTS = 40;
/** 连续这么多次取不到 WS 就停：多半是接口对他人不开放 / key 权限不足（与排班调研同口径） */
const MAX_CONSECUTIVE_FAILS = 5;

const profileCache = defineCache<CompanyProfileDetail>('company-detail', CACHE_POLICIES['company-detail']);

export interface DetailStaffRow {
  id: number;
  name: string;
  position: string;
  total: number | null;
  rank: number | null;
  days: number | null;
  /** Unix 秒（官方 last_action.timestamp）；相对时间由视图现算 */
  last: number | null;
  state: string | null;
  stateDesc: string | null;
  stats: StatTriple | null;
  eff: number | null;
  neg: Record<string, number>;
  wage: number | null;
  value: number | null;
  /** 司内强弱档（复用排班调研 strengthTiers，前 / 后 ⌈n/3⌉） */
  tier: 'high' | 'mid' | 'low' | null;
}

export interface DetailAggregate {
  n: number;
  sum: number;
  median: number | null;
  mean: number | null;
  /** 司内前 ⌈n/3⌉ 的下限；与排班调研「强的人」同口径 */
  threshold: number | null;
  strong: number;
  inactive: number;
  newHires: number;
}

export interface DetailDiffRow {
  name: string;
  other: number;
  target: number;
  /** Δ = 我司目标 − 他司人数：与基准卡 diffTargets 同公式（目标−现值），正=绿 / 负=黄 */
  delta: number;
  note: string;
}

export interface RankInfo {
  rank: number | null;
  total: number | null;
  pct: number | null;
  /** 较上一轮名录快照的周收入变化（0 请求） */
  incomeDelta: number | null;
}

export interface CompanyDetailResult {
  companyId: number;
  typeId: number;
  profile: CompanyProfileDetail | null;
  local: IndustryCompany | null;
  staff: CompanyStaff | null;
  rows: DetailStaffRow[];
  agg: DetailAggregate;
  rank: RankInfo;
  isMine: boolean;
  /** 我司行业类型 id（0 = 本机无法判定；此时不显示「与我司编制差异」） */
  myTypeId: number;
  /** 是否同行业：只有同 typeId 才给编制差异（需求 §4.3.2） */
  sameType: boolean;
  /** 档案是否新鲜（false = 过期或未取到；页面出黄条，不自动刷） */
  profileFresh: boolean;
  staffFresh: boolean;
  needSync: boolean;
  requests: number;
  targets: Record<string, number> | null;
  consensus: { targets: Record<string, number>; confidence: string; asOf: number } | null;
  error: string | null;
}

export interface CompanyDetailDeps {
  fetchProfile: (id: number) => Promise<CompanyProfileDetail>;
  fetchSeats: (id: number, input: { typeId: number; capacity: number }) => Promise<CompanyStaff>;
  fetchStats: (id: number) => Promise<{ total: number | null; rank: number | null }>;
  findLocal: (id: number) => Promise<IndustryCompany | null>;
  companies: (typeId: number) => Promise<IndustryCompany[]>;
  prevCompanies: (typeId: number) => Promise<IndustryCompany[]>;
  staffCache: (typeId: number) => Promise<CompanyStaff[]>;
  save: (rows: CompanyStaff[]) => Promise<void>;
  targets: (typeId: number, capacity: number) => Promise<Record<string, number> | null>;
  consensus: (typeId: number, capacity: number) => Promise<{ targets: Record<string, number>; confidence: string; asOf: number } | null>;
}

const REAL_DEPS: CompanyDetailDeps = {
  fetchProfile: fetchCompanyProfile,
  fetchSeats: fetchCompanySeats,
  fetchStats: fetchWorkStats,
  findLocal: findIndustryCompany,
  companies: loadCompanies,
  prevCompanies: loadPrevCompanies,
  staffCache: loadStaff,
  save: saveStaff,
  targets: myStaffingTargets,
  consensus: async (typeId, capacity) => {
    // 复用岗位分布基准的缓存结果：纯本地 0 请求；没有调研过就不显示这一行
    const { surveyStaffing } = await import('./staffing');
    const survey = await surveyStaffing({ typeId, capacity, cacheOnly: true }).catch(() => null);
    if (!survey?.sample.length || !Object.keys(survey.targets).length) return null;
    return { targets: survey.targets, confidence: survey.confidence.label, asOf: survey.asOf };
  },
};

// 0 / null 都算「没数据」（需求 §3.5 未确认项的最保守口径）：不进分母、按未采处理
const seatFresh = (seat: StaffSeat, now = Date.now()): boolean =>
  seat.total != null && seat.total > 0 && Number.isFinite(seat.total) && now - Number(seat.at ?? 0) < CONFIG.TTL_STAFF_MS;

const isFatal = (e: unknown): boolean =>
  e instanceof ApiError && (e.kind === 'NO_ACCESS' || e.kind === 'BAD_KEY' || e.kind === 'NO_KEY' || e.kind === 'RATE');

const emptyAgg = (): DetailAggregate => ({ n: 0, sum: 0, median: null, mean: null, threshold: null, strong: 0, inactive: 0, newHires: 0 });

/** 下中位数（与排班调研 lowerMedian 同口径：偶数取偏低者；0 / null 不进分母） */
export function lowerMedian(xs: number[]): number | null {
  if (!xs.length) return null;
  const s = [...xs].sort((a, b) => a - b);
  return s[Math.floor((s.length - 1) / 2)];
}

/** 名单 → 视图行 + 聚合：强弱档直接复用排班调研纯函数，保证「这里算出来的强人」与那边一致 */
export function buildDetailRows(seats: StaffSeat[], isMine: boolean): { rows: DetailStaffRow[]; agg: DetailAggregate } {
  const totals = seats.map((s) => (s.total != null && s.total > 0 && Number.isFinite(s.total) ? s.total : null));
  const tiers = strengthTiers(totals);
  const now = Date.now() / 1000;
  const rows: DetailStaffRow[] = seats.map((s, i) => ({
    id: s.id,
    name: s.name ?? `#${s.id}`,
    position: s.position,
    total: totals[i],
    rank: s.rank ?? null,
    days: s.days ?? null,
    last: s.last ?? null,
    state: s.state ?? null,
    stateDesc: s.stateDesc ?? null,
    stats: isMine ? (s.stats ?? null) : null,   // 三项分项他司不可得（需求 §0.1），与 eff/neg/wage/value 同一门控
    eff: isMine ? (s.eff ?? null) : null,
    neg: isMine ? (s.neg ?? {}) : {},
    wage: isMine ? (s.wage ?? null) : null,
    value: isMine ? (s.value ?? null) : null,
    tier: tiers[i],
  }));
  const known = totals.filter((v): v is number => v != null);
  const k = Math.ceil(known.length / SEATING_STRENGTH_CUT);
  const threshold = known.length ? [...known].sort((a, b) => b - a)[k - 1] : null;
  return {
    rows,
    agg: {
      n: known.length,
      sum: known.reduce((a, b) => a + b, 0),
      median: lowerMedian(known),
      mean: known.length ? Math.round(known.reduce((a, b) => a + b, 0) / known.length) : null,
      threshold,
      strong: rows.filter((r) => r.tier === 'high').length,
      inactive: rows.filter((r) => r.last != null && now - r.last > 86400).length,
      newHires: rows.filter((r) => r.days != null && r.days < 30).length,
    },
  };
}

/** 与我司编制差异：Δ = 目标 − 现值，配色与基准卡一致（正绿 / 负黄） */
export function detailDiff(counts: Record<string, number>, targets: Record<string, number> | null, names: string[], notes: Record<string, string> = {}): DetailDiffRow[] {
  return names.map((name) => {
    const other = Number(counts[name]) || 0;
    const target = Number(targets?.[name]) || 0;
    return { name, other, target, delta: target - other, note: notes[name] ?? '' };
  });
}

/** 行业排名 / 分位 / 周收入环比：全部从本地名录算，0 请求 */
export function detailRank(
  companyId: number,
  companies: IndustryCompany[],
  prev: IndustryCompany[],
  incomeWeekly: number | null,
): RankInfo {
  const ranked = [...companies].sort((a, b) => (b.incomeWeekly - a.incomeWeekly) || (a.id - b.id));
  const i = ranked.findIndex((c) => c.id === companyId);
  const cur = i >= 0 ? ranked[i] : null;
  const before = prev.find((c) => c.id === companyId);
  return {
    rank: cur ? i + 1 : null,
    total: ranked.length || null,
    pct: cur && ranked.length ? Math.ceil((1 - (i + 1) / ranked.length) * 100) : null,
    incomeDelta: cur && before ? (incomeWeekly ?? cur.incomeWeekly) - before.incomeWeekly : null,
  };
}

export interface LoadCompanyDetailInput {
  companyId: number;
  myCompanyId?: number | null;
  /** 我司行业类型 id：同行业才显示「与我司编制差异」；省不掉就留空，按不可比处理 */
  myTypeId?: number | null;
  /** 手动刷新：档案 + 名单各 1 次（不含 WS） */
  force?: boolean;
  /** 只用缓存，不发任何请求（入口首屏的兜底路径） */
  cacheOnly?: boolean;
  signal?: AbortSignal;
}

/**
 * 进页编排：缓存优先 → 必要时补档案 / 名单 → 本地算排名与聚合。
 * 规则（§6.3）：命中新鲜缓存 0 请求；已有但过期只出黄条不自动刷；完全没缓存才取一次。
 */
export async function loadCompanyDetail(input: LoadCompanyDetailInput, deps: CompanyDetailDeps = REAL_DEPS): Promise<CompanyDetailResult> {
  const companyId = Number(input.companyId);
  const out: CompanyDetailResult = {
    companyId, typeId: 0, profile: null, local: null, staff: null, rows: [], agg: emptyAgg(),
    rank: { rank: null, total: null, pct: null, incomeDelta: null }, isMine: false,
    myTypeId: Number(input.myTypeId) || 0, sameType: false,
    profileFresh: false, staffFresh: false, needSync: false, requests: 0,
    targets: null, consensus: null, error: null,
  };
  if (!Number.isInteger(companyId) || companyId <= 0) { out.error = '公司 id 无效'; return out; }

  const local = await deps.findLocal(companyId).catch(() => null);
  out.local = local;
  const cacheHit: CacheHit<CompanyProfileDetail> | null = await profileCache.get(String(companyId)).catch(() => null);
  let profile = cacheHit?.value ?? null;
  out.profileFresh = !!cacheHit?.fresh;
  const shouldFetchProfile = !!input.force || (!cacheHit && !input.cacheOnly);
  if (shouldFetchProfile && !input.signal?.aborted) {
    try {
      profile = await deps.fetchProfile(companyId);
      await profileCache.set(String(companyId), profile);
      out.requests++;
      out.profileFresh = true;
    } catch (e) {
      out.error = `公司资料读取失败：${e instanceof Error ? e.message : String(e)}`;
      log.warn('公司资料读取失败', e);
    }
  }
  out.profile = profile;
  out.isMine = (input.myCompanyId != null && input.myCompanyId === companyId) || profile?.extended != null;
  const typeId = Number(local?.typeId || profile?.typeId || 0);
  out.typeId = typeId;
  out.sameType = out.isMine || (!!typeId && !!out.myTypeId && typeId === out.myTypeId);

  // 名单：7 天缓存优先（与岗位构成 / 排班调研共用）；过期只提示，不自动刷
  const cachedStaff = typeId ? await deps.staffCache(typeId).catch(() => []) : [];
  let staff = cachedStaff.find((r) => Number(r.companyId) === companyId) ?? null;
  out.staffFresh = isStaffFresh(staff);
  const capacity = Math.max(0, Number(profile?.capacity || local?.capacity || staff?.capacity || 0));
  const shouldFetchStaff = !!input.force || (!out.staffFresh && !staff && !input.cacheOnly && typeId > 0);
  if (shouldFetchStaff && !input.signal?.aborted && typeId > 0) {
    try {
      staff = await deps.fetchSeats(companyId, { typeId, capacity });
      staff.ts = staff.ts || Date.now();
      await deps.save([staff]).catch(() => undefined);
      out.requests++;
      out.staffFresh = true;
    } catch (e) {
      out.error ||= `员工名单读取失败：${e instanceof Error ? e.message : String(e)}`;
      log.warn('员工名单读取失败', e);
    }
  }
  out.staff = staff;

  const built = buildDetailRows(staff?.seats ?? [], out.isMine);
  out.rows = built.rows;
  out.agg = built.agg;

  // 本地名录：排名 / 环比 / 编制目标 / 头部共识，全部 0 请求
  if (typeId > 0) {
    const [companies, prev] = await Promise.all([
      deps.companies(typeId).catch(() => []),
      deps.prevCompanies(typeId).catch(() => []),
    ]);
    out.needSync = !companies.length;
    out.rank = detailRank(companyId, companies, prev, profile?.incomeWeekly ?? local?.incomeWeekly ?? null);
    // 编制目标只对「我司行业」有意义：非同行业不给差异表，避免拿别行业的预设冒充对比（§4.3.2）
    if (out.sameType) out.targets = await deps.targets(typeId, capacity).catch(() => null);
    // 头部共识按本行业 + 容量档算，异业照样可读，0 请求
    out.consensus = await deps.consensus(typeId, capacity).catch(() => null);
  } else {
    out.needSync = true;
  }
  return out;
}

export interface FillWorkStatsInput {
  /** 要更新的名单行（就地写入 total / at / rank，逐段落盘） */
  staff: CompanyStaff;
  typeId: number;
  signal: AbortSignal;
  maxRequests?: number;
  onProgress?: (p: { done: number; total: number }) => void;
}

export interface FillWorkStatsResult {
  requests: number;
  failed: number;
  truncated: boolean;
  stopReason: string | null;
}

/**
 * 他司逐人补 WS（按钮触发、可中断）：每人 1 次 /user/{id}/hof，连续 5 次取不到 / 致命错误即停。
 * 已采结果逐段落盘，中断不删半截数据；我司分支永不调用（Full 自带 stats）。
 */
export async function fillCompanyWorkStats(input: FillWorkStatsInput, deps: CompanyDetailDeps = REAL_DEPS): Promise<FillWorkStatsResult> {
  const seats = input.staff.seats ?? [];
  const now = Date.now();
  const pending = seats.filter((s) => !seatFresh(s, now));
  const maxRequests = Math.max(0, Math.min(COMPANY_DETAIL_MAX_REQUESTS, Math.floor(input.maxRequests ?? COMPANY_DETAIL_MAX_REQUESTS)));
  const out: FillWorkStatsResult = { requests: 0, failed: 0, truncated: false, stopReason: null };
  const stop = (reason: string): void => { out.truncated = true; out.stopReason = reason; };
  const total = Math.min(maxRequests, pending.length);
  let done = 0;
  let consecutive = 0;
  try {
    for (const seat of seats) {
      if (seatFresh(seat)) continue;
      if (input.signal.aborted) { stop('已中断'); break; }
      if (out.requests >= maxRequests) { stop(`已到单次上限 ${maxRequests} 次请求`); break; }
      try {
        const stat = await deps.fetchStats(seat.id);
        out.requests++;
        if (stat.total != null && stat.total > 0) {
          seat.total = stat.total;
          seat.rank = stat.rank;
          seat.at = Date.now();
          consecutive = 0;
        } else {
          out.failed++;
          consecutive++;
        }
      } catch (e) {
        out.requests++;
        out.failed++;
        consecutive++;
        if (isFatal(e)) {
          stop(`读取他司员工属性被拒（${e instanceof Error ? e.message : String(e)}）：已停止，不再发请求`);
          break;
        }
        log.debug(`员工 ${seat.id} 属性总量读取失败`, e);
      }
      done++;
      input.onProgress?.({ done, total });
      // 每 5 人落一次盘：中途关闭页面也留住已采数据
      if (done % 5 === 0) await deps.save([input.staff]).catch((e) => log.warn('WS 中间落盘失败', e));
      if (consecutive >= MAX_CONSECUTIVE_FAILS) { stop(`连续 ${MAX_CONSECUTIVE_FAILS} 次取不到属性总量：已停止`); break; }
    }
  } finally {
    await deps.save([input.staff]).catch((e) => log.warn('WS 落盘失败', e));
  }
  return out;
}
