// 应用层用例：同行排班调研（需求 §13.4–§13.6）—— 跨域编排的唯一位置
// 依赖方向：app → industry 域 / employees 域（两个域互不 import）。名录与逐人名单、属性总量走 industry，
// 强弱档 / 强人率 / 优先岗走 employees 的纯函数，本文件只负责排队、预算、缓存与落盘。
//
// 口径（2026-12-05 用户裁定：先做轻量版 5 家）：
//   队列 = 与岗位分布基准同一个口径（同行业 + 同容量 + 星级条件，不含我司），取周收入 Top 5
//   取数 = 每家名单 1 次 + 每名员工属性总量 1 次（/user/{id}/hof，public）≈ 95 次；单次硬上限 250 次（CONFIG.SEATING_MAX_REQUESTS）
//   缓存 = 名单按公司 7 天（与岗位构成调研共用 industry_company_staff 行）；属性总量按「公司 + 员工」7 天
//   中断 = 可中断，逐公司落盘，中断后已采的保留；权限被拒 / 连续取不到 → 立即停，不空转刷请求
// 合规：只读官方 api.torn.com，全部请求走 lib/core/api.ts 同一限速闸门（60 次/分自压 < 官方 100 次/分）；
//       他司员工属性只存本机（该表不进备份），界面只出聚合表 + 样本公司清单；不自动调岗。
//
// 数据来源依据官方规范快照（docs/torn-openapi.json）：对他人只能读到属性总量（三项之和），读不到三项分项——
//   所以排班只论「强 / 弱」（各公司内部按总量排名），分项够不够某个岗位只有我司自己算（见 employees/peerSeating.ts）。
//   规范与线上不一致时（读不到 working_stats）这里不会空转：连续 5 次取不到就停，并把原因摆到界面上。

import { ApiError } from '../core/api';
import { CONFIG } from '../core/config';
import { logger } from '../core/log';
import { fetchCompanySeats, fetchWorkTotal, isStaffFresh, loadCompanies, loadStaff, saveStaff } from '../industry';
import type { CompanyStaff } from '../industry';
import {
  Registry, adapterPositionNames, aggregateSeating, buildSeats, mergePositions, pooledBaseRate, priorityPositions,
  resolveCohortScope, seatedCompanyCount, selectCohort,
  type CohortScope, type PriorityRow, type SeatStat, type SeatingLevel, type SeatingSample,
} from '../employees';
import { ensureGenericAdapters } from './staffing';

const log = logger('peer-seating');

/** 连续这么多次取不到属性总量就停：多半是接口不对他人开放 / 权限不够，再发只是浪费配额 */
const MAX_CONSECUTIVE_FAILS = 5;

export interface SeatingDeps {
  /** 取一名他司员工的属性总量（1 次请求）；取不到返回 null */
  fetchTotal: (playerId: number) => Promise<number | null>;
}

/** 真实实现：官方 /user/{id}/hof（依据见 lib/industry/api.ts 的 fetchWorkTotal）；单测注入假实现 */
const REAL_DEPS: SeatingDeps = { fetchTotal: fetchWorkTotal };

export interface SeatingSurvey {
  typeId: number;
  capacity: number;
  /** 队列口径（与岗位分布基准同一份） */
  scope: CohortScope;
  /** 实际采到名单的样本公司（每人一个座位的属性总量与强弱档） */
  sample: SeatingSample[];
  /** 逐岗统计：座位数 / 强·中·弱人数 / 强人率 / 必然不足 */
  stats: SeatStat[];
  /** 优先岗：由同行强人率排出（样本 < 3 家时为空） */
  priority: PriorityRow[];
  /** 本次判定优先岗的宽严 */
  level: SeatingLevel;
  /** 全样本的强人基准（随机排班 ≈ 1/3） */
  baseRate: number;
  /** 有排班数据（至少一个有总量的座位）的样本公司数 */
  companies: number;
  /** 本次真实请求数 */
  requests: number;
  /** 取不到属性总量的座位数（不进强弱比率的分母） */
  failed: number;
  /** 名单拉取失败被跳过的公司数 */
  skipped: number;
  /** 没采完：被中断 / 触到单次上限 / 被拒 / 连续取不到 */
  truncated: boolean;
  /** 没采完的原因（truncated 时有值） */
  stopReason: string | null;
  /** 名单里最新的抓取时间（ms） */
  asOf: number;
  /** 行业名录尚未同步 */
  needSync: boolean;
}

const EMPTY_SCOPE: CohortScope = { rating: null, widen: 0, excludeId: null, widened: false, sameStar: 0, pool: 0 };

const emptySurvey = (typeId: number, capacity: number, scope: CohortScope, level: SeatingLevel): SeatingSurvey => ({
  typeId, capacity, scope, sample: [], stats: [], priority: [], level, baseRate: 1 / 3,
  companies: 0, requests: 0, failed: 0, skipped: 0,
  truncated: false, stopReason: null, asOf: 0, needSync: false,
});

/** 属性总量是否仍新鲜（按人 7 天） */
const seatFresh = (seat: { total: number | null; at: number }, now: number): boolean =>
  seat.total != null && now - seat.at < CONFIG.TTL_STAFF_MS;

/** 这个错误是否意味着「再发也是白发」——是就整轮停，不空转刷配额 */
const isFatal = (e: unknown): boolean =>
  e instanceof ApiError && (e.kind === 'NO_ACCESS' || e.kind === 'BAD_KEY' || e.kind === 'NO_KEY' || e.kind === 'RATE');

/**
 * 同行排班调研：逐家取名单 → 逐人取属性总量 → 司内强弱档 → 逐岗强人率 → 优先岗。失败 / 中断不抛，已采的照常出结果。
 * @param input.rating       星级档；null / 省略 = 不限星级（与岗位分布基准同口径）
 * @param input.excludeId    我司 id（不进自己的基准）
 * @param input.level        优先岗判定宽严；省略 = 标准
 */
export async function surveySeating(
  input: {
    typeId: number;
    capacity: number;
    rating?: number | null;
    excludeId?: number | null;
    sampleSize?: number;
    force?: boolean;
    /** 只用 7 天内的缓存，不发请求 */
    cacheOnly?: boolean;
    signal?: AbortSignal;
    level?: SeatingLevel;
    /** 单次请求上限；省略 = CONFIG.SEATING_MAX_REQUESTS */
    maxRequests?: number;
    onProgress?: (p: { done: number; total: number }) => void;
  },
  deps: SeatingDeps = REAL_DEPS,
): Promise<SeatingSurvey> {
  const typeId = Number(input.typeId) || 0;
  const capacity = Math.max(0, Math.floor(Number(input.capacity) || 0));
  const level: SeatingLevel = input.level ?? 'standard';
  if (!typeId || !capacity) return emptySurvey(typeId, capacity, { ...EMPTY_SCOPE }, level);

  await ensureGenericAdapters();
  const list = await loadCompanies(typeId);
  const excludeId = Number(input.excludeId) > 0 ? Number(input.excludeId) : null;
  const scope = resolveCohortScope(list, capacity, { rating: input.rating ?? null, excludeId });
  const out = emptySurvey(typeId, capacity, scope, level);
  if (!list.length) return { ...out, needSync: true };

  const sampleSize = Math.max(1, Math.floor(Number(input.sampleSize) || CONFIG.SEATING_SAMPLE));
  const maxRequests = Math.max(1, Math.floor(Number(input.maxRequests) || CONFIG.SEATING_MAX_REQUESTS));
  const cacheOnly = !!input.cacheOnly;
  const force = !!input.force;
  const cohort = selectCohort(list, capacity, sampleSize, scope);
  const adapter = Registry.get(typeId);
  const posMap = mergePositions(adapter, {});
  const names = adapterPositionNames(adapter);

  const cached = await loadStaff(typeId);
  const cacheByCompany = new Map<number, CompanyStaff>(cached.map((r) => [Number(r.companyId), r]));
  const now = Date.now();

  // 进度条的分母：带名单的缓存能算准，没有的按「1 次名单 + 满编人数」估
  const pendingOf = (hit: CompanyStaff | undefined): number => (hit?.seats?.length ? hit.seats.filter((s) => !seatFresh(s, now)).length : capacity);
  const total = Math.min(maxRequests, cohort.reduce((s, c) => {
    const hit = cacheByCompany.get(Number(c.id));
    return s + (hit?.seats?.length && isStaffFresh(hit) ? pendingOf(hit) : 1 + pendingOf(hit));
  }, 0));
  let requests = 0;
  const report = () => input.onProgress?.({ done: requests, total });

  let failed = 0;
  let skipped = 0;
  let truncated = false;
  let stopReason: string | null = null;
  let asOf = 0;
  const samples: SeatingSample[] = [];
  /** 正在采的公司：逐公司落盘；中途停下时已补到的属性总量也要留住 */
  let current: CompanyStaff | null = null;
  const persist = async (): Promise<void> => {
    if (!current || cacheOnly) return;
    const row = current;
    current = null;
    await saveStaff([row]).catch((e) => log.warn('排班样本落盘失败', e));
  };
  const stop = (reason: string): void => { truncated = true; stopReason = reason; };

  try {
    outer: for (const c of cohort) {
      if (input.signal?.aborted) { stop('已中断'); break; }
      const hit = cacheByCompany.get(Number(c.id));
      let row: CompanyStaff | null = null;
      if (!force && hit?.seats?.length && isStaffFresh(hit)) {
        row = hit;                                                  // 名单仍新鲜：0 请求
      } else if (cacheOnly) {
        continue;                                                   // 进页不花请求：没有带名单的缓存就先空着
      } else {
        if (requests >= maxRequests) { stop(`已到单次上限 ${maxRequests} 次请求`); break; }
        try {
          row = await fetchCompanySeats(c.id, { typeId, capacity });
          requests++;
          // 旧样本里同一个人的属性总量仍新鲜 → 沿用（属性跟人走，换岗不用重拉）
          const old = new Map((hit?.seats ?? []).map((s) => [s.id, s]));
          row.seats = (row.seats ?? []).map((s) => {
            const o = old.get(s.id);
            return !force && o && seatFresh(o, now) ? { ...s, total: o.total, at: o.at } : s;
          });
        } catch (e) {
          skipped++;
          log.warn(`公司 ${c.id} 名单拉取失败，跳过`, e);
          row = hit?.seats?.length && isStaffFresh(hit) ? hit : null;   // 失败回退旧名单（仍新鲜时）
        }
      }
      if (!row?.seats?.length) continue;
      asOf = Math.max(asOf, Number(row.ts) || 0);
      current = row;

      let consecutive = 0;
      for (const seat of row.seats) {
        if (!force && seatFresh(seat, now)) continue;                // 属性总量仍新鲜：0 请求
        if (cacheOnly) continue;
        if (input.signal?.aborted) { stop('已中断'); break outer; }
        if (requests >= maxRequests) { stop(`已到单次上限 ${maxRequests} 次请求`); break outer; }
        try {
          const ws = await deps.fetchTotal(seat.id);
          requests++;
          if (ws != null && Number.isFinite(ws)) {
            seat.total = ws;
            seat.at = Date.now();
            consecutive = 0;
          } else {
            failed++;
            consecutive++;
          }
        } catch (e) {
          requests++;
          failed++;
          consecutive++;
          if (isFatal(e)) {
            stop(`读取他司员工属性被拒（${e instanceof Error ? e.message : String(e)}）：已停止，不再发请求`);
            break outer;
          }
          log.debug(`员工 ${seat.id} 属性总量拉取失败`, e);
        }
        report();
        if (consecutive >= MAX_CONSECUTIVE_FAILS) { stop(`连续 ${MAX_CONSECUTIVE_FAILS} 次取不到属性总量：已停止`); break outer; }
      }

      await persist();
      samples.push({
        id: Number(c.id),
        name: c.name,
        rating: Number(c.rating) || 0,
        incomeWeekly: Number(c.incomeWeekly) || 0,
        customersDaily: Number(c.customersDaily) || 0,
        seats: buildSeats(row.seats, (i) => row.seats?.[i]?.total ?? null),
      });
      report();
    }
  } finally {
    await persist();
  }

  out.sample = samples;
  out.requests = requests;
  out.failed = failed;
  out.skipped = skipped;
  out.truncated = truncated;
  out.stopReason = stopReason;
  out.asOf = asOf;
  if (!samples.length) return out;

  out.companies = seatedCompanyCount(samples);
  out.stats = aggregateSeating(samples, names, posMap);
  out.baseRate = pooledBaseRate(out.stats);
  out.priority = priorityPositions(out.stats, { level, baseRate: out.baseRate, sampleCompanies: out.companies });
  return out;
}
