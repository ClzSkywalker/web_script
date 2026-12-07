// 公司数据获取/岗位定义/编制目标/每日快照（自旧 employees.js 抽出，行为逐行等价；I/O 但视图无关）
import { API } from '../core/api';
import { DB, getSetting } from '../core/db';
import { defineCache } from '../core/cache';
import { CACHE_POLICIES } from '../core/cachePolicies';
import { CONFIG } from '../core/config';
import { Registry, normalizePositions, mergePositions } from './company/registry';
import { resolveStaffing } from './allocation';
import { todayKey } from '../utils/date';
import type { CompanyData, PosBundle, RawEmployee, StaffingInfo } from './types';
import { logger } from '../core/log';

const log = logger('employees');

/** 1 次 v1 请求拉 profile+employees+detailed+news；v1 profile 缺容量时补 v2 /company/profile */
export async function fetchCompanyData(): Promise<CompanyData> {
  const j = await API.company('profile,employees,detailed,news');
  const profile = j.company || {};
  const detailed = j.company_detailed || {};
  const employees = normalizeEmployees(j.company_employees);
  let typeId = Number(profile.company_type) || 0;

  // 容量（employees.hired/capacity）：v1 profile 部分版本不返回 —— 用 v2 补齐
  if (!profile.employees?.capacity) {
    try {
      log.info('v1 profile 缺 employees.capacity，改用 v2 /company/profile 补齐');
      const p2 = await API.v2('/company/profile');
      const pr = p2?.profile || p2 || {};
      if (pr.employees) profile.employees = pr.employees;
      if (!typeId && pr.type != null) typeId = Number(pr.type?.id ?? pr.type) || 0;
    } catch (e) {
      log.warn('v2 profile 获取失败（容量将显示为 ?）：', (e as Error).message);
    }
  }
  if (!typeId && detailed.company_type) typeId = Number(detailed.company_type);

  return {
    profile,
    detailed,
    employees,
    news: j.news || {},
    typeId,
    fetchedAt: Date.now(),
  };
}

/**
 * 我司的公司 id：v1 company 资料里可能是 id / ID / company_id（不同版本字段名不同），三个都认；都没有 → null。
 * 「我司不进自己的基准」（需求 §13.3）靠它；读不到时 excludeId 为空，我司会混进基准队列。
 */
export function companyIdOf(profile: Record<string, unknown> | null | undefined): number | null {
  if (!profile) return null;
  for (const k of ['id', 'ID', 'company_id']) {
    const n = Number(profile[k]);
    if (Number.isInteger(n) && n > 0) return n;
  }
  return null;
}

export function normalizeEmployees(raw: unknown): RawEmployee[] {
  if (!raw) return [];
  // v1 对象形态（id 在外层 key）为主；数组形态要求元素自带 id/player_id。
  // 过滤 id 无效的行（NaN 会污染下游：Xan 对 /user/NaN/ 发请求、IDB put 报错）
  const rows = Array.isArray(raw)
    ? (raw as Record<string, unknown>[]).map((e) => ({ ...e, id: Number(e.id ?? e.player_id) }))
    : Object.entries(raw as Record<string, Record<string, unknown>>).map(([id, e]) => ({ ...e, id: Number(id) }));
  return rows.filter((e) => Number.isFinite(e.id));
}

/** 岗位定义：DB 缓存 24h → torn/companies（40 类全量，1 次请求）→ 与适配器合并 */
export async function getPositionsData(typeId: number, force = false): Promise<PosBundle | null> {
  const adapter = Registry.get(typeId);
  let apiMap: Record<string, ReturnType<typeof normalizePositions>[string]> | null = null;

  const cached = await DB.get<{ type_id: number; ts: number; positions: Record<string, never> }>('positions_cache', Number(typeId));
  if (!force && cached && Date.now() - cached.ts < CONFIG.TTL_POSITIONS_MS && Object.keys(cached.positions).length) {
    apiMap = cached.positions;
  } else {
    try {
      const j = await API.torn('companies');
      const t = j?.companies?.[String(typeId)] ?? j?.companies?.[typeId];
      apiMap = normalizePositions(t?.positions);
      await DB.put('positions_cache', { type_id: Number(typeId), ts: Date.now(), positions: apiMap });
    } catch (e) {
      log.warn('岗位定义拉取失败，使用兜底表', e);
      if (cached) apiMap = cached.positions;
    }
  }
  if (!apiMap && !adapter) return null;

  const map = mergePositions(adapter, apiMap || {});
  return { map, adapter };
}

/** 编制目标：DB 自定义（staffing.<typeId>.<capacity>）→ 适配器容量档预设（需求 §2.4） */
export async function loadStaffing(pos: PosBundle | null, capacity: number | null): Promise<StaffingInfo | null> {
  const adapter = pos?.adapter;
  if (!adapter) return null;
  const key = `staffing.${adapter.typeId}.${capacity ?? 'x'}`;
  const custom = await getSetting<Record<string, number>>(key, null);
  return { ...resolveStaffing(adapter, custom, capacity), key };
}

/**
 * snapshots 表的一行：每个 Torn 日一条（键 = Torn 日，UTC 00:00 切）。
 * employees / ts = 该日最后一次加载（= 下次跨天前能拿到的最新状态，对比卡当作「跨天前」）；
 * settled = 当天跨天后首次加载的冻结快照（对比卡当作「跨天后」）。
 */
export interface SnapshotRecord {
  date: string;
  ts: number;
  profile: Record<string, any>;
  detailed: Record<string, any>;
  employees: RawEmployee[];
  settled: { ts: number; employees: RawEmployee[] };
}

/**
 * 快照行合并（纯函数，Node 可测）：每次加载都刷新「最后一次」，但 settled 只在当天第一次出现时写入。
 * 旧行没有 settled 时以旧行自身为准 —— 它比这次加载更早、更贴近日界，升级当天的「跨天后」不会错记成升级之后的状态。
 */
export function mergeSnapshotRow(
  prev: Partial<SnapshotRecord> | null | undefined,
  next: Omit<SnapshotRecord, 'settled'>,
): SnapshotRecord {
  return {
    ...next,
    settled: prev?.settled ?? { ts: prev?.ts ?? next.ts, employees: prev?.employees ?? next.employees },
  };
}

/** 每日快照（供跨天前后对比）：按 Torn 日（UTC 00:00 切）的数据抓取时刻归属，而不是落盘时刻 */
export async function saveSnapshot(data: CompanyData): Promise<void> {
  try {
    // 页面常驻时 24h 内存缓存可能跨过一次日界：按落盘时刻归属会把跨天前的旧数据记到新 Torn 日名下，
    // 对比效果就要晚一天才出现。抓取时刻才是这份数据真实所属的 Torn 日。
    const at = Number(data.fetchedAt) || Date.now();
    const date = todayKey(new Date(at));
    const prev = await DB.get<Partial<SnapshotRecord>>('snapshots', date);
    await DB.put('snapshots', mergeSnapshotRow(prev, {
      date, ts: at, profile: data.profile, detailed: data.detailed, employees: data.employees,
    }));
  } catch (e) { log.warn('快照保存失败', e); }
}

/** 页面内 24h 缓存（不跨会话持久化，保持既有行为；强刷走 force） */
const companyCache = defineCache<CompanyData>('employees:companyData', CACHE_POLICIES['employees:companyData']);

export async function cachedCompanyData(force: boolean): Promise<CompanyData> {
  return (await companyCache.getOrLoad(undefined, fetchCompanyData, { force })).value;
}
