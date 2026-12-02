// 行业分析域 · I/O：官方名录分页拉取 + 静态股票价
// 合规：只走 lib/core/api.ts（1200ms 串行 + 跨上下文配额）；本文件不含任何 URL 字面量。
import { API, type TornJson } from '../core/api';
import { logger } from '../core/log';
import type { IndustryCompany, StockPrices } from './types';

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
