// 行业分析域 · I/O：官方名录分页拉取 + 静态股票价
// 合规：只走 lib/core/api.ts（1000ms 串行 + 跨上下文配额）；本文件不含任何 URL 字面量。
import { API, type TornJson } from '../core/api';
import { logger } from '../core/log';
import type { CompanyProfileDetail, CompanyStaff, IndustryCompany, StaffSeat, StatTriple, StockPrices } from './types';

const log = logger('industry-api');

export const PAGE_LIMIT = 100;         // 官方 ApiLimit100Default20 的 maximum

/** 官方字段可能是 null / '' / 字符串数字：统一成数值或 null（「没数据」不能当成 0 进分母） */
function numOrNull(v: unknown): number | null {
  if (v == null || v === '') return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
}

/** 单页原始公司 → 快照行（纯映射，便于单测） */
export function normalizeCompany(raw: TornJson, typeId: number, syncedAt: number): IndustryCompany | null {
  const id = Number(raw?.id);
  if (!Number.isInteger(id) || id <= 0) return null;
  const director = raw?.director ?? {};
  return {
    key: `${typeId}:${id}`,
    typeId,
    id,
    name: String(raw?.name ?? 'Unknown'),
    rating: Number(raw?.rating ?? 0) || 0,
    incomeDaily: Number(raw?.income?.daily ?? 0) || 0,
    incomeWeekly: Number(raw?.income?.weekly ?? 0) || 0,
    customersDaily: Number(raw?.customers?.daily ?? 0) || 0,
    customersWeekly: Number(raw?.customers?.weekly ?? 0) || 0,
    hired: Number(raw?.employees?.hired ?? 0) || 0,
    capacity: Number(raw?.employees?.capacity ?? 0) || 0,
    daysOld: Number(raw?.days_old ?? 0) || 0,
    directorId: director?.id != null ? Number(director.id) : (director?.player_id != null ? Number(director.player_id) : null),
    directorName: String(director?.name ?? ''),
    applicationsAllowed: raw?.applications_allowed === true,
    syncedAt,
  };
}

/**
 * 公司详情 · /v2/company/{id}/profile 的单形态映射（需求 §3.6）。
 * 他司返回 12 个基础字段 + Extended 字段全 null；有权限的公司同一端点自动多出 8 个字段。
 * 单映射便于单测：他司 / 我司走完全同一份代码，只有 extended 是否为 null 的差别。
 */
export function normalizeCompanyProfile(raw: TornJson, fetchedAt: number): CompanyProfileDetail | null {
  // 官方 v2 by-id 响应是 { profile: {...} }（实测 tmp/2026-12-13-company-detail-probe/out/peer-profile-1.json）；
  // 也兼容直接传 profile 本体（ui-check 假响应 / 单测），两种形态共用同一份映射。
  const p: TornJson = raw?.profile && typeof raw.profile === 'object' ? (raw.profile as TornJson) : (raw ?? {});
  const id = Number(p.id);
  if (!Number.isInteger(id) || id <= 0) return null;
  const typeRaw = p.type;
  const typeId = Number(typeRaw && typeof typeRaw === 'object' ? typeRaw.id : typeRaw) || 0;
  const typeName = String((typeRaw && typeof typeRaw === 'object' ? typeRaw.name : '') || '').trim();
  const directorRaw = p.director && typeof p.director === 'object' ? (p.director as TornJson) : null;
  const extRaw = {
    funds: numOrNull(p.funds),
    popularity: numOrNull(p.popularity),
    efficiency: numOrNull(p.efficiency),
    environment: numOrNull(p.environment),
    trains: numOrNull(p.trains),
    advertisementBudget: numOrNull(p.advertisement_budget),
    upgrades: p.upgrades && typeof p.upgrades === 'object' && !Array.isArray(p.upgrades)
      ? (p.upgrades as Record<string, number>) : null,
    value: numOrNull(p.value),
  };
  const hasExtended = Object.values(extRaw).some((v) => v != null);
  // 官方 director.status 是 { state, description, color, until } 对象，不是字符串
  const ds = directorRaw?.status;
  const directorStatus = ds && typeof ds === 'object'
    ? String((ds as TornJson).state ?? (ds as TornJson).description ?? '')
    : (ds != null ? String(ds) : '');
  return {
    id,
    name: String(p.name ?? 'Unknown'),
    image: p.image != null ? String(p.image) : null,
    typeId,
    typeName,
    rating: Number(p.rating) || 0,
    daysOld: Number(p.days_old) || 0,
    createdAt: numOrNull(p.created_at),
    hired: Number(p.employees?.hired) || 0,
    capacity: Number(p.employees?.capacity) || 0,
    incomeDaily: numOrNull(p.income?.daily),
    incomeWeekly: numOrNull(p.income?.weekly),
    customersDaily: numOrNull(p.customers?.daily),
    customersWeekly: numOrNull(p.customers?.weekly),
    applicationsAllowed: p.applications_allowed === true,
    director: directorRaw ? {
      id: numOrNull(directorRaw.id ?? directorRaw.player_id),
      name: String(directorRaw.name ?? ''),
      status: directorStatus || null,
      lastAction: numOrNull(directorRaw.last_action?.timestamp ?? directorRaw.last_action),
    } : null,
    extended: hasExtended ? extRaw : null,
    fetchedAt,
  };
}

/** 拉一家公司的公开档案（1 次请求；他司 / 我司同端点，Extended 由 key 与公司的关系决定） */
export async function fetchCompanyProfile(companyId: number): Promise<CompanyProfileDetail> {
  const id = Number(companyId);
  const data = await API.v2(`/company/${id}/profile?striptags=true`);
  const row = normalizeCompanyProfile(data, Date.now());
  if (!row) throw new Error(`公司 ${id} 的档案缺少有效 id`);
  return row;
}

export interface IndustryFetchResult {
  rows: IndustryCompany[];
  /** 官方 _metadata.total（可能与实际行数不一致） */
  total: number;
  /** 官方 companies_timestamp（ms） */
  companiesTimestamp: number;
  /** 翻页期间跨了缓存刷新点（已重跑一次仍不一致） */
  timestampDrift: boolean;
}

/** 拉一页（offset/limit），返回原始公司数组与元信息 */
async function fetchPage(typeId: number, offset: number): Promise<{ companies: TornJson[]; total: number; ts: number }> {
  const data = await API.v2(`/company/${typeId}/companies?limit=${PAGE_LIMIT}&offset=${offset}&striptags=false`);
  const companies = Array.isArray(data?.companies) ? (data.companies as TornJson[]) : [];
  const total = Number(data?._metadata?.total ?? companies.length + offset) || 0;
  const ts = Number(data?.companies_timestamp ?? 0) * 1000;
  return { companies, total, ts };
}

/**
 * 拉全一个行业。
 * 一致性：翻 26 页约 18 秒，若恰好跨过官方 1 小时全局缓存刷新点，集合会重复/缺失 →
 * 比对每页 companies_timestamp，不一致时整体重跑一次；仍不一致则按 id 去重后采用。
 */
export async function fetchIndustryCompanies(
  typeId: number,
  opts: { signal?: AbortSignal; onProgress?: (p: { fetched: number; total: number; page: number; pages: number }) => void } = {},
): Promise<IndustryFetchResult> {
  const attempt = async (): Promise<{ rows: IndustryCompany[]; total: number; ts: number; drift: boolean }> => {
    const syncedAt = Date.now();
    const first = await fetchPage(typeId, 0);
    const ts = first.ts;
    const total = first.total;
    const pages = Math.max(1, Math.ceil(total / PAGE_LIMIT));
    const acc = new Map<number, IndustryCompany>();
    let drift = false;

    const absorb = (companies: TornJson[], pageTs: number): void => {
      if (pageTs && ts && pageTs !== ts) drift = true;
      for (const raw of companies) {
        const row = normalizeCompany(raw, typeId, syncedAt);
        if (row) acc.set(row.id, row);
      }
    };

    absorb(first.companies, ts);
    opts.onProgress?.({ fetched: acc.size, total, page: 1, pages });

    for (let page = 2; page <= pages; page++) {
      if (opts.signal?.aborted) throw new DOMException('aborted', 'AbortError');
      const next = await fetchPage(typeId, (page - 1) * PAGE_LIMIT);
      absorb(next.companies, next.ts);
      opts.onProgress?.({ fetched: acc.size, total, page, pages });
      if (!next.companies.length) break;
    }
    return { rows: [...acc.values()], total, ts, drift };
  };

  let result = await attempt();
  if (result.drift) {
    log.warn(`typeId ${typeId} 翻页期间缓存刷新，重跑一次`);
    result = await attempt();
  }
  return { rows: result.rows, total: result.total, companiesTimestamp: result.ts, timestampDrift: result.drift };
}

/**
 * 股票加成现价（TGP / TCP / SYS）：一次请求拿全部 35 支，按 acronym 匹配。
 * 取不到价置 null（成本按 0 计，视图标注"浮动"）。
 */
export async function fetchStockPrices(): Promise<StockPrices> {
  const ts = Date.now();
  try {
    const data = await API.v2('/torn/stocks');
    const list = Array.isArray(data?.stocks) ? (data.stocks as TornJson[]) : [];
    const pick = (acronym: 'TGP' | 'TCP' | 'SYS'): number | null => {
      const hit = list.find((s) => String(s?.acronym ?? '').toUpperCase() === acronym);
      const price = Number(hit?.market?.price);
      return Number.isFinite(price) && price > 0 ? price : null;
    };
    return { TGP: pick('TGP'), TCP: pick('TCP'), SYS: pick('SYS'), ts };
  } catch (err) {
    log.warn('股票价拉取失败，股票加成按 0 计', err);
    return { TGP: null, TCP: null, SYS: null, ts };
  }
}

/**
 * 单公司员工构成（需求 §12.4）：官方 /company/{id}/employees（public 权限即可）。
 * 只统计岗位人数，不保留员工明细——他司数据只在本机聚合展示，不上传、不进备份、不导出。
 */
export function normalizeStaff(
  raw: TornJson,
  input: { typeId: number; companyId: number; capacity: number; ts: number },
): CompanyStaff {
  const counts: Record<string, number> = {};
  const list = Array.isArray(raw?.employees) ? (raw.employees as TornJson[]) : [];
  for (const e of list) {
    const pos = e?.position;
    const name = String((pos && typeof pos === 'object' ? (pos as TornJson).name : pos) ?? '').trim();
    if (!name) continue;
    counts[name] = (counts[name] ?? 0) + 1;
  }
  const hired = Object.values(counts).reduce((a, b) => a + b, 0);
  return {
    key: `${input.typeId}:${input.companyId}`,
    typeId: input.typeId,
    companyId: input.companyId,
    ts: input.ts,
    capacity: Math.max(0, Number(input.capacity) || 0),
    hired,
    positions: counts,
  };
}

/** 拉一家公司的岗位构成（1 次请求；失败向上抛，由调用方跳过并计数） */
export async function fetchCompanyStaff(
  companyId: number,
  input: { typeId: number; capacity: number },
): Promise<CompanyStaff> {
  const id = Number(companyId);
  const data = await API.v2(`/company/${id}/employees?striptags=true`);
  return normalizeStaff(data, { typeId: Number(input.typeId), companyId: id, capacity: Number(input.capacity), ts: Date.now() });
}

/**
 * 逐人名单（需求 §13.4，同行排班调研用）：与 normalizeStaff 同一个端点、同一份响应，
 * 区别是保留「哪个员工 id 坐哪个岗位」，属性随后逐人补。单映射，便于单测。
 */
/** 效能负分量：这些官方键数值越大惩罚越重；视图只展示非零项 */
const EFF_NEG_KEYS = ['drug_addiction', 'alcohol_addiction', 'inactive', 'hospital', 'jail', 'traveling', 'sleeping', 'illness'] as const;

/** v2 Full 的 stats：同时认 {manual_labor,intelligence,endurance} 与 {MAN,INT,END} 两种键名 */
function seatStats(raw: TornJson): StatTriple | null {
  const s = raw?.stats;
  if (!s || typeof s !== 'object') return null;
  const r = s as TornJson;
  const m = numOrNull(r.manual_labor ?? r.MAN);
  const i = numOrNull(r.intelligence ?? r.INT);
  const e = numOrNull(r.endurance ?? r.END);
  if (m == null || i == null || e == null) return null;
  return { manual_labor: m, intelligence: i, endurance: e };
}

function seatNeg(raw: TornJson): Record<string, number> | undefined {
  const eff = raw?.effectiveness;
  if (!eff || typeof eff !== 'object') return undefined;
  const out: Record<string, number> = {};
  for (const k of EFF_NEG_KEYS) {
    const v = numOrNull((eff as TornJson)[k]);
    if (v != null && v > 0) out[k] = v;
  }
  return Object.keys(out).length ? out : undefined;
}

export function normalizeSeats(
  raw: TornJson,
  input: { typeId: number; companyId: number; capacity: number; ts: number },
): CompanyStaff {
  const staff = normalizeStaff(raw, input);
  const list = Array.isArray(raw?.employees) ? (raw.employees as TornJson[]) : [];
  const seats: StaffSeat[] = [];
  for (const e of list) {
    const pos = e?.position;
    const name = String((pos && typeof pos === 'object' ? (pos as TornJson).name : pos) ?? '').trim();
    const id = Number(e?.id ?? e?.player_id);
    if (!name || !Number.isInteger(id) || id <= 0) continue;
    const status = e?.status && typeof e.status === 'object' ? (e.status as TornJson) : null;
    const stats = seatStats(e);
    const seat: StaffSeat = {
      id,
      position: name,
      total: stats ? stats.manual_labor + stats.intelligence + stats.endurance : null,
      at: stats ? input.ts : 0,
    };
    // ↓ 公司详情页骨架字段：只在官方真的下发时写入，旧样本 / 他司保持原四点结构（不影响既有调研断言）
    if (e?.name != null) seat.name = String(e.name);
    const days = numOrNull(e?.days_in_company);
    if (days != null) seat.days = days;
    const last = numOrNull(e?.last_action?.timestamp ?? e?.last_action);
    if (last != null) seat.last = last;
    if (status?.state != null) seat.state = String(status.state);
    if (status?.description != null) seat.stateDesc = String(status.description);
    if (stats) seat.stats = stats;
    const eff = numOrNull(e?.effectiveness?.total);
    if (eff != null) seat.eff = eff;
    const neg = seatNeg(e);
    if (neg) seat.neg = neg;
    const wage = numOrNull(e?.wage);
    if (wage != null) seat.wage = wage;
    const value = numOrNull(e?.value);
    if (value != null) seat.value = value;
    seats.push(seat);
  }
  return { ...staff, seats };
}

/**
 * 拉一家公司的逐人名单（1 次请求）。他司员工 id 只落本机 industry_company_staff（不进备份、不导出）。
 * 属性总量不在这里取：那是逐人 1 次请求（fetchWorkTotal），由 lib/app/peerSeating.ts 排队。
 */
export async function fetchCompanySeats(
  companyId: number,
  input: { typeId: number; capacity: number },
): Promise<CompanyStaff> {
  const id = Number(companyId);
  const data = await API.v2(`/company/${id}/employees?striptags=true`);
  return normalizeSeats(data, { typeId: Number(input.typeId), companyId: id, capacity: Number(input.capacity), ts: Date.now() });
}

/**
 * 一名玩家的属性总量（MAN + INT + END 之和；需求 §13.2 的数据来源）。
 * 依据官方规范快照 docs/torn-openapi.json：`v2 /user/{id}/hof` 为 public 权限，
 * `hof.working_stats = { value, rank }`，规范只注明 `battle_stats` 对他人为 null。
 * 三项分项（workstats）只能读自己，所以对他人只有总量。
 * 单映射，便于单测；字段缺失 / 非数值 → null（算「没数据」）。
 */
export function normalizeWorkStats(raw: TornJson): { total: number | null; rank: number | null } {
  const ws = raw?.hof?.working_stats;
  const total = numOrNull(ws?.value);
  const rank = numOrNull(ws?.rank);
  return {
    // 保持排班调研既有口径：0 是合法值（从未工作过）；公司详情层再按 §3.5 把 0 当「没数据」
    total: total != null && total >= 0 ? total : null,
    rank: rank != null && rank > 0 ? rank : null,
  };
}

export function normalizeWorkTotal(raw: TornJson): number | null {
  return normalizeWorkStats(raw).total;
}

/** 拉一名玩家的属性总量 + 全服排名（1 次请求）；读不到返回 null，不抛——由编排层计数并决定是否继续 */
export async function fetchWorkStats(playerId: number): Promise<{ total: number | null; rank: number | null }> {
  const id = Number(playerId);
  if (!Number.isInteger(id) || id <= 0) return { total: null, rank: null };
  const data = await API.v2(`/user/${id}/hof`);
  return normalizeWorkStats(data);
}

/** 排班调研既有的单值入口：保持签名不变，内部复用同一次映射 */
export async function fetchWorkTotal(playerId: number): Promise<number | null> {
  return (await fetchWorkStats(playerId)).total;
}
