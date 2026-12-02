// 监视域 · 状态转移 → 记录（纯函数）
// 规则是「状态条件」：某维度的值变成你勾选的值时，才产生一条记录（并通知）。
// 三条不变量：首拍只作基线；上一拍值未知（unknown）不当作转移；值没变不出声。
import type { WatchEventType, WatchRules, WatchSnapshot } from './types';
import { statesOf, valueLabel, watchedOf, type Dim } from './states';

export interface EventDraft {
  type: WatchEventType;
  occurredAt: number | null;
  data: Record<string, unknown>;
}

const DIMS: Dim[] = ['bounty', 'state', 'loc', 'online', 'bazaar'];

/**
 * 事件发生时刻：能从官方数据推出来的就用它，推不出来就是「这一拍发现的时刻」。
 * - 摆摊：服务端快照时刻（`bazaar_timestamp`）就是开关状态的时刻
 * - 状态恢复 OK：**上一拍**记下的 `until` 是上一状态的结束时刻，也正是恢复时刻
 *   （写成 `next.until` 会把「出狱时刻」当发生时刻，而 next 是 Okay 时它就是 0）
 */
function occurredAtOf(prev: WatchSnapshot, next: WatchSnapshot, dim: Dim, value: string, nowMs: number): number {
  if (dim === 'bazaar' && next.bazaar?.ts) return next.bazaar.ts * 1000;
  if (dim === 'state' && value === 'okay' && prev.until) return prev.until * 1000;
  return nowMs;
}

export function transitionsOf(prev: WatchSnapshot | null, next: WatchSnapshot, rules: WatchRules, nowMs: number): EventDraft[] {
  if (!prev) return [];
  const a = statesOf(prev);
  const b = statesOf(next);
  const want = watchedOf(rules);
  const out: EventDraft[] = [];
  for (const dim of DIMS) {
    if (!want[dim].length) continue;
    if (a[dim] === b[dim]) continue;
    if (a[dim] === 'unknown') continue;          // 首份慢车道数据到了，不算「变化」
    if (!want[dim].includes(b[dim])) continue;   // 进入的不是你盯的值，不出声
    out.push({
      type: `hit.${dim}` as WatchEventType,
      occurredAt: occurredAtOf(prev, next, dim, b[dim], nowMs),
      data: {
        value: b[dim],
        label: valueLabel(dim, b[dim]),
        from: a[dim],
        until: next.until || undefined,
        detail: next.detail || undefined,
        count: next.bounty?.count,
        total: next.bounty?.total,
        ts: next.bounty?.ts ?? next.bazaar?.ts,
      },
    });
  }
  return out;
}
