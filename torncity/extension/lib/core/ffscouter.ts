// ffscouter.com 客户端（战力估算 bs / FF 数据源；公共层，帮派战与悬赏看板共用）
// 契约见 lib/utils/ffstats.ts（解析）与本文件（请求）。
// 合规：第三方公开只读 API，用户明确决策采用（wxt.config.ts host_permissions 已登记 ffscouter.com；
//   tests/compliance.scan.test.ts 的请求面白名单已含本文件）。只调公开接口，不爬页面、不绕限速。
//   Torn API key 会随请求发送给 ffscouter.com（其官方用法即如此）。
import { CONFIG } from './config';
import { storageGetFFKey } from './ffKey';
import { buildStatsUrl, chunkIds, parseStatsResponse, type FfStat } from '../utils/ffstats';
import { sleep } from '../utils/async';

export const FF_KEY_HINT =
  'ffscouter 拒绝访问（401）：该 key 未在 ffscouter.com 注册或已失效。'
  + '请到 ffscouter.com 用同一把 Torn API key 注册，或在设置页「FF Scouter Key」填写已注册的 key。';

/** 实际使用的 key：独立 FF key 优先，留空回退主 key（两者皆无 → null） */
async function resolveKey(mainKey: string | null): Promise<string | null> {
  const ff = await storageGetFFKey();
  return ff || mainKey || null;
}

export interface FfFetchResult {
  stats: Map<number, FfStat>;
  /** 失败原因（成功 = null）；调用方降级为「未收录」展示，不抛异常 */
  error: string | null;
}

/**
 * 批量取战力 / FF（单批上限 200，按 200/批顺序取，批间留 1s 节奏）。
 * 失败不抛：返回已取到的部分 + 原因，展示层降级为「—/未收录」。
 * 注意：多批时中途失败会返回部分结果 + error（调用方只在 error 为 null 时把缺失 id 记为「未收录」）。
 */
export async function fetchFfStats(ids: number[], mainKey: string | null): Promise<FfFetchResult> {
  const stats = new Map<number, FfStat>();
  if (!ids.length) return { stats, error: null };
  const key = await resolveKey(mainKey);
  if (!key) return { stats, error: '未配置 API key' };

  const batches = chunkIds([...new Set(ids)], CONFIG.FF_BATCH_SIZE);
  for (let i = 0; i < batches.length; i++) {
    const ab = new AbortController();
    const timer = setTimeout(() => ab.abort(), CONFIG.FF_FETCH_TIMEOUT_MS);
    try {
      const resp = await fetch(buildStatsUrl(key, batches[i]), { signal: ab.signal });
      const json: unknown = await resp.json();
      const parsed = parseStatsResponse(json);
      if (!parsed.ok) {
        return { stats, error: /HTTP 401/.test(parsed.error) ? FF_KEY_HINT : parsed.error };
      }
      for (const [pid, st] of parsed.stats) stats.set(pid, st);
    } catch (e) {
      return { stats, error: (e as Error)?.name === 'AbortError' ? 'ffscouter 请求超时' : ((e as Error)?.message ?? String(e)) };
    } finally {
      clearTimeout(timer);
    }
    if (i < batches.length - 1) await sleep(CONFIG.FF_BATCH_DELAY_MS);
  }
  return { stats, error: null };
}
