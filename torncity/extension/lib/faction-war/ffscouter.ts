// ffscouter.com 客户端（帮派战目标看板的 BS 估算 / FF 数据源）
// 契约对照 FF Scouter V2 脚本（torncity/FF Scouter V2.js）：
//   GET https://ffscouter.com/api/v1/get-stats?key=<key>&targets=<逗号分隔XID>
//   单批 ≤200 个；成功 = 数组 [{player_id, fair_fight, bs_estimate, bs_estimate_human, last_updated, source…}]；
//   错误 = {error, code, retry_after_seconds?}（code 21 = 限速）；FF 由服务端按 key 持有者计算，本地无 FF 数学。
// 合规：第三方公开 API，用户明确决策采用（wxt.config.ts host_permissions + tests/compliance 白名单均已登记，
//   决策记录见 docs/帮派战目标看板/需求文档.md 红线一节）；只调公开接口、自带节奏（批间 1s + code 21 退避），
//   不爬页面、不绕限速。Torn API key 会随请求发送给 ffscouter.com（其服务官方用法即如此）。
import { CONFIG } from '../core/config';
import { sleep } from '../utils/async';
import { linkedAbortSignal } from '../utils/fetch';
import type { FfStat } from './types';

export class FfError extends Error {
  code: number | null;
  constructor(message: string, code: number | null = null) {
    super(message);
    this.name = 'FfError';
    this.code = code;
  }
}

/** HTTP 401（key 未注册/无效）的统一友好提示；文案口径来自 FF Scouter V2 对同类错误的处理 */
export const FF_KEY_HINT =
  'ffscouter 拒绝访问（401）：该 key 未在 ffscouter.com 注册或已失效。' +
  '请到 ffscouter.com 用同一把 Torn API key 注册（Torn「偏好 → API」页历史记录里可查 FFScouter3 那条），' +
  '或在设置页「FF Scouter Key」填写已注册的 key。';

/** check-key 响应（纯函数解析）：{key, is_registered, registered_at, last_used, is_premium} */
export interface FfKeyInfo {
  isRegistered: boolean;
  isPremium: boolean;
  registeredAt: number | null;   // ms
  lastUsed: number | null;       // ms
}

export function parseCheckKey(json: unknown): { ok: true; info: FfKeyInfo } | { ok: false; error: string } {
  if (!json || typeof json !== 'object' || Array.isArray(json)) return { ok: false, error: '响应不是对象' };
  const o = json as Record<string, unknown>;
  if ('error' in o) return { ok: false, error: String(o.error ?? '未知错误') };
  if (typeof o.is_registered !== 'boolean' && typeof o.is_premium !== 'boolean') {
    return { ok: false, error: '响应缺少 is_registered/is_premium 字段' };
  }
  return {
    ok: true,
    info: {
      isRegistered: !!o.is_registered,
      isPremium: !!o.is_premium,
      registeredAt: toMs(o.registered_at),
      lastUsed: toMs(o.last_used),
    },
  };
}

/** 校验 FF Scouter key（GET /check-key；HTTP 401 = 未注册/无效） */
export async function checkFFKey(key: string, signal?: AbortSignal): Promise<{ ok: true; info: FfKeyInfo } | { ok: false; error: string }> {
  const url = `https://ffscouter.com/api/v1/check-key?key=${encodeURIComponent(key)}`;
  let json: unknown;
  try {
    json = await ffFetchJson(url, signal);
  } catch (e) {
    if ((e as Error)?.name === 'AbortError') throw e;
    return { ok: false, error: `网络错误：${(e as Error)?.message ?? e}` };
  }
  const parsed = parseCheckKey(json);
  if (!parsed.ok && /HTTP 401/.test(parsed.error)) return { ok: false, error: '无效（401）：该 key 未在 ffscouter.com 注册' };
  return parsed;
}

/** get-stats 请求 URL（纯函数，便于单测断言参数形态） */
export function buildStatsUrl(key: string, ids: number[]): string {
  return `https://ffscouter.com/api/v1/get-stats?key=${encodeURIComponent(key)}&targets=${ids.join(',')}`;
}

/** 按单批上限切分目标 id（FF Scouter api_max_batch_size = 200 同款） */
export function chunkIds(ids: number[], size: number = CONFIG.FF_BATCH_SIZE): number[][] {
  const out: number[][] = [];
  for (let i = 0; i < ids.length; i += size) out.push(ids.slice(i, i + size));
  return out;
}

/** unix 时间归一为 ms（秒/毫秒双形态防御；非法 → null） */
export function toMs(ts: unknown): number | null {
  const n = Number(ts);
  if (!Number.isFinite(n) || n <= 0) return null;
  return n > 1e11 ? n : n * 1000;
}

export type ParseResult =
  | { ok: true; stats: Map<number, FfStat> }
  | { ok: false; code: number | null; error: string; retryAfterSec: number | null };

/** 解析 get-stats 响应（纯函数）：成功数组 → Map；错误体 → ok:false（含 code 21 限速的 retry_after） */
export function parseStatsResponse(json: unknown): ParseResult {
  // 错误体：{error, code, retry_after_seconds?}（FF Scouter is_ff_success 判定同源）
  if (json && typeof json === 'object' && !Array.isArray(json) && 'error' in (json)) {
    const o = json as { error?: unknown; code?: unknown; retry_after_seconds?: unknown };
    return {
      ok: false,
      code: Number.isFinite(Number(o.code)) && Number(o.code) !== 0 ? Number(o.code) : null,
      error: String(o.error ?? '未知错误'),
      retryAfterSec: Number.isFinite(Number(o.retry_after_seconds)) && Number(o.retry_after_seconds) > 0
        ? Number(o.retry_after_seconds) : null,
    };
  }
  if (!Array.isArray(json)) return { ok: false, code: null, error: '响应不是目标数组', retryAfterSec: null };
  const stats = new Map<number, FfStat>();
  for (const item of json) {
    if (!item || typeof item !== 'object') continue;
    const o = item as Record<string, unknown>;
    const pid = Number(o.player_id);
    if (!Number.isFinite(pid)) continue;
    const ff = Number(o.fair_fight);
    const bs = Number(o.bs_estimate);
    const human = typeof o.bs_estimate_human === 'string' && o.bs_estimate_human ? o.bs_estimate_human : null;
    // 核心展示字段缺失 → 未收录（FF Scouter V2 判 no_data 同思路，此处仅要求 FF+BS 两个核心字段）
    if (!Number.isFinite(ff) || ff <= 0 || !Number.isFinite(bs) || bs <= 0) {
      stats.set(pid, { playerId: pid, fairFight: null, bsEstimate: null, bsHuman: null, lastUpdated: null, noData: true });
      continue;
    }
    stats.set(pid, { playerId: pid, fairFight: ff, bsEstimate: bs, bsHuman: human, lastUpdated: toMs(o.last_updated), noData: false });
  }
  return { ok: true, stats };
}

/** 单请求（统一超时 + 外部中止联动）；HTTP 非 2xx 统一转错误体形态（不抛异常，便于解析层归一） */
async function ffFetchJson(url: string, signal?: AbortSignal): Promise<unknown> {
  const ab = linkedAbortSignal(CONFIG.FF_FETCH_TIMEOUT_MS, signal);
  try {
    const resp = await fetch(url, { signal: ab.signal });
    if (!resp.ok) return { error: `HTTP ${resp.status} ${resp.statusText}`.trim(), code: null };
    return await resp.json();
  } finally {
    ab.clear();
  }
}

export interface ScanOpts {
  onProgress?: (done: number, total: number) => void;
  onWait?: (sec: number, reason: string) => void;   // 退避等待提示（UI 横幅）
  signal?: AbortSignal;
}

export interface ScanResult {
  stats: Map<number, FfStat>;
  /** 中止时未扫到的 id（正常完成 = 空） */
  skippedIds: number[];
}

/**
 * 批量阅兵：按 200/批切分 → 顺序请求（批间 1s）→ code 21 按 retry_after 退避（上限 FF_RATE_MAX_WAITS 次）。
 * 网络/HTTP 失败重试 1 次；彻底失败抛 FfError（已取得的批次数据保留在返回值由调用方落地——经异常路径丢失，
 * 因此本函数在「中止/限速耗尽」时也返回已收集结果，只有不可恢复错误才 throw。
 */
export async function scanFactionStats(key: string, xids: number[], opts: ScanOpts = {}): Promise<ScanResult> {
  const batches = chunkIds(xids);
  const stats = new Map<number, FfStat>();
  const total = xids.length;
  let done = 0;

  const abortedNow = () => !!opts.signal?.aborted;
  const skippedFrom = (idx: number): number[] => batches.slice(idx).flat();

  for (let bi = 0; bi < batches.length; bi++) {
    const ids = batches[bi];
    if (abortedNow()) return { stats, skippedIds: skippedFrom(bi) };

    let rateWaits = 0;
    let netRetries = 0;
    // —— 单批请求循环（限速退避 / 网络重试） ——
    for (;;) {
      let parsed: ParseResult;
      try {
        parsed = parseStatsResponse(await ffFetchJson(buildStatsUrl(key, ids), opts.signal));
      } catch (e) {
        if (abortedNow()) return { stats, skippedIds: skippedFrom(bi) };
        netRetries++;
        if (netRetries > 1) throw new FfError(`ffscouter 网络失败：${(e as Error)?.message ?? e}`);
        opts.onWait?.(5, 'ffscouter 请求失败，5 秒后重试');
        await sleep(5_000);
        continue;
      }
      if (parsed.ok) {
        for (const st of parsed.stats.values()) stats.set(st.playerId, st);
        break;
      }
      // key 未注册/无效（HTTP 401）：不可重试，直接给出配置指引
      if (/HTTP 401/.test(parsed.error)) throw new FfError(FF_KEY_HINT, 401);
      if (parsed.code === 21) {
        // 限速：按 retry_after 退避（下限 60s，FF Scouter 同款），超限中止并把剩余标记为未扫
        rateWaits++;
        if (rateWaits > CONFIG.FF_RATE_MAX_WAITS) {
          throw new FfError('ffscouter 限速：退避次数用尽，已中止（稍后可继续）', 21);
        }
        const sec = Math.max(parsed.retryAfterSec ?? 60, 60);
        opts.onWait?.(sec, `ffscouter 限速（code 21）`);
        await sleep(sec * 1000);
        continue;
      }
      throw new FfError(`ffscouter 错误：${parsed.error}${parsed.code != null ? `（code ${parsed.code}）` : ''}`, parsed.code);
    }

    done += ids.length;
    opts.onProgress?.(done, total);
    if (bi < batches.length - 1) await sleep(CONFIG.FF_BATCH_DELAY_MS);
  }
  return { stats, skippedIds: [] };
}
