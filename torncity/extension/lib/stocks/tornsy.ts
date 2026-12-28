// 股票域 · Tornsy 公开日线客户端（I/O；免费、无 key、CORS *；docs/股票/技术文档.md §3.2）
// 约束：只拉 interval=d1&limit=2000；单并发排队 + 两次调用间隔 ≥300ms；15s 超时；失败（网络/超时/5xx）重试 1 次；
//       429 → 冷却 60s（期间直接抛 rate，不打网络）；响应解析失败/不足 30 根 → parse 错误（不缓存坏数据）。
// 合规：本文件在 eslint fetch 白名单与 tests/compliance.scan.test.ts 的允许名单里（唯一新增请求面）。
import { linkedAbortSignal } from '../utils/fetch';
import { parseTornsyDaily } from './priceStats';
import type { DailyBar } from './types';

export const TORNSY_BASE = 'https://tornsy.com/api';
export const TORNSY_MIN_GAP_MS = 300;
export const TORNSY_TIMEOUT_MS = 15_000;
export const TORNSY_RATE_COOLDOWN_MS = 60_000;
export const TORNSY_RETRY_DELAY_MS = 1_000;
/** 有效日线的最少根数（低于此判 parse 错，避免把半截数据写进 24h 缓存） */
export const MIN_DAILY_BARS = 30;

export type TornsyErrorKind = 'network' | 'timeout' | 'rate' | 'http' | 'parse';

export class TornsyError extends Error {
  kind: TornsyErrorKind;
  status?: number;
  constructor(kind: TornsyErrorKind, message: string, status?: number) {
    super(message);
    this.name = 'TornsyError';
    this.kind = kind;
    this.status = status;
  }
}

/** 依赖注入点（单测用假 fetch / 假时钟 / 假 sleep；生产即真实实现） */
export const tornsyDeps = {
  fetch: (input: string, init?: RequestInit): Promise<Response> => fetch(input, init),
  now: (): number => Date.now(),
  sleep: (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms)),
};

/** 串行队列（模块级）：整个上下文同一时刻只有一条 Tornsy 请求在飞 */
let queue: Promise<unknown> = Promise.resolve();
let lastCallAt = 0;
let rateUntil = 0;

/** 单测重置队列/节流状态 */
export function _resetTornsyClient(): void {
  queue = Promise.resolve();
  lastCallAt = 0;
  rateUntil = 0;
}

function enqueue<T>(task: () => Promise<T>): Promise<T> {
  const run = queue.then(task, task);
  queue = run.then(() => undefined, () => undefined);
  return run;
}

function parseDaily(json: unknown): DailyBar[] {
  let bars: DailyBar[];
  try {
    bars = parseTornsyDaily(json);
  } catch {
    throw new TornsyError('parse', 'Tornsy 响应结构异常');
  }
  if (bars.length < MIN_DAILY_BARS) throw new TornsyError('parse', `Tornsy 日线不足 ${MIN_DAILY_BARS} 根（${bars.length}）`);
  return bars;
}

async function requestOnce(sym: string): Promise<DailyBar[]> {
  const url = `${TORNSY_BASE}/${encodeURIComponent(sym)}?interval=d1&limit=2000`;
  const linked = linkedAbortSignal(TORNSY_TIMEOUT_MS);
  try {
    const res = await tornsyDeps.fetch(url, {
      method: 'GET',
      headers: { Accept: 'application/json' },
      signal: linked.signal,
      credentials: 'omit',
    });
    if (res.status === 429) {
      rateUntil = Math.max(rateUntil, tornsyDeps.now() + TORNSY_RATE_COOLDOWN_MS);
      throw new TornsyError('rate', 'Tornsy 限速（429），稍后重试', 429);
    }
    if (!res.ok) throw new TornsyError('http', `Tornsy HTTP ${res.status}`, res.status);
    let json: unknown;
    try {
      json = await res.json();
    } catch {
      throw new TornsyError('parse', 'Tornsy 响应不是 JSON');
    }
    return parseDaily(json);
  } catch (e) {
    if (e instanceof TornsyError) throw e;
    const name = (e as { name?: string } | null)?.name;
    if (name === 'AbortError') throw new TornsyError('timeout', 'Tornsy 请求超时');
    throw new TornsyError('network', 'Tornsy 网络错误');
  } finally {
    linked.clear();
  }
}

function isRetryable(e: unknown): boolean {
  if (!(e instanceof TornsyError)) return false;
  if (e.kind === 'network' || e.kind === 'timeout') return true;
  return e.kind === 'http' && (e.status ?? 0) >= 500;
}

async function runRequest(sym: string): Promise<DailyBar[]> {
  if (tornsyDeps.now() < rateUntil) throw new TornsyError('rate', 'Tornsy 限速冷却中', 429);
  const gap = lastCallAt + TORNSY_MIN_GAP_MS - tornsyDeps.now();
  if (gap > 0) await tornsyDeps.sleep(gap);
  lastCallAt = tornsyDeps.now();
  try {
    return await requestOnce(sym);
  } catch (e) {
    if (!isRetryable(e)) throw e;
    await tornsyDeps.sleep(TORNSY_RETRY_DELAY_MS);
    lastCallAt = tornsyDeps.now();
    return await requestOnce(sym);
  }
}

/** 拉单只股票的日线（2000 行 ≈ 5.5 年） */
export function fetchTornsyDaily(sym: string): Promise<DailyBar[]> {
  const s = String(sym ?? '').trim().toUpperCase();
  if (!s) return Promise.reject(new TornsyError('parse', '股票代码为空'));
  return enqueue(() => runRequest(s));
}
