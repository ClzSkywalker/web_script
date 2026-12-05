// 应用层用例：同行岗位基准（需求 §12）—— 跨域编排的唯一位置
// 依赖方向：app → industry 域 / employees 域（两个域互不 import）；本文件把「行业名录 + 逐公司岗位构成」
// 取好，交给 employees 域的纯函数算共识编制，再返回给员工页渲染。
//
// 预算（§12.4）：1 家公司 = 1 次请求，默认固定 Top 10；单公司样本缓存 7 天，重采样只补过期项。
// 合规：所有请求走 lib/industry/api.ts → core/api.ts（1000ms 串行 + 60 次/分自压），不新增域名。

import {
  fetchCompanySeats, industryTypes, isStaffFresh, loadCompanies, loadIndustryCatalog, loadStaff, saveStaff,
} from '../industry';
import type { CompanyStaff } from '../industry';
import { CONFIG } from '../core/config';
import { getSetting, setSetting } from '../core/db';
import {
  Registry, adapterPositionNames, aggregateStaff, benchConfidence, buildTargets, countZeroIncome, genericAdapter,
  countUnfilled, qualifiedPool, resolveCohortScope, resolveStaffing, selectCohort, starPoolCounts,
  type BenchConfidence, type BenchSample, type BenchStat, type CohortCandidate, type CohortScope, type StarPool,
} from '../employees';

export interface StaffingSurvey {
  typeId: number;
  capacity: number;
  /** 队列口径（§13.3）：星级 / 是否放宽到相邻 1 星 / 该口径的合格池 */
  scope: CohortScope;
  /** 本地名录按星级的合格池家数（0 请求；星级档按钮用） */
  stars: StarPool[];
  /** 同容量但周收入为 0 的公司数（空壳，已排除） */
  zeroIncome: number;
  /** 同容量但未满编的公司数（看不到完整编制，已排除） */
  unfilled: number;
  /** 合格池：当前口径下的家数（同容量 + 满编 + 正收入 + 星级条件，不含我司） */
  pool: number;
  /** 同容量公司总数（仅作规模参照） */
  cohortSize: number;
  /** 实际采到的样本（可能 < 10：中断/失败） */
  sample: BenchSample[];
  stats: BenchStat[];
  /** 共识编制（Σ = capacity） */
  targets: Record<string, number>;
  confidence: BenchConfidence;
  /** 样本里最新的抓取时间（ms） */
  asOf: number;
  /** 拉取失败被跳过的家数 */
  failed: number;
  /** 行业名录尚未同步（需要先去行业分析同步本行业） */
  needSync: boolean;
}

const EMPTY_SCOPE = (excludeId: number | null = null): CohortScope =>
  ({ rating: null, widen: 0, excludeId, widened: false, sameStar: 0, pool: 0 });

const EMPTY_SURVEY = (typeId: number, capacity: number, scope: CohortScope = EMPTY_SCOPE()): StaffingSurvey => ({
  typeId,
  capacity,
  scope,
  stars: [],
  cohortSize: 0,
  zeroIncome: 0,
  unfilled: 0,
  pool: 0,
  sample: [],
  stats: [],
  targets: {},
  confidence: { level: 'low', label: '低', reason: '样本 0 家' },
  asOf: 0,
  failed: 0,
  needSync: false,
});

const positiveId = (v: unknown): number | null => {
  const n = Number(v);
  return Number.isInteger(n) && n > 0 ? n : null;
};

/**
 * 重拉的名单沿用旧样本里同一个人的属性总量（属性跟人走；7 天内仍新鲜的才留）。
 * 岗位构成调研与排班调研共用同一行缓存：没有这一步，前者重拉会把后者花 ≈95 次请求取到的总量抹掉。
 */
const keepSeats = (fresh: CompanyStaff, old: CompanyStaff | undefined, now = Date.now()): CompanyStaff => {
  if (!old?.seats?.length) return fresh;
  const byId = new Map(old.seats.map((s) => [s.id, s]));
  return {
    ...fresh,
    seats: (fresh.seats ?? []).map((s) => {
      const o = byId.get(s.id);
      return o && o.total != null && now - o.at < CONFIG.TTL_STAFF_MS ? { ...s, total: o.total, at: o.at } : s;
    }),
  };
};

/**
 * 注册 catalog 的通用适配器（幂等）：手写适配器（矿业）优先，其余 39 类由 catalog 生成。
 * 这是「换行业后员工页还能用编制/重排」的前提（需求 §12.9）。
 */
export async function ensureGenericAdapters(): Promise<number> {
  const cat = await loadIndustryCatalog();
  if (!cat) return 0;
  let added = 0;
  for (const t of industryTypes()) {
    if (Registry.has(t.id)) continue;
    Registry.register(genericAdapter(t));
    added++;
  }
  return added;
}

/**
 * 调研同行：同行业 + 同容量（+ 星级口径）的周收入 Top N → 逐家拉岗位构成 → 逐岗中位 → 共识编制。
 * 失败/中断不抛：已采样本照常出结果（页面显示 `样本 n/10`），未采到的部分由调用方标注。
 * 星级（§13.3）：`rating` 给了就只看同星，同星池不足 5 家自动放宽到相邻 1 星；`excludeId` = 我司，不进自己的基准。
 */
export async function surveyStaffing(input: {
  typeId: number;
  capacity: number;
  sampleSize?: number;
  force?: boolean;
  /** 星级档；null / 省略 = 不限星级（§12.3 原口径） */
  rating?: number | null;
  /** 排除的公司 id（我司） */
  excludeId?: number | null;
  /** 只用 7 天内的缓存样本，不发请求（进页时先出一份「上次的基准」） */
  cacheOnly?: boolean;
  signal?: AbortSignal;
  onProgress?: (p: { done: number; total: number }) => void;
}): Promise<StaffingSurvey> {
  const typeId = Number(input.typeId) || 0;
  const capacity = Math.max(0, Math.floor(Number(input.capacity) || 0));
  const excludeId = positiveId(input.excludeId);
  if (!typeId || !capacity) return EMPTY_SURVEY(typeId, capacity, EMPTY_SCOPE(excludeId));

  await ensureGenericAdapters();
  const list = await loadCompanies(typeId);
  const scope = resolveCohortScope(list, capacity, { rating: input.rating ?? null, excludeId });
  const out = EMPTY_SURVEY(typeId, capacity, scope);
  if (!list.length) return { ...out, needSync: true };

  const cohortList: CohortCandidate[] = list;          // IndustryCompany 结构上就是 CohortCandidate
  out.stars = starPoolCounts(cohortList, capacity, excludeId);
  out.cohortSize = cohortList.filter((c) => Number(c.capacity) === capacity).length;
  out.zeroIncome = countZeroIncome(cohortList, capacity);
  out.unfilled = countUnfilled(cohortList, capacity);
  out.pool = scope.pool;                               // 先筛池，再在池内取 Top N（当前星级口径）
  const cohort = selectCohort(cohortList, capacity, input.sampleSize, scope);
  if (!cohort.length) return out;

  const cached = await loadStaff(typeId);
  const cacheByCompany = new Map<number, CompanyStaff>(cached.map((r) => [Number(r.companyId), r]));
  const fresh: CompanyStaff[] = [];
  const samples: BenchSample[] = [];
  let failed = 0;
  let asOf = 0;

  for (let i = 0; i < cohort.length; i++) {
    if (input.signal?.aborted) break;
    const row = cohort[i];
    input.onProgress?.({ done: i, total: cohort.length });
    const hit = cacheByCompany.get(Number(row.id));
    let staff: CompanyStaff | null = null;
    if (!input.force && isStaffFresh(hit)) {
      staff = hit ?? null;
    } else if (input.cacheOnly) {
      continue;                                          // 进页不花请求：没有新鲜缓存就先空着
    } else {
      try {
        staff = keepSeats(await fetchCompanySeats(row.id, { typeId, capacity }), hit);   // 同一端点；重拉名单不丢已取到的属性总量
        fresh.push(staff);
      } catch {
        failed++;
        staff = isStaffFresh(hit) ? hit ?? null : null;   // 失败回退旧样本（仍新鲜时）
      }
    }
    if (!staff) continue;
    asOf = Math.max(asOf, Number(staff.ts) || 0);
    samples.push({ ...row, hired: staff.hired, positions: staff.positions });
  }
  input.onProgress?.({ done: cohort.length, total: cohort.length });
  if (fresh.length) await saveStaff(fresh);

  out.sample = samples;
  out.failed = failed;
  out.asOf = asOf;
  if (!samples.length) return out;

  const names = adapterPositionNames(Registry.get(typeId));
  out.stats = aggregateStaff(samples, names);
  out.targets = buildTargets(out.stats, capacity);
  out.confidence = benchConfidence(out.stats);
  return out;
}
/**
 * 星级档（0 请求，§13.3）：某容量档按星级的合格池家数 + 给定星级的口径。
 * 界面在花请求之前先让人看清每一档的池子（全部来自本地名录）。
 */
export async function benchStarPools(
  typeId: number,
  capacity: number,
  opts: { rating?: number | null; excludeId?: number | null } = {},
): Promise<{ stars: StarPool[]; scope: CohortScope } | null> {
  const t = Number(typeId) || 0;
  const cap = Math.max(0, Math.floor(Number(capacity) || 0));
  if (!t || !cap) return null;
  const list = await loadCompanies(t);
  if (!list.length) return null;
  const excludeId = positiveId(opts.excludeId);
  return {
    stars: starPoolCounts(list, cap, excludeId),
    scope: resolveCohortScope(list, cap, { rating: opts.rating ?? null, excludeId }),
  };
}


// ── 行业详情 · 容量档选择（需求 §12.10） ──
// 行业页没有「我司容量」这一个隐式档：一个行业的容量阶梯 5–7 档，看哪一档是用户的选择。
// 这些计数全部由本地名录算出（0 请求），让用户先看清每一档的合格池再决定花不花那 ≈10 次请求。

export interface BenchCapacityOption {
  capacity: number;
  /** 名录里同容量的公司数 */
  total: number;
  /** 合格池：同容量 + 满编 + 正收入（与 surveyStaffing 的不限星级口径同款） */
  pool: number;
  unfilled: number;
  zeroIncome: number;
  /** 我司所在的档（仅本公司行业有值） */
  mine: boolean;
}

/** 容量档选项：阶梯 ∪ 名录里实际出现的档，升序 */
export function benchCapacityOptionsOf(input: {
  companies: CohortCandidate[];
  ladder: number[];
  myCapacity: number | null;
  /** 排除的公司 id（我司不进自己的基准） */
  excludeId?: number | null;
}): BenchCapacityOption[] {
  const present = input.companies.map((c) => Number(c.capacity) || 0).filter((v) => v > 0);
  const caps = [...new Set([...input.ladder, ...present])].filter((v) => Number.isFinite(v) && v > 0).sort((a, b) => a - b);
  const excludeId = positiveId(input.excludeId);
  return caps.map((capacity) => ({
    capacity,
    total: input.companies.filter((c) => Number(c.capacity) === capacity).length,
    pool: qualifiedPool(input.companies, capacity, { excludeId }).length,
    unfilled: countUnfilled(input.companies, capacity),
    zeroIncome: countZeroIncome(input.companies, capacity),
    mine: input.myCapacity != null && input.myCapacity === capacity,
  }));
}

/** 默认档：我司档（有合格样本时）→ 池最大 → 同容量家数最多 → 最小档 */
export function pickBenchCapacity(options: BenchCapacityOption[]): number {
  if (!options.length) return 0;
  const mine = options.find((o) => o.mine && o.pool > 0);
  if (mine) return mine.capacity;
  return [...options].sort((a, b) => (b.pool - a.pool) || (b.total - a.total) || (a.capacity - b.capacity))[0].capacity;
}

/** 我司某容量档的编制目标（纯本地：DB 自定义 → 容量档预设；0 请求）——行业页的「我司 / Δ」列用它 */
export async function myStaffingTargets(typeId: number, capacity: number): Promise<Record<string, number> | null> {
  const adapter = Registry.get(typeId);
  if (!adapter || !capacity) return null;
  const custom = await getSetting<Record<string, number>>(`staffing.${adapter.typeId}.${capacity}`, null);
  return resolveStaffing(adapter, custom, capacity).targets;
}

/** 把共识编制写入我司该容量档（键与员工页同构：staffing.<typeId>.<容量档>；只写本机） */
export async function applyStaffingTargets(typeId: number, capacity: number, targets: Record<string, number>): Promise<boolean> {
  const sum = Object.values(targets).reduce((s, v) => s + (Number(v) || 0), 0);
  if (!typeId || !capacity || !Object.keys(targets).length || sum > capacity) return false;
  await setSetting(`staffing.${typeId}.${capacity}`, targets);
  return true;
}
