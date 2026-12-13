// 挖人域 · I/O（技术文档 §4）
// 合规：只走 lib/core/api.ts（1000ms 串行 + 跨上下文 60 次/分共享窗口）；本文件不含 URL 字面量。
// 约定：每个函数返回 requests（本次真实打了几次 API），扫描器只累加，不自己猜。
import { API, type TornJson } from '../core/api';
import { defineCache } from '../core/cache';
import { CONFIG } from '../core/config';
import { CACHE_POLICIES } from '../core/cachePolicies';
import { buildSearchPath, classifyJob, normalizeIcons } from './filters';
import type { Employee, IconRef, JobInfo, SearchUser, SysFilter } from './types';

const employeeCache = defineCache<Employee[]>('headhunt:employees', CACHE_POLICIES['headhunt:employees']);
const iconsCache = defineCache<IconRef[]>('headhunt:icons', CACHE_POLICIES['headhunt:icons']);
const rosterCache = defineCache<{ id: number; name: string; rating: number; hired: number }[]>(
  'headhunt:roster', CACHE_POLICIES['headhunt:roster']);

export const ROSTER_PAGE = 100;   // 官方 limit 上限
/** `/user/search` 固定一页 25 条（官方：always limited to return just 25 records） */
export const SEARCH_PAGE = 25;

export interface Fetched<T> {
  data: T;
  requests: number;
  /** 命中缓存（0 请求） */
  cached: boolean;
  /** 这批数据的时刻（缓存命中时是写入时刻）；任职天数按它换算 */
  at?: number;
}

/** 员工名单单行 → 裁剪结构（纯映射，便于单测） */
export function normalizeEmployee(raw: TornJson): Employee | null {
  const id = Number(raw?.id);
  if (!Number.isInteger(id) || id <= 0) return null;
  return {
    id,
    name: String(raw?.name ?? ''),
    positionName: String(raw?.position?.name ?? ''),
    daysInCompany: Number(raw?.days_in_company ?? 0) || 0,
    lastActionTs: Number(raw?.last_action?.timestamp ?? 0) || 0,
    lastStatus: String(raw?.last_action?.status ?? ''),
    statusState: String(raw?.status?.state ?? ''),
  };
}

/** 公司星级结算点：每周日 18:10 UTC（官方数据在 18:00 TCT 附近更新 + 10 分钟缓冲）。
 *  这是「等数据出来再跑」的调度时刻，与内部算日（Torn 日 UTC 00:00）无关，见 docs/common/时间口径与日归属规范.md §3.1 */
export function lastRatingSettlement(now = Date.now()): number {
  const day = 86_400_000;
  const today = new Date(now);
  const midnight = Date.UTC(today.getUTCFullYear(), today.getUTCMonth(), today.getUTCDate());
  const dow = new Date(midnight).getUTCDay();            // 0 = 周日
  let at = midnight + (18 * 60 + 10) * 60_000 - dow * day;
  if (at > now) at -= 7 * day;                            // 本周日的结算点还没到 → 用上一周
  return at;
}

/**
 * v2 /company/{typeId}/companies 分页拉全量名录（实时星级 + 员工数）。
 * 为什么必须用实时名录：星级每周日结算，行业快照里的 rating 会过期 ——
 * 实测「Private Security Firm 设 7★ 却筛出 10★ 的 Pinkertons」就是这个原因。
 */
export async function fetchIndustryRoster(typeId: number, force = false): Promise<Fetched<{ id: number; name: string; rating: number; hired: number }[]>> {
  const key = String(typeId);
  if (!force) {
    // 星级每周日 18:00 UTC 才变：只用「上一次结算之后取到的」那一份，别的一律重取
    const hit = await rosterCache.get(key);
    if (hit && hit.ts >= lastRatingSettlement()) return { data: hit.value, requests: 0, cached: true, at: hit.ts };
  }
  const rows: { id: number; name: string; rating: number; hired: number }[] = [];
  let requests = 0;
  for (let offset = 0; offset < 3000; offset += ROSTER_PAGE) {
    const j = await API.v2(`/company/${typeId}/companies?limit=${ROSTER_PAGE}&offset=${offset}`);
    requests++;
    const page = Array.isArray(j?.companies) ? j.companies : [];
    for (const c of page) {
      const id = Number(c?.id);
      if (!Number.isInteger(id) || id <= 0) continue;
      rows.push({
        id,
        name: String(c?.name ?? ''),
        rating: Number(c?.rating ?? 0) || 0,
        hired: Number(c?.employees?.hired ?? 0) || 0,
      });
    }
    if (page.length < ROSTER_PAGE) break;
  }
  const at = Date.now();
  await rosterCache.set(key, rows);
  return { data: rows, requests, cached: false, at };
}

/**
 * v2 /company/{id}/employees（public key；他司端点固定返回 Basic，没有 stats）。
 * `maxAgeMs`：设了活跃条件时传一个短阈值 —— 名单里的 `last_action` 要拿来做初筛，
 * 7 天的名单会让「现在在线」的人被判成「几天前活跃」（D17 / 技术文档 §3.3）。
 */
export async function fetchCompanyEmployees(companyId: number, maxAgeMs?: number): Promise<Fetched<Employee[]>> {
  const hit = await employeeCache.get(String(companyId));
  const ageOk = hit != null && (maxAgeMs == null || Date.now() - hit.ts <= maxAgeMs);
  if (hit?.fresh && ageOk) return { data: hit.value, requests: 0, cached: true, at: hit.ts };

  const j = await API.v2(`/company/${companyId}/employees`);
  const employees = (Array.isArray(j?.employees) ? j.employees : [])
    .map((e: TornJson) => normalizeEmployee(e))
    .filter((e: Employee | null): e is Employee => e != null);
  const at = Date.now();
  await employeeCache.set(String(companyId), employees);
  return { data: employees, requests: 1, cached: false, at };
}

export interface HofData {
  ws: number | null;
  rank: number | null;
  at: number;
}

/** v2 /user/{id}/hof → 精确总 WS（已实测：等于 MAN+INT+END，需求 §10.1） */
export async function fetchHof(playerId: number): Promise<Fetched<HofData>> {
  const j = await API.v2(`/user/${playerId}/hof`);
  const raw = j?.hof?.working_stats;
  const ws = Number(raw?.value);
  return {
    data: { ws: Number.isFinite(ws) ? ws : null, rank: raw?.rank != null ? Number(raw.rank) : null, at: Date.now() },
    requests: 1,
    cached: false,
  };
}

/**
 * v2 /user/{id}/icons → 完整状态图标（1 请求，24h 缓存）。
 * 为什么单独要这个端点：搜索结果自带的 icons 通常同源且完整，但**公司档**的候选来自员工名单，
 * 那份数据没有任何图标字段——不补这一枪，结果表里那几行要么是「—」要么是旧池子里残留的一两个。
 */
export async function fetchIcons(playerId: number): Promise<Fetched<IconRef[]>> {
  const key = String(playerId);
  const hit = await iconsCache.get(key);
  if (hit?.fresh) return { data: hit.value, requests: 0, cached: true, at: hit.ts };
  const j = await API.v2(`/user/${playerId}/icons`);
  const icons = normalizeIcons(j?.icons);
  const at = Date.now();
  await iconsCache.set(key, icons);
  return { data: icons, requests: 1, cached: false, at };
}

/** v2 /user/{id}/job → 在职形态（系统职业 / 玩家公司 / 无工作） */
export async function fetchJob(playerId: number): Promise<Fetched<JobInfo>> {
  const j = await API.v2(`/user/${playerId}/job`);
  return { data: classifyJob(j?.job), requests: 1, cached: false };
}

export interface ProfileStats {
  /** 名字与等级也在同一个 v1 profile 包里（指定 UID 直查时没有搜索结果可用，就靠它） */
  name: string | null;
  level: number | null;
  age: number | null;
  xantaken: number | null;
  activestreak: number | null;
  at: number;
  /** v1 profile 顺带回来的在职形态（省掉一次 /user/{id}/job） */
  job: JobInfo;
  /** v1 profile 的 basicicons：只给 id/title，与搜索档同一套图标 */
  icons: IconRef[];
  /** 顺带回来的最新活跃时间戳（比 7 天名单缓存新鲜） */
  lastActiveTs: number | null;
  /** 当前状态（Okay / Traveling / Hospital / Jail），用于本地状态条件 */
  status: string | null;
}

/** v1 `job` 字段 → 在职形态：company_id > 0 才是玩家公司，否则是系统职业 */
export function parseProfileJob(raw: unknown): JobInfo {
  const j = raw as Record<string, unknown> | null | undefined;
  if (!j || !j.job) return { kind: 'none', name: '', companyId: null, position: null, daysInCompany: null };
  const companyId = Number(j.company_id ?? 0) || 0;
  return {
    kind: companyId > 0 ? 'company' : 'system',
    name: String(j.job ?? ''),
    companyId: companyId > 0 ? companyId : null,
    position: j.position != null ? String(j.position) : null,
    daysInCompany: null,
  };
}

/** v1 `basicicons` 形如 { icon6: 'Male', icon26: 'Job - Principal…' } → [{id,title}] */
export function parseBasicIcons(raw: unknown): IconRef[] {
  if (!raw || typeof raw !== 'object') return [];
  const out: IconRef[] = [];
  for (const [k, v] of Object.entries(raw as Record<string, unknown>)) {
    const id = Number(String(k).replace(/\D+/g, ''));
    if (!Number.isFinite(id)) continue;
    out.push({ id, title: String(v ?? '') });
  }
  return out;
}

/** v1 /user/{id}/?selections=profile,personalstats → 年龄 / xan / 连续活跃（1 请求拿三项） */
export async function fetchProfileStats(playerId: number): Promise<Fetched<ProfileStats>> {
  const j = await API.raw('user', 'profile,personalstats', String(playerId));
  const num = (v: unknown): number | null => (Number.isFinite(Number(v)) ? Number(v) : null);
  const ts = Number(j?.last_action?.timestamp ?? 0) || 0;
  return {
    data: {
      name: j?.name != null ? String(j.name) : null,
      level: num(j?.level),
      age: num(j?.age),
      xantaken: num(j?.personalstats?.xantaken),
      activestreak: num(j?.personalstats?.activestreak),
      at: Date.now(),
      job: parseProfileJob(j?.job),
      icons: parseBasicIcons(j?.basicicons),
      lastActiveTs: ts > 0 ? ts : null,
      status: j?.status?.state != null ? String(j.status.state) : null,
    },
    requests: 1,
    cached: false,
  };
}

export interface SearchPage {
  users: SearchUser[];
  total: number | null;
  nextCursor: string | null;
}

/** 从 `_metadata.links.next` 里取出 cursor（官方 next 是整条 URL） */
export function extractCursor(nextUrl: unknown): string | null {
  if (typeof nextUrl !== 'string' || !nextUrl) return null;
  try {
    const url = new URL(nextUrl.startsWith('http') ? nextUrl : `${CONFIG.API_BASE}${nextUrl}`);
    return url.searchParams.get('cursor');
  } catch {
    return null;
  }
}

/** v2 /user/search（public key；一次固定 25 条，`_metadata.total` 给全量规模） */
export async function searchUsers(sys: SysFilter, cursor: string | null, offset = 0): Promise<Fetched<SearchPage>> {
  const j = await API.v2(buildSearchPath(sys, cursor, offset));
  const users: SearchUser[] = (Array.isArray(j?.search) ? j.search : []).map((u: TornJson) => ({
    id: Number(u?.id),
    name: String(u?.name ?? ''),
    level: Number(u?.level ?? 0) || 0,
    online: String(u?.online ?? ''),
    factionId: Number(u?.faction_id ?? 0) || 0,
    icons: normalizeIcons(u?.icons),
  })).filter((u: SearchUser) => Number.isInteger(u.id) && u.id > 0);

  return {
    data: {
      users,
      total: j?._metadata?.total != null ? Number(j._metadata.total) : null,
      nextCursor: extractCursor(j?._metadata?.links?.next),
    },
    requests: 1,
    cached: false,
  };
}

/**
 * 从 `/user/log` 的一页日志里挑出「我给谁发过消息」：`details.title === 'Message send'`，
 * 收件人在 `data.receiver`（实测样本：{"receiver":4033481,"message":292814582}）。
 * 纯映射，便于单测——日志结构变了这里会先炸，而不是让冷却期静默失效。
 */
export function pickMessageSends(rows: TornJson[]): Map<number, number> {
  const out = new Map<number, number>();
  for (const r of rows) {
    if (String(r?.details?.title ?? '') !== 'Message send') continue;
    const receiver = Number(r?.data?.receiver);
    const ts = Number(r?.timestamp) * 1000;
    if (!Number.isInteger(receiver) || receiver <= 0 || !Number.isFinite(ts) || ts <= 0) continue;
    if ((out.get(receiver) ?? 0) < ts) out.set(receiver, ts);
  }
  return out;
}

export interface RecentSends {
  /** playerId → 最后一次给他发消息的时刻（ms） */
  byPlayer: Map<number, number>;
  /** 查出多少条 Message send 日志 */
  sends: number;
  /** 翻页上限内没走完窗口（官方 prev 链接还在）→ 结果可能不全 */
  truncated: boolean;
}

/** 官方日志类型 id：`Messages · Message send`（400 天全量普查实录，id 7200） */
export const MESSAGE_SEND_LOG_ID = 7200;

/**
 * 发信记录：**每次扫描前按当前窗口现取**（D18，用户 2026-12-02）。
 *
 * 为什么用日志：官方 API 没有发件箱（`/user/messages` 只有 sender），但日志里有
 * `Messages · Message send`，data.receiver 就是收件人 —— 这是唯一能证明「我联系过他」的官方数据。
 *
 * **只查 log=7200**（官方 `/user/log` 支持按日志 id 过滤，OpenAPI 的 `log` 参数）：
 * 早先按全量日志翻页，活跃号一天约 300 条，8 页只覆盖 3 天；15 天前发过信根本翻不到，
 * 结果界面一直显示「0 人」。按类型过滤后 15 天的发信记录 1 页就够（实测 29 条），
 * 也不再受全量日志量的影响。注意 `cat` 不是 `log`：cat 1..70 当时没命中 Messages。
 *
 * 翻页只用官方 `_metadata.links.prev`（它带着 nanostamp 游标）。
 * 直接拿 `_metadata.nanostamp` 拼 `from` 会绕回第一页；只在 prev 还在时继续翻。
 */
export async function fetchRecentSends(days: number, maxPages = 8, now = Date.now()): Promise<Fetched<RecentSends>> {
  const cutoff = now - Math.max(1, days) * 86_400_000;
  const from = Math.floor(cutoff / 1000);
  const v2Prefix = `${CONFIG.API_BASE}/v2`;
  const byPlayer = new Map<number, number>();
  let sends = 0;
  let requests = 0;
  let path: string | null = `/user/log?log=${MESSAGE_SEND_LOG_ID}&limit=100&from=${from}`;
  let truncated = false;
  for (let page = 0; page < maxPages && path; page++) {
    const j = await API.v2(path);
    requests++;
    const rows: TornJson[] = Array.isArray(j?.log) ? j.log : [];
    // sends = 日志条数（可能同一人多条）；people = byPlayer.size（去重后的人数）
    sends += rows.reduce((n, r) => n + (String(r?.details?.title ?? '') === 'Message send' ? 1 : 0), 0);
    const pageSends = pickMessageSends(rows);
    for (const [receiver, ts] of pageSends) {
      if ((byPlayer.get(receiver) ?? 0) < ts) byPlayer.set(receiver, ts);
    }
    const prev = j?._metadata?.links?.prev;
    const hasPrev = typeof prev === 'string' && prev.length > 0;
    if (hasPrev && page + 1 < maxPages) {
      path = prev.startsWith(v2Prefix) ? prev.slice(v2Prefix.length) : prev;
      truncated = false;                // 还能继续翻，本轮尚未截断
    } else {
      path = null;
      truncated = hasPrev;              // 只有「页数到顶且官方还有下一页」才叫不全
    }
  }
  return { data: { byPlayer, sends, truncated }, requests, cached: false, at: Date.now() };
}

/** 清空名单缓存（清池时同进同退，需求 §6.3） */
export async function clearEmployeeCache(companyId?: number): Promise<void> {
  await employeeCache.invalidate(companyId == null ? undefined : String(companyId));
}
