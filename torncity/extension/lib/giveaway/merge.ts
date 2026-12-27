// 普照助手 · 奖励/留言默认值与合并规则（纯函数，Node 可测）
// 口径（需求 §3.2.6 / D19，用户 2026-12-26 确认）：
//   无 → 新增 pending；已有 pending 且非待确认 → 覆盖奖励与留言为本次值；待确认 / 已结算 → 忽略。
// 预览计数（planIncoming）与实际写入（applyIncoming）走同一套判定，保证「看到的 = 写进去的」。
import type { GiveawayEntryRow, GiveawayTask, IdPrefix, Incoming, IncomingPatch } from './types';

/** 任务默认奖励 + 默认留言 → Incoming 的 patch（成员导入与「应用到全部待发」共用） */
export function defaultPatchFor(
  task: Pick<GiveawayTask, 'form' | 'defaultMoney' | 'defaultItemId' | 'defaultItemName' | 'defaultQty' | 'defaultMessage'>,
): IncomingPatch {
  if (task.form === 'cash') {
    return { money: Number(task.defaultMoney) || 0, message: task.defaultMessage || '' };
  }
  return {
    itemId: task.defaultItemId ?? '',
    itemName: task.defaultItemName ?? '',
    qty: Number(task.defaultQty) || 0,
    message: task.defaultMessage || '',
  };
}

export function clonePatch(p: IncomingPatch): IncomingPatch {
  return 'money' in p
    ? { money: p.money, message: p.message }
    : { itemId: p.itemId, itemName: p.itemName, qty: p.qty, message: p.message };
}

export interface MergePlan {
  /** 将新增 */
  add: number;
  /** 将覆盖待发（已有 pending 且非待确认） */
  upd: number;
  /** 已结算 / 待确认 → 忽略 */
  ign: number;
}

/** 按合并规则预演计数（不改数据；与 applyIncoming 同判定） */
export function planIncoming(task: GiveawayTask, incoming: readonly Incoming[]): MergePlan {
  let add = 0, upd = 0, ign = 0;
  const existing = new Map(task.entries.map((e) => [e.uid, e]));
  const planned = new Set<string>();
  for (const inc of incoming) {
    const ex = existing.get(inc.uid);
    if (!ex) {
      if (planned.has(inc.uid)) { upd++; continue; }   // 同一次输入里重复的新 UID：第二次按覆盖待发
      planned.add(inc.uid);
      add++;
    } else if (ex.status === 'pending' && !ex.confirmAt) upd++;
    else ign++;
  }
  return { add, upd, ign };
}

/** 勾选的成员 → Incoming（patch 一律取任务默认值；顺序 = 名单顺序） */
export function memberIncoming(
  members: readonly { uid: string; name: string }[],
  selected: Iterable<string>,
  defaults: IncomingPatch,
): Incoming[] {
  const set = new Set(selected);
  const out: Incoming[] = [];
  for (const m of members) {
    if (set.has(m.uid)) out.push({ uid: m.uid, name: m.name, patch: clonePatch(defaults) });
  }
  return out;
}

export interface ApplyIncomingOpts {
  now: number;
  idFactory: (prefix: IdPrefix) => string;
}

export interface ApplyIncomingResult {
  task: GiveawayTask;
  added: number;
  updated: number;
  ignored: number;
}

function patchEntry(ex: GiveawayEntryRow, inc: Incoming): GiveawayEntryRow {
  const name = ex.name || inc.name;
  if ('money' in inc.patch) {
    return { ...ex, name, money: inc.patch.money, message: inc.patch.message };
  }
  return { ...ex, name, itemId: inc.patch.itemId, itemName: inc.patch.itemName, qty: inc.patch.qty, message: inc.patch.message };
}

function newEntry(taskId: string, inc: Incoming, seq: number, id: string): GiveawayEntryRow {
  const base = { id, taskId, seq, uid: inc.uid, name: inc.name, message: inc.patch.message, status: 'pending' as const };
  return 'money' in inc.patch
    ? { ...base, money: inc.patch.money }
    : { ...base, itemId: inc.patch.itemId, itemName: inc.patch.itemName, qty: inc.patch.qty };
}

/** 把一批 Incoming 按合并规则写入（不改入参；返回新任务） */
export function applyIncoming(task: GiveawayTask, incoming: readonly Incoming[], opts: ApplyIncomingOpts): ApplyIncomingResult {
  let added = 0, updated = 0, ignored = 0;
  let entries = task.entries.slice();
  let maxSeq = entries.reduce((m, e) => Math.max(m, e.seq || 0), 0);
  for (const inc of incoming) {
    const idx = entries.findIndex((e) => e.uid === inc.uid);
    if (idx >= 0) {
      const ex = entries[idx];
      if (ex && ex.status === 'pending' && !ex.confirmAt) {
        entries = entries.map((e) => (e.uid === inc.uid ? patchEntry(e, inc) : e));
        updated++;
      } else {
        ignored++;
      }
      continue;
    }
    entries = [...entries, newEntry(task.id, inc, ++maxSeq, opts.idFactory('ge'))];
    added++;
  }
  const changed = added + updated > 0;
  return {
    task: changed ? { ...task, entries, updatedAt: opts.now } : { ...task, entries },
    added,
    updated,
    ignored,
  };
}
