// 普照助手 · 单个 ID 添加的校验与预览（纯函数，Node 可测；规则见 docs/普照助手/需求文档.md §3.2.1）
import type { GiveawayTask, Incoming, IncomingPatch } from './types';
import { GIVEAWAY_MESSAGE_LIMIT } from './parse';

export interface SingleInput {
  uid: string;
  /** 奖励输入：现金为金额、物品为数量（都可空 = 用任务默认值） */
  reward?: string;
  message?: string;
  /** 已解析到的昵称（可空；已有条目的非空 name 优先保留） */
  name?: string;
}

export type SingleEval =
  | { state: 'empty'; msg: string }
  | { state: 'error'; msg: string }
  | { state: 'ok'; mode: 'add' | 'update'; incoming: Incoming };

/**
 * 输入即校验：空 → 提示；非法 / = 自己 / 已结算 / 待确认 / 已有待发（→ update）；通过 → incoming。
 * 拒绝原因只给文案，具体写库仍统一走 merge.applyIncoming（同一合并规则）。
 */
export function evalSingle(task: GiveawayTask, input: SingleInput, selfUid?: string | null): SingleEval {
  const raw = String(input.uid ?? '').trim();
  if (!raw) return { state: 'empty', msg: '输入 UID 后查看将添加 / 更新的结果' };
  if (task.status === 'finished') return { state: 'error', msg: '任务已结束，只读；要再用请「复制任务」' };
  if (!/^\d+$/.test(raw)) return { state: 'error', msg: 'UID 须为正整数' };
  const uidNum = Number(raw);
  if (!Number.isSafeInteger(uidNum) || uidNum <= 0) return { state: 'error', msg: 'UID 须为正整数' };
  const uid = String(uidNum);
  if (selfUid && uid === selfUid) return { state: 'error', msg: '不能添加自己' };

  const isCash = task.form === 'cash';
  const rw = String(input.reward ?? '').replace(isCash ? /[$,\s，]/g : /\s/g, '');
  let val: number | undefined;
  if (rw) {
    if (!/^\d+$/.test(rw) || !Number.isSafeInteger(Number(rw)) || Number(rw) <= 0) {
      return { state: 'error', msg: isCash ? '金额须为正整数' : '数量须为正整数' };
    }
    val = Number(rw);
  }
  const message = String(input.message ?? '').trim() || task.defaultMessage || '';
  if (message.length > GIVEAWAY_MESSAGE_LIMIT) {
    return { state: 'error', msg: `留言超过上限 ${GIVEAWAY_MESSAGE_LIMIT} 字` };
  }

  let patch: IncomingPatch;
  if (isCash) {
    const money = val !== undefined ? val : Number(task.defaultMoney);
    if (!Number.isSafeInteger(money) || money <= 0) return { state: 'error', msg: '缺金额（任务没有默认金额）' };
    patch = { money, message };
  } else {
    const qty = val !== undefined ? val : Number(task.defaultQty);
    if (!Number.isSafeInteger(qty) || qty <= 0) return { state: 'error', msg: '缺数量（任务没有默认数量）' };
    patch = { itemId: task.defaultItemId ?? '', itemName: task.defaultItemName ?? '', qty, message };
  }

  const resolvedName = String(input.name ?? '').trim();

  const ex = task.entries.find((e) => e.uid === uid);
  if (ex) {
    if (ex.status === 'pending' && ex.confirmAt) return { state: 'error', msg: '这个 UID 有一条待确认记录，先在条目里处理它' };
    if (ex.status !== 'pending') return { state: 'error', msg: '这个 UID 已在任务里（已发 / 跳过 / 失败），不重复添加' };
    // 已有条目的昵称快照优先；原先没有名字且这次解析到了 → 顺手补上
    return { state: 'ok', mode: 'update', incoming: { uid, name: ex.name || resolvedName, patch } };
  }
  return { state: 'ok', mode: 'add', incoming: { uid, name: resolvedName, patch } };
}
