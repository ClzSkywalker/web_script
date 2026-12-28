// NPC Loot 域 · LZPT 公开排期客户端（I/O；无 key、CORS *；docs/npc-loot/技术文档.md §3.1）
// 约束：GET https://api.lzpt.io/loot；8s 超时；network/5xx 重试 1 次（间隔 800ms），超时不重试（避免挂起等 2×超时）；
//       credentials:'omit' 不带任何凭据；parse 失败不重试、不返回半截数据；
//       限速约束：串行队列 + 两次请求至少隔 1s + 429 冷却 60s（LZPT 是免费社区服务，别打太密）。
// 合规：本文件在 eslint fetch 白名单与 tests/compliance.scan.test.ts 的允许名单里（唯一新增请求面）。
import { linkedAbortSignal } from '../utils/fetch';
import { LzptParseError, parseLzptLoot } from './model';
import type { LzptLoot } from './types';

export const LZPT_URL = 'https://api.lzpt.io/loot';
export const LZPT_TIMEOUT_MS = 8_000;
export const LZPT_RETRY_DELAY_MS = 800;
/** 两次请求之间的最小间隔（ms）：LZPT 是免费社区服务，别打太密 */
export const LZPT_MIN_GAP_MS = 1_000;
/** 429 冷却（ms）：被限速后先歇一会儿，期间直接拒绝新请求 */
export const LZPT_RATE_COOLDOWN_MS = 60_000;

export type LzptErrorKind = 'network' | 'timeout' | 'http' | 'parse' | 'rate';

export class LzptError extends Error {
  kind: LzptErrorKind;
  status?: number;
  constructor(kind: LzptErrorKind, message: string, status?: number) {
    super(message);
    this.name = 'LzptError';
    this.kind = kind;
    this.status = status;
  }
}

/** 依赖注入点（单测用假 fetch / 假 sleep / 假时钟；生产即真实实现） */
export const lzptDeps = {
  fetch: (input: string, init?: RequestInit): Promise<Response> => fetch(input, init),
  sleep: (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms)),
  now: (): number => Date.now(),
};

/** 单飞：并发调用复用同一请求（同一时刻只有一条 LZPT 请求在飞） */
let inflight: Promise<LzptLoot> | null = null;
/** 最近一次请求时刻（ms）：两次请求之间至少隔 LZPT_MIN_GAP_MS */
let lastCallAt = 0;
/** 429 冷却截止时刻（ms） */
let rateUntil = 0;

/** 单测重置单飞 / 节流状态 */
export function _resetLzptClient(): void {
  inflight = null;
  lastCallAt = 0;
  rateUntil = 0;
}

async function requestOnce(): Promise<LzptLoot> {
  const linked = linkedAbortSignal(LZPT_TIMEOUT_MS);
  try {
    const res = await lzptDeps.fetch(LZPT_URL, {
      method: 'GET',
      headers: { Accept: 'application/json' },
      cache: 'no-store',
      credentials: 'omit',
      signal: linked.signal,
    });
    if (res.status === 429) {
      rateUntil = Math.max(rateUntil, lzptDeps.now() + LZPT_RATE_COOLDOWN_MS);
      throw new LzptError('rate', 'LZPT 限速（429），稍后重试', 429);
    }
    if (!res.ok) throw new LzptError('http', `LZPT HTTP ${res.status}`, res.status);
    let json: unknown;
    try {
      json = await res.json();
    } catch {
      throw new LzptError('parse', 'LZPT 响应不是 JSON');
    }
    try {
      return parseLzptLoot(json);
    } catch (e) {
      throw new LzptError('parse', e instanceof LzptParseError ? e.message : 'LZPT 响应结构异常');
    }
  } catch (e) {
    if (e instanceof LzptError) throw e;
    const name = (e as { name?: string } | null)?.name;
    if (name === 'AbortError') throw new LzptError('timeout', 'LZPT 请求超时');
    throw new LzptError('network', 'LZPT 网络错误');
  } finally {
    linked.clear();
  }
}

function isRetryable(e: unknown): boolean {
  if (!(e instanceof LzptError)) return false;
  if (e.kind === 'network') return true;
  if (e.kind === 'http') return (e.status ?? 0) >= 500;
  return false; // timeout / rate：不再叠一次 8s；交给 store 退避与官方降级
}

async function run(): Promise<LzptLoot> {
  // 限速冷却中：直接拒绝，不打网络（交给 store 的退避节奏）
  if (lzptDeps.now() < rateUntil) throw new LzptError('rate', 'LZPT 限速冷却中', 429);
  // 最小间隔：两次请求之间至少隔 LZPT_MIN_GAP_MS
  const gap = lastCallAt + LZPT_MIN_GAP_MS - lzptDeps.now();
  if (gap > 0) await lzptDeps.sleep(gap);
  lastCallAt = lzptDeps.now();
  try {
    return await requestOnce();
  } catch (e) {
    if (!isRetryable(e)) throw e;
    await lzptDeps.sleep(LZPT_RETRY_DELAY_MS);
    lastCallAt = lzptDeps.now();
    return await requestOnce();
  }
}

/** 拉取当前 LZPT 排期与 NPC 数据（单飞 + 串行 + 最小间隔 / 429 冷却） */
export function fetchLzptLoot(): Promise<LzptLoot> {
  if (!inflight) {
    inflight = run().finally(() => { inflight = null; });
  }
  return inflight;
}

/** 面向错误提示 / 诊断的简短中文 */
export function lzptErrorText(e: unknown): string {
  if (e instanceof LzptError) {
    if (e.kind === 'timeout') return 'LZPT 请求超时';
  if (e.kind === 'rate') return 'LZPT 限速，稍后重试';
    if (e.kind === 'http') return `LZPT HTTP ${e.status ?? '?'}`;
    if (e.kind === 'parse') return 'LZPT 响应结构异常';
    return 'LZPT 网络错误';
  }
  return (e as Error)?.message ?? String(e);
}
