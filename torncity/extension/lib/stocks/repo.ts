// 股票域 · 缓存包装与批量补日线（I/O；策略表见 lib/core/cachePolicies.ts 的 stocks:* 七行）
// 约定（docs/common/公共缓存模块.md）：defineCache 单飞 / force 合流 / 过期降级由缓存层负责；
// 本文件只做「调 API / Tornsy → 返回 {value, ts, fresh}」与批量串行编排。
import { defineCache } from '../core/cache';
import { CACHE_POLICIES } from '../core/cachePolicies';
import { fetchBankRates, fetchMarket, fetchStockDetail, fetchUserMerits, fetchUserMoney, fetchUserStocks } from './api';
import { fetchTornsyDaily } from './tornsy';
import type { BankRate, DailyBar, StockDetail, StockRow, UserMoney, UserStock } from './types';

export interface Snapshot<T> {
  value: T;
  /** 值的产生时间（ms；fresh=false 时即旧值时间） */
  ts: number;
  /** 是否在 TTL 内（false = 取数失败退回旧值 / 过期但 maxStale 内） */
  fresh: boolean;
}

const marketCache = defineCache<StockRow[]>('stocks:market', CACHE_POLICIES['stocks:market']);
const stockCache = defineCache<StockDetail>('stocks:stock', CACHE_POLICIES['stocks:stock']);
const bankCache = defineCache<BankRate[]>('stocks:bank', CACHE_POLICIES['stocks:bank']);
const userStocksCache = defineCache<UserStock[]>('stocks:userStocks', CACHE_POLICIES['stocks:userStocks']);
const userMeritsCache = defineCache<unknown>('stocks:userMerits', CACHE_POLICIES['stocks:userMerits']);
const userMoneyCache = defineCache<UserMoney>('stocks:userMoney', CACHE_POLICIES['stocks:userMoney']);
const dailyCache = defineCache<DailyBar[]>('stocks:tornsyD1', CACHE_POLICIES['stocks:tornsyD1']);

/** 全市场行情（35 条，60s 新鲜，1h 内旧值可顶） */
export async function getMarketSnapshot(opts: { force?: boolean } = {}): Promise<Snapshot<StockRow[]>> {
  const hit = await marketCache.getOrLoad(undefined, fetchMarket, { force: opts.force === true });
  return { value: hit.value, ts: hit.ts, fresh: hit.fresh };
}

/** 单股六窗口 + 1 小时分钟线（key = stockId；60s） */
export async function getStockDetail(id: number, opts: { force?: boolean } = {}): Promise<Snapshot<StockDetail>> {
  const hit = await stockCache.getOrLoad(String(id), () => fetchStockDetail(id), { force: opts.force === true });
  return { value: hit.value, ts: hit.ts, fresh: hit.fresh };
}

/** 银行各期限基础 APR（10 分钟） */
export async function getBankRates(opts: { force?: boolean } = {}): Promise<Snapshot<BankRate[]>> {
  const hit = await bankCache.getOrLoad(undefined, fetchBankRates, { force: opts.force === true });
  return { value: hit.value, ts: hit.ts, fresh: hit.fresh };
}

/** 我的持仓（仅内存，60s） */
export async function getUserStocks(opts: { force?: boolean } = {}): Promise<Snapshot<UserStock[]>> {
  const hit = await userStocksCache.getOrLoad(undefined, fetchUserStocks, { force: opts.force === true });
  return { value: hit.value, ts: hit.ts, fresh: hit.fresh };
}

/** 我的 merits 原始 JSON（仅内存，10 分钟） */
export async function getUserMerits(opts: { force?: boolean } = {}): Promise<Snapshot<unknown>> {
  const hit = await userMeritsCache.getOrLoad(undefined, fetchUserMerits, { force: opts.force === true });
  return { value: hit.value, ts: hit.ts, fresh: hit.fresh };
}

/** 我的钱包 + 定存（仅内存，5 分钟） */
export async function getUserMoney(opts: { force?: boolean } = {}): Promise<Snapshot<UserMoney>> {
  const hit = await userMoneyCache.getOrLoad(undefined, fetchUserMoney, { force: opts.force === true });
  return { value: hit.value, ts: hit.ts, fresh: hit.fresh };
}

/** 单只 Tornsy 日线（24h 新鲜；7 天内旧值兜底；<30 根不落盘——与 tornsy.ts 的 MIN_DAILY_BARS 同值） */
export async function getDailySeries(sym: string, opts: { force?: boolean } = {}): Promise<Snapshot<DailyBar[]>> {
  const key = String(sym ?? '').trim().toUpperCase();
  if (!key) throw new Error('股票代码为空');
  const hit = await dailyCache.getOrLoad(key, () => fetchTornsyDaily(key), { force: opts.force === true });
  return { value: hit.value, ts: hit.ts, fresh: hit.fresh };
}

export interface DailyBatchProgress {
  done: number;
  total: number;
  failed: number;
  current: string | null;
}

export interface DailyBatchResult {
  ok: string[];
  failed: string[];
  /** ok 的日线（按 sym） */
  series: Record<string, DailyBar[]>;
}

/**
 * 批量补齐日线（串行；内部 300ms 间隔由 tornsy 客户端保证）：
 * - 已命中新鲜缓存的直接算 ok（不触发网络）；
 * - 单只失败重试 1 次后记 failed；连续 5 只失败 → 判定 Tornsy 不可用，中止整批；
 * - isCancelled 返回 true 时停止后续请求（已取的照常返回）。
 */
export async function ensureDailySeries(
  syms: string[],
  onProgress?: (p: DailyBatchProgress) => void,
  opts: { force?: boolean; isCancelled?: () => boolean } = {},
): Promise<DailyBatchResult> {
  const ok: string[] = [];
  const failed: string[] = [];
  const series: Record<string, DailyBar[]> = {};
  const total = syms.length;
  let done = 0;
  let consecFail = 0;
  for (const raw of syms) {
    if (opts.isCancelled?.()) break;
    const sym = String(raw ?? '').trim().toUpperCase();
    if (!sym || ok.includes(sym) || failed.includes(sym)) continue;
    onProgress?.({ done, total, failed: failed.length, current: sym });
    try {
      const snap = await getDailySeries(sym, { force: opts.force === true });
      series[sym] = snap.value;
      ok.push(sym);
      consecFail = 0;
    } catch {
      failed.push(sym);
      consecFail++;
      if (consecFail >= 5) break;
    }
    done++;
    onProgress?.({ done, total, failed: failed.length, current: null });
  }
  return { ok, failed, series };
}

/** 依赖对象：store 只经它取数（单测可替换方法） */
export const stocksRepo = {
  getMarketSnapshot,
  getStockDetail,
  getBankRates,
  getUserStocks,
  getUserMerits,
  getUserMoney,
  getDailySeries,
  ensureDailySeries,
};
