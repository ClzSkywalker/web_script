// NPC Loot 域 · 官方降级状态客户端（I/O；仅 LZPT 失败 / 手动校验时调用；docs/npc-loot/技术文档.md §3.2）
// 走既有 lib/core/api.ts 的 API.v2（限速 + key 注入 + 错误分类）；逐只串行，每轮 ≤ MAX_OFFICIAL_NPCS 只；遇限速 / key 错误中止剩余。
import { API, ApiError } from '../core/api';
import { parseOfficialBasic } from './model';
import { MAX_OFFICIAL_NPCS, POLL_OFFICIAL_MS } from './types';
import type { OfficialNpc } from './types';

/** 两轮官方降级 / 校验之间的最小间隔（与轮询一致 30s） */
export const OFFICIAL_MIN_GAP_MS = POLL_OFFICIAL_MS;

export interface OfficialBatchResult {
  rows: Record<number, OfficialNpc | null>;
  errors: string[];
  aborted: boolean;
}

function errText(e: unknown): string {
  if (e instanceof ApiError) return e.message;
  return (e as Error)?.message ?? String(e);
}

export function shouldAbort(e: unknown): boolean {
  if (!(e instanceof ApiError)) return false;
  // 同一端点 / 同一网络条件下逐只重试无意义：限速 / key / 网络 / HTTP 失败都中止本轮剩余
  return e.kind === 'RATE' || e.kind === 'BAD_KEY' || e.kind === 'NO_ACCESS' || e.kind === 'NO_KEY'
    || e.kind === 'NETWORK' || e.kind === 'HTTP';
}

/** 单只 NPC 的官方状态（Public key 即可） */
export async function fetchOfficialNpc(id: number): Promise<OfficialNpc> {
  const j = await API.v2(`/user/${encodeURIComponent(String(id))}/basic`);
  const parsed = parseOfficialBasic(j, id);
  if (!parsed) throw new Error(`官方状态 #${id} 响应为空`);
  return parsed;
}

/** 官方降级批量查询：逐只串行；单只失败记 null 继续；限速 / key 错中止剩余；isCancelled 用于 store 停止时提前退出 */
export async function fetchOfficialBatch(ids: number[], isCancelled?: () => boolean): Promise<OfficialBatchResult> {
  const rows: Record<number, OfficialNpc | null> = {};
  const errors: string[] = [];
  let aborted = false;
  // 每轮最多 MAX_OFFICIAL_NPCS 只（需求 §5.4）——注释写「≤6」就得真的封顶
  for (const raw of ids.slice(0, MAX_OFFICIAL_NPCS)) {
    const id = Math.floor(Number(raw));
    if (!Number.isFinite(id) || id <= 0) continue;
    if (isCancelled?.()) break;
    if (rows[id] !== undefined) continue;
    try {
      rows[id] = await fetchOfficialNpc(id);
    } catch (e) {
      rows[id] = null;
      const msg = errText(e);
      if (!errors.includes(msg)) errors.push(msg);
      if (shouldAbort(e)) {
        aborted = true;
        break;
      }
    }
  }
  return { rows, errors, aborted };
}
