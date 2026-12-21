// ffscouter.com 契约解析（纯函数，Node 可测；公共层共享原语）
// 被 faction-war（帮派战阅兵）与 bounty（悬赏看板战力/FF 列）共用，因此下沉到公共层：
// 域之间禁止互相 import（eslint 分层边界 B），共享原语只能放 lib/core|utils|ui。
//
// 契约对照 FF Scouter V2 脚本（torncity/scripts/online/FF Scouter V2.js）：
//   GET https://ffscouter.com/api/v1/get-stats?key=<key>&targets=<逗号分隔XID>
//   单批 ≤200 个；成功 = 数组 [{player_id, fair_fight, bs_estimate, bs_estimate_human, last_updated, source…}]；
//   错误 = {error, code, retry_after_seconds?}（code 21 = 限速）；FF 由服务端按 key 持有者计算，本地无 FF 数学。

/** 单目标战力/FF（与 faction-war 的 FfStat 同形，作为公共契约） */
export interface FfStat {
  playerId: number;
  /** fair_fight：官方按 key 持有者算的「公平战斗」分（服务端计算，本地无数学） */
  fairFight: number | null;
  /** bs_estimate：战力估算值 */
  bsEstimate: number | null;
  /** bs_estimate_human：人类可读形态（如 "2.5m"），服务端给的原样字符串 */
  bsHuman: string | null;
  /** 估算更新时刻（ms）；null = 未知 */
  lastUpdated: number | null;
  /** 服务端未收录该玩家（核心字段缺失） */
  noData: boolean;
}

/** 按单批上限切分目标 id（FF Scouter api_max_batch_size = 200 同款） */
export function chunkIds(ids: number[], size = 200): number[][] {
  const out: number[][] = [];
  for (let i = 0; i < ids.length; i += size) out.push(ids.slice(i, i + size));
  return out;
}

/** get-stats 请求 URL（纯函数，便于单测断言参数形态） */
export function buildStatsUrl(key: string, ids: number[]): string {
  return `https://ffscouter.com/api/v1/get-stats?key=${encodeURIComponent(key)}&targets=${ids.join(',')}`;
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
