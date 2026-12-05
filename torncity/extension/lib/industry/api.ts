// 行业分析域 · I/O：官方名录分页拉取 + 静态股票价
// 合规：只走 lib/core/api.ts（1000ms 串行 + 跨上下文配额）；本文件不含任何 URL 字面量。
import { API, type TornJson } from '../core/api';
import { logger } from '../core/log';
import type { CompanyStaff, IndustryCompany, StaffSeat, StockPrices } from './types';

const log = logger('industry-api');

export const PAGE_LIMIT = 100;         // 官方 ApiLimit100Default20 的 maximum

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
    seats.push({ id, position: name, total: null, at: 0 });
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
export function normalizeWorkTotal(raw: TornJson): number | null {
  const v = raw?.hof?.working_stats?.value;
  if (v == null || v === '') return null;
  const n = Number(v);
  return Number.isFinite(n) && n >= 0 ? n : null;
}

/** 拉一名玩家的属性总量（1 次请求）；读不到返回 null，不抛——由编排层计数并决定是否继续 */
export async function fetchWorkTotal(playerId: number): Promise<number | null> {
  const id = Number(playerId);
  if (!Number.isInteger(id) || id <= 0) return null;
  const data = await API.v2(`/user/${id}/hof`);
  return normalizeWorkTotal(data);
}
