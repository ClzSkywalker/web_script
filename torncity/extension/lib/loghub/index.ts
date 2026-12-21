// 日志公共编排域（L1，docs/common/日志公共模块-技术方案.md）：
// 「何时抓、抓哪段、抓完通知谁」的唯一决策层。上层业务（economy / overview / 未来模块）只调这里，
// 不再各自编排——2026-12-07 总仪表盘闸门漏实现事故的根治就是这一层。
// 边界（方案 §7）：L0 = lib/economy/collect + coverage（引擎）不动；解析规则 / 估值是经济口径业务层，
// 不下沉到本模块——这里只管「原始日志行的通道」。
// 环境无关：SW / 扩展页 / Node 单测通吃（无 Vue / Pinia 依赖；状态 = 模块级字段 + 订阅者集合，
// 页面需要响应式时自行把 getLogHubStatus() 接进各自的 ref，目前无此需求）。
import { ensureLogs, readCoverage, readLogs, type EnsureResult } from '../economy/collect';
import { coverageGaps } from '../economy/coverage';
import { getSetting, setSetting } from '../core/db';
import { API } from '../core/api';
import { logger } from '../core/log';
import { LOGHUB_POLICY } from './policy';
import type { RawLogEntry } from '../economy/types';

const log = logger('loghub');

const POKE_AT_KEY = 'loghub:pokeAt';
const POKE_PAGES_KEY = 'loghub:pokePages';

export type LogHubReason = 'page' | 'manual' | 'background';

export interface LogHubStatus {
  /** 当前是否有翻页在跑 */
  syncing: boolean;
  /** 当轮进度（与 economy.syncInfo 同口径） */
  pages: number;
  fetched: number;
  lastError: string | null;
  /** 日志覆盖末端（秒，新鲜度主口径 = max(覆盖段末, ≤now)）；null = 从未抓过 */
  coveredTo: number | null;
  /** 最近一轮成功补采时刻（ms） */
  lastSyncAt: number | null;
}

export interface LogUpdatedInfo {
  from: number;
  to: number;
  fetched: number;
  reason: LogHubReason;
}

const status: LogHubStatus = {
  syncing: false, pages: 0, fetched: 0, lastError: null, coveredTo: null, lastSyncAt: null,
};

const listeners = new Set<(info: LogUpdatedInfo) => void>();

// 串行队列：任意触发源（页面 poke / 顶栏 ⟳ / 后台闹钟 / 经济页区间）的抓取都过这一条链，
// 天然互斥——不需要 Web Lock（同上下文内串行即可；跨上下文由 core/api 的共享窗口限速兜底）。
let chain: Promise<unknown> = Promise.resolve();
function enqueue<T>(job: () => Promise<T>): Promise<T> {
  const run = chain.then(job, job);
  chain = run.catch(() => undefined);   // 链不吃错：上一个失败不影响下一个照跑
  return run;
}

// 同区间并发合并（单飞）：poke 与 ⟳ 同帧触发、经济页切区间连点等场景只发一轮。
let pendingKey: string | null = null;
let pendingPromise: Promise<EnsureResult> | null = null;

/** 订阅日志更新：saveLogs 有新增行后广播（跨页面联动：谁抓到新日志，开着的页面都能重算） */
export function onLogUpdated(cb: (info: LogUpdatedInfo) => void): () => void {
  listeners.add(cb);
  return () => listeners.delete(cb);
}

function broadcast(info: LogUpdatedInfo): void {
  for (const cb of [...listeners]) {
    try { cb(info); } catch (e) { log.warn('onLogUpdated 订阅者异常:', (e as Error).message); }
  }
}

/** 当日 UTC 窗口 [from, to]（秒；D3：主口径不变） */
export function dayWindow(now = Date.now()): { from: number; to: number } {
  return {
    from: Math.floor(new Date(now).setUTCHours(0, 0, 0, 0) / 1000),
    to: Math.floor(now / 1000),
  };
}

/** 新鲜度（D4）：覆盖末端距现在超过阈值 = 账本可能断档 */
export function isStale(now = Date.now()): boolean {
  if (status.coveredTo == null) return true;
  return now / 1000 - status.coveredTo > LOGHUB_POLICY.STALE_HINT_MS / 1000;
}

export function getLogHubStatus(): LogHubStatus {
  return { ...status };
}

/** 覆盖末端刷新（新鲜度主口径）：max(覆盖段末, ≤now) */
async function refreshCoveredTo(): Promise<void> {
  try {
    const cov = await readCoverage();
    const nowSec = Math.floor(Date.now() / 1000);
    const maxTo = cov.reduce((m, s) => Math.max(m, s.to), 0);
    status.coveredTo = maxTo > 0 ? Math.min(maxTo, nowSec) : null;
  } catch { /* 覆盖表读不到不阻塞主流程 */ }
}

/** 统一读取：上层直接拿 RawLogEntry，StoredLogRow / DB 映射样板收在这里 */
export async function readRange(from: number, to: number): Promise<RawLogEntry[]> {
  const rows = await readLogs(from, to);
  return rows.map((r) => ({
    id: r.id,
    timestamp: r.ts,
    details: { id: r.typeId ?? 0, title: r.title, category: r.category },
    data: r.data,
    params: r.params,
  }));
}

export interface EnsureOpts {
  reason?: LogHubReason;
  /** true = 忽略覆盖表整段重抓（经济页「重抓区间」用） */
  force?: boolean;
  maxPages?: number;
  /** 协作式取消（页边界生效，经济页切区间取消上一轮沿用） */
  signal?: AbortSignal;
  onProgress?: (info: { pages: number; fetched: number }) => void;
}

/**
 * 统一抓取入口：coverage 增量 + 跨调用单飞合并（同区间并发只发一轮）+ 串行互斥。
 * 全部触发源（poke / ⟳ / 后台闹钟 / 经济页）都从这里走，保证 coverage 与事件广播只有一份语义。
 */
export function ensureRange(from: number, to: number, opts: EnsureOpts = {}): Promise<EnsureResult> {
  const reason = opts.reason ?? 'page';
  const key = `${from}:${to}:${opts.force ? 1 : 0}`;
  if (pendingKey === key && pendingPromise) return pendingPromise;

  const run = enqueue(async () => {
    status.syncing = true;
    status.pages = 0;
    status.fetched = 0;
    status.lastError = null;
    try {
      const r = await ensureLogs(from, to, {
        force: opts.force,
        maxPages: opts.maxPages,
        signal: opts.signal,
        onProgress: (info) => {
          status.pages = info.pages;
          status.fetched = info.fetched;
          opts.onProgress?.(info);
        },
      });
      status.lastSyncAt = Date.now();
      await refreshCoveredTo();
      // 只按「真正新增」广播：抓取带重叠余量后每轮都会重抓几行旧日志，用 fetched 会让页面每 5 分钟白重算一次
      if (r.saved > 0) broadcast({ from, to, fetched: r.saved, reason });
      return r;
    } catch (e) {
      status.lastError = (e as Error).message;
      throw e;
    } finally {
      status.syncing = false;
    }
  }).finally(() => {
    if (pendingKey === key) { pendingKey = null; pendingPromise = null; }
  });

  pendingKey = key;
  pendingPromise = run;
  return run;
}

/** 最常用便捷封装：当日 UTC 窗口补采（背景闹钟 / poke / ⟳ 同款语义） */
export function ensureDay(opts: EnsureOpts = {}): Promise<EnsureResult> {
  const { from, to } = dayWindow();
  return ensureRange(from, to, opts);
}

/** 统一刷新入口（顶栏 ⟳ 语义）：补当日缺口 + 广播；无节流，同区间并发由单飞合并 */
export function refresh(reason: LogHubReason = 'manual'): Promise<EnsureResult> {
  return ensureDay({ reason });
}

/**
 * 轻触发（开页用）：ensureDay 但有 10 分钟节流（D2）+ 日累计页数软预算（防覆盖表异常时无限翻页）。
 * 节流在补采完成后才落盘——失败场景不会把 10 分钟内的重试全部挡死，但也只放行每轮导航一次。
 * 返回 null = 节流内跳过。
 */
export async function poke(): Promise<EnsureResult | null> {
  try {
    const last = await getSetting<number>(POKE_AT_KEY);
    if (last && Date.now() - last < LOGHUB_POLICY.POKE_THROTTLE_MS) return null;
  } catch { /* 读不到节流戳 = 没节流过 */ }

  const { from, to } = dayWindow();
  const gaps = await coverageGapsAsync(from, to);
  if (!gaps.length) {
    // 无缺口仍落节流戳：开页零请求是这个模块的第一目标，别让无缺口的 poke 反复打 API 探测
    await markPoke();
    return null;
  }

  const budget = await pokeBudgetOk();
  if (!budget.ok) {
    status.lastError = budget.message ?? null;
    log.warn('poke 超日累计页数预算，跳过补采（请到经济收益页检查覆盖表）');
    return null;
  }

  try {
    const r = await ensureRange(from, to, { reason: 'page' });
    await markPoke(r.pages);
    return r;
  } catch (e) {
    await markPoke();               // 失败也落节流戳：导航级触发不该逐页重试轰炸
    throw e;
  }
}

/** 覆盖表缺口的轻量探测（不抓取；无缺口 = 开页 0 请求） */
async function coverageGapsAsync(from: number, to: number) {
  try {
    const cov = await readCoverage();
    return coverageGaps(cov, { from, to });
  } catch { return [{ from, to }]; }   // 覆盖表异常 = 当作有缺口，交给 ensureLogs 走正常流程
}

/** poke 日累计页数预算（settings 记 {day, pages}，UTC 日切） */
async function pokeBudgetOk(): Promise<{ ok: boolean; message?: string }> {
  try {
    const rec = await getSetting<{ day: string; pages: number }>(POKE_PAGES_KEY);
    const day = new Date().toISOString().slice(0, 10);
    if (rec && rec.day === day && rec.pages >= LOGHUB_POLICY.POKE_MAX_PAGES_PER_DAY) {
      return { ok: false, message: `poke 日累计补采已达上限（${LOGHUB_POLICY.POKE_MAX_PAGES_PER_DAY} 页），请到经济收益页检查覆盖表` };
    }
  } catch { /* 无记录 = 没超 */ }
  return { ok: true };
}

async function markPoke(pages = 0): Promise<void> {
  try {
    await setSetting(POKE_AT_KEY, Date.now());
    if (pages > 0) {
      const day = new Date().toISOString().slice(0, 10);
      const rec = await getSetting<{ day: string; pages: number }>(POKE_PAGES_KEY).catch(() => null);
      const prev = rec && rec.day === day ? rec.pages : 0;
      await setSetting(POKE_PAGES_KEY, { day, pages: prev + pages });
    }
  } catch { /* 节流戳写不进 = 退化为无节流，不阻塞 */ }
}

/** 后台闹钟 / 服务方快捷探测：当前上下文是否具备抓取条件（无 key 时调用方静默跳过） */
export async function canSync(): Promise<boolean> {
  try { return !!(await API.getKey()); } catch { return false; }
}

/** 测试隔离：清模块级状态（DB/settings 不清，调用方自管） */
export function __resetLogHubForTests(): void {
  listeners.clear();
  chain = Promise.resolve();
  pendingKey = null;
  pendingPromise = null;
  status.syncing = false; status.pages = 0; status.fetched = 0;
  status.lastError = null; status.coveredTo = null; status.lastSyncAt = null;
}
