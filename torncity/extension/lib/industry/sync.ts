// 行业分析域 · 同步编排（单行业 / 全量 / 中断 / 触发判定）
// 规则（技术文档 §5）：顺序拉、不并发；中断保留已写入行业；失败只记错误不抛。
import { logger } from '../core/log';
import { fetchIndustryCompanies } from './api';
import { weekKeyUTC } from './model';
import { commitType, refreshMetaCounts } from './store';
import type { IndustryWeekRow } from './types';

const log = logger('industry-sync');

/** 官方行业数据更新点（UTC 18:15）：官方在 18:00 TCT 结算 + 15 分钟延迟。
 *  这是「等数据出来再跑」的调度时刻，与内部算日（Torn 日 UTC 00:00）无关，见 docs/common/时间口径与日归属规范.md §3.1 */
const SETTLE_H = 18;
const SETTLE_M = 15;

export function lastSettlement(now: number): number {
  const d = new Date(now);
  const target = Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate(), SETTLE_H, SETTLE_M, 0, 0);
  return now >= target ? target : target - 24 * 3600 * 1000;
}

/** 是否需要同步：从未同步过，或上次同步早于最近一次日结点 */
export function needsSync(meta: { syncedAt: number } | null, now = Date.now()): boolean {
  if (!meta?.syncedAt) return true;
  return meta.syncedAt < lastSettlement(now);
}

/** 本周是否还没有快照（周一是周键起点） */
export function isWeekSnapshotDue(lastWeek: string | null, now = Date.now()): boolean {
  return !lastWeek || lastWeek !== weekKeyUTC(now);
}

export interface SyncProgress { typeId: number; fetched: number; total: number; page: number; pages: number }

export interface SyncOptions {
  signal?: AbortSignal;
  onProgress?: (p: SyncProgress) => void;
}

export interface TypeSyncResult {
  ok: boolean;
  typeId: number;
  rows: number;
  week?: IndustryWeekRow;
  timestampDrift?: boolean;
  error?: string;
}

let inflight = false;

export function isSyncing(): boolean {
  return inflight;
}

/** 同步一个行业（失败返回 ok:false，不抛） */
export async function syncType(typeId: number, opts: SyncOptions = {}): Promise<TypeSyncResult> {
  if (inflight) return { ok: false, typeId, rows: 0, error: '同步进行中' };
  inflight = true;
  try {
    const res = await fetchIndustryCompanies(typeId, {
      signal: opts.signal,
      onProgress: (p) => opts.onProgress?.({ typeId, ...p }),
    });
    if (!res.rows.length) return { ok: false, typeId, rows: 0, error: '该行业无活跃公司数据' };
    const week = await commitType({
      typeId,
      rows: res.rows,
      companiesTimestamp: res.companiesTimestamp,
      syncedAt: Date.now(),
    });
    await refreshMetaCounts(typeId);
    log.info(`typeId ${typeId} 同步完成：${res.rows.length} 家（周 ${week.week}）`);
    return { ok: true, typeId, rows: res.rows.length, week, timestampDrift: res.timestampDrift };
  } catch (err) {
    const aborted = err instanceof DOMException && err.name === 'AbortError';
    if (aborted) return { ok: false, typeId, rows: 0, error: '已中断' };
    const msg = err instanceof Error ? err.message : String(err);
    log.warn(`typeId ${typeId} 同步失败`, err);
    return { ok: false, typeId, rows: 0, error: msg };
  } finally {
    inflight = false;
  }
}

export interface SyncAllOptions extends SyncOptions {
  onTypeStart?: (typeId: number, index: number, total: number) => void;
  /** 每完成一个行业回调（用于批量累加请求数） */
  onTypeDone?: (r: TypeSyncResult) => void;
}

export interface SyncAllResult {
  ok: number[];
  failed: Array<{ typeId: number; error: string }>;
  aborted: boolean;
  weeks: IndustryWeekRow[];
}

/**
 * 全量同步：按 catalog 顺序（成本升序）逐类拉。
 * 不并发——39 个行业并发会把本扩展自设的 60 次/分 配额瞬间打满，而官方缓存下也没有收益。
 */
export async function syncAllTypes(typeIds: number[], opts: SyncAllOptions = {}): Promise<SyncAllResult> {
  const out: SyncAllResult = { ok: [], failed: [], aborted: false, weeks: [] };
  if (inflight) return { ...out, failed: [{ typeId: 0, error: '同步进行中' }] };
  inflight = true;
  try {
    for (let i = 0; i < typeIds.length; i++) {
      if (opts.signal?.aborted) { out.aborted = true; break; }
      const typeId = typeIds[i];
      opts.onTypeStart?.(typeId, i, typeIds.length);
      const r = await syncTypeInner(typeId, opts);
      opts.onTypeDone?.(r);
      if (r.ok) { out.ok.push(typeId); if (r.week) out.weeks.push(r.week); }
      else if (r.error === '已中断') { out.aborted = true; break; }
      else out.failed.push({ typeId, error: r.error ?? '未知错误' });
    }
    return out;
  } finally {
    inflight = false;
  }
}

/** 内部：不走 inflight 守卫（外层已占用），供 syncAllTypes 逐类调用 */
async function syncTypeInner(typeId: number, opts: SyncOptions): Promise<TypeSyncResult> {
  try {
    const res = await fetchIndustryCompanies(typeId, {
      signal: opts.signal,
      onProgress: (p) => opts.onProgress?.({ typeId, ...p }),
    });
    if (!res.rows.length) return { ok: false, typeId, rows: 0, error: '该行业无活跃公司数据' };
    const week = await commitType({ typeId, rows: res.rows, companiesTimestamp: res.companiesTimestamp, syncedAt: Date.now() });
    await refreshMetaCounts(typeId);
    return { ok: true, typeId, rows: res.rows.length, week, timestampDrift: res.timestampDrift };
  } catch (err) {
    const aborted = err instanceof DOMException && err.name === 'AbortError';
    const msg = aborted ? '已中断' : err instanceof Error ? err.message : String(err);
    return { ok: false, typeId, rows: 0, error: msg };
  }
}

/** 估算全量请求数（有 meta.total 用真值，否则按 175 估） */
export function estimateRequests(typeIds: number[], totals: Map<number, number>): number {
  let n = 0;
  for (const id of typeIds) {
    const total = totals.get(id);
    n += total ? Math.max(1, Math.ceil(total / 100)) : 5;
  }
  return n;
}
