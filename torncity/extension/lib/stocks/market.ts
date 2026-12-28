// 股票域 · 官方行情响应解析（纯函数）：/v2/torn/stocks 与 /v2/torn/{id}/stocks
// 字段实测见 docs/股票/调研报告.md §2 与需求文档 §10；解析宽容缺字段（数字 Number(...)||0，非法跳过）。
import type { StockDetail, StockRow } from './types';
import { parsePerformance } from './priceStats';

const num = (v: unknown, d = 0): number => {
  const n = Number(v);
  return Number.isFinite(n) ? n : d;
};
const str = (v: unknown): string => (typeof v === 'string' ? v : '');

/** 单条 TornStock → StockRow（缺 id / acronym 视为非法，返回 null） */
function toRow(raw: unknown): StockRow | null {
  if (!raw || typeof raw !== 'object') return null;
  const r = raw as Record<string, unknown>;
  const id = num(r.id, 0);
  const sym = str(r.acronym).trim();
  if (!(id > 0) || !sym) return null;
  const market = (r.market ?? {}) as Record<string, unknown>;
  const bonus = (r.bonus ?? {}) as Record<string, unknown>;
  const images = (r.images ?? {}) as Record<string, unknown>;
  return {
    id,
    sym,
    name: str(r.name) || sym,
    passive: bonus.passive === true,
    frequency: num(bonus.frequency, 0),
    requirement: num(bonus.requirement, 0),
    description: str(bonus.description),
    price: num(market.price, 0),
    cap: num(market.cap, 0),
    shares: num(market.shares, 0),
    investors: num(market.investors, 0),
    logo: str(images.logo) || null,
  };
}

/** /v2/torn/stocks → StockRow[]（按 id 升序；非法行丢弃） */
export function parseMarket(json: unknown): StockRow[] {
  const arr = (json as { stocks?: unknown })?.stocks;
  if (!Array.isArray(arr)) return [];
  const out: StockRow[] = [];
  for (const raw of arr) {
    const row = toRow(raw);
    if (row) out.push(row);
  }
  out.sort((a, b) => a.id - b.id);
  return out;
}

/** /v2/torn/{id}/stocks → StockDetail（chart 可选：缺 chart / performance 时 performance=null） */
export function parseStockDetail(fallbackId: number, json: unknown): StockDetail | null {
  const raw = (json as { stocks?: unknown })?.stocks;
  if (!raw || typeof raw !== 'object') return null;
  const row = toRow(raw);
  if (!row) return null;
  const chart = ((raw as Record<string, unknown>).chart ?? {}) as Record<string, unknown>;
  const performance = parsePerformance(chart.performance);
  const histRaw = Array.isArray(chart.history) ? chart.history : [];
  const minuteHistory = histRaw
    .map((h) => {
      const x = (h ?? {}) as Record<string, unknown>;
      return { timestamp: num(x.timestamp, 0), price: num(x.price, 0), change: num(x.change, 0) };
    })
    .filter((h) => h.timestamp > 0 && h.price > 0);
  return { ...row, id: row.id || fallbackId, performance, minuteHistory };
}
