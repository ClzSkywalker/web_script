// 普照助手 · 条目事件与状态迁移（纯函数，Node 可测；需求 §2.3 / §3.7 / §3.8）
// 手动标记（markSent / markFail / skip / reset）与页面回调（confirm / success / notSent）走同一入口；
// 内容脚本通过后台转发的事件也必须先过这里（非法迁移拒绝且不改数据）。
import type { ActionResult, EntryEvent, GiveawayEntryRow, GiveawayTask } from './types';

function settle(task: GiveawayTask, entry: GiveawayEntryRow, status: 'sent' | 'failed' | 'skipped', now: number): ActionResult {
  const updated: GiveawayEntryRow = { ...entry, status, confirmAt: undefined, settledAt: now };
  const entries = task.entries.map((e) => (e.id === entry.id ? updated : e));
  const next: GiveawayTask = { ...task, entries, updatedAt: now };
  // 自动完成：进行中且没有任何待发（含待确认）→ finished
  if (task.status === 'active' && !entries.some((e) => e.status === 'pending')) {
    next.status = 'finished';
    next.finishedAt = now;
  }
  return { ok: true, task: next };
}

export function applyEntryEvent(task: GiveawayTask, ev: EntryEvent, opts: { now: number }): ActionResult {
  const entry = task.entries.find((e) => e.id === ev.entryId);
  if (!entry) return { ok: false, reason: '条目不存在' };
  const now = opts.now;

  if (ev.type === 'reset') {
    if (task.status === 'draft') return { ok: false, reason: '草稿任务不支持重置' };
    if (entry.status === 'pending') return { ok: false, reason: '待发条目无需重置' };
    const updated: GiveawayEntryRow = { ...entry, status: 'pending', confirmAt: undefined, settledAt: undefined };
    const entries = task.entries.map((e) => (e.id === entry.id ? updated : e));
    const next: GiveawayTask = { ...task, entries, updatedAt: now };
    if (task.status === 'finished' && ev.reopenFinished) {
      next.status = 'active';
      next.startedAt = task.startedAt ?? now;
      next.finishedAt = undefined;
    }
    return { ok: true, task: next };
  }

  if (task.status !== 'active') return { ok: false, reason: '任务不在进行中' };

  if (ev.type === 'confirm') {
    if (entry.status !== 'pending') return { ok: false, reason: '只有待发条目可以记录确认点击' };
    if (entry.confirmAt) return { ok: true, task };    // 已记录（幂等）
    const updated: GiveawayEntryRow = { ...entry, confirmAt: now };
    return { ok: true, task: { ...task, entries: task.entries.map((e) => (e.id === entry.id ? updated : e)), updatedAt: now } };
  }
  if (ev.type === 'notSent') {
    if (entry.status !== 'pending' || !entry.confirmAt) return { ok: false, reason: '只有待确认条目可以恢复待发' };
    const updated: GiveawayEntryRow = { ...entry, confirmAt: undefined };
    return { ok: true, task: { ...task, entries: task.entries.map((e) => (e.id === entry.id ? updated : e)), updatedAt: now } };
  }
  if (ev.type === 'success') {
    if (entry.status !== 'pending' || !entry.confirmAt) return { ok: false, reason: '只接受已点确认的待发条目成功回调' };
    return settle(task, entry, 'sent', now);
  }
  if (ev.type === 'markSent') {
    if (entry.status !== 'pending') return { ok: false, reason: '只有待发条目可以标记已发' };
    return settle(task, entry, 'sent', now);
  }
  if (ev.type === 'markFail') {
    if (entry.status !== 'pending') return { ok: false, reason: '只有待发条目可以标记失败' };
    return settle(task, entry, 'failed', now);
  }
  if (ev.type === 'skip') {
    if (entry.status !== 'pending') return { ok: false, reason: '只有待发条目可以跳过' };
    return settle(task, entry, 'skipped', now);
  }
  return { ok: false, reason: '未知事件类型' };
}
