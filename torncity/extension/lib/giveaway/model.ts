// 普照助手 · 汇总、预检、任务/条目状态迁移（纯函数，Node 可测；规则见 docs/普照助手/需求文档.md §2.3–§2.5 / §3）
import { fmtMoney, fmtInt } from '../utils/format';
import { defaultPatchFor } from './merge';
import { GIVEAWAY_MESSAGE_LIMIT } from './parse';
import type {
  ActionResult, GiveawayEntryRow, GiveawayForm, GiveawayTask, IdPrefix, Issue, TaskStats,
} from './types';

/* ---------- 小工具 ---------- */

/** 正整数输入解析：去 $ / 逗号 / 空白；非法返回 null */
export function parsePosIntInput(raw: unknown): number | null {
  const s = String(raw ?? '').replace(/[$,\s，]/g, '');
  if (!/^\d+$/.test(s)) return null;
  const n = Number(s);
  return Number.isSafeInteger(n) && n > 0 ? n : null;
}

function isPosInt(n: unknown): n is number {
  return typeof n === 'number' && Number.isSafeInteger(n) && n > 0;
}

/* ---------- 汇总 ---------- */

export function countsOf(entries: readonly GiveawayEntryRow[]): Pick<TaskStats, 'sent' | 'pending' | 'skipped' | 'failed' | 'confirm'> {
  const c = { sent: 0, pending: 0, skipped: 0, failed: 0, confirm: 0 };
  for (const e of entries) {
    if (e.status === 'pending') { c.pending++; if (e.confirmAt) c.confirm++; }
    else c[e.status]++;
  }
  return c;
}

export function entryValue(task: Pick<GiveawayTask, 'form'>, entry: Pick<GiveawayEntryRow, 'money' | 'qty'>): number {
  return task.form === 'cash' ? (entry.money ?? 0) : (entry.qty ?? 0);
}

export function taskStats(task: GiveawayTask): TaskStats {
  const c = countsOf(task.entries);
  const total = task.entries.length;
  let plan = 0, sentSum = 0;
  for (const e of task.entries) {
    const v = entryValue(task, e);
    plan += v;
    if (e.status === 'sent') sentSum += v;
  }
  return {
    ...c,
    total,
    processed: c.sent + c.skipped + c.failed,
    plan,
    sentSum,
    firstPending: task.entries.find((e) => e.status === 'pending') ?? null,
    firstActionable: task.entries.find((e) => e.status === 'pending' && !e.confirmAt) ?? null,
  };
}

export function amountSummary(task: GiveawayTask, stats: TaskStats = taskStats(task)): { done: string; plan: string } {
  if (task.form === 'cash') return { done: fmtMoney(stats.sentSum), plan: fmtMoney(stats.plan) };
  return { done: `${fmtInt(stats.sentSum)} 件`, plan: `${fmtInt(stats.plan)} 件` };
}

export function entryRewardText(task: GiveawayTask, entry: GiveawayEntryRow): string {
  if (task.form === 'cash') return fmtMoney(entry.money);
  const name = entry.itemName || entry.itemId || '物品';
  return `${name} × ${entry.qty ?? 0}`;
}

/** 该条奖励是否覆盖了任务默认（与默认不同 → 列表显示「改」小标） */
export function entryChangedFromDefault(task: GiveawayTask, entry: GiveawayEntryRow): boolean {
  if (task.form === 'cash') return (entry.money ?? 0) !== (task.defaultMoney ?? 0);
  return entry.itemId !== task.defaultItemId || (entry.qty ?? 0) !== (task.defaultQty ?? 0);
}

/** 下一位：名单顺序第一条 pending（可按 uid 排除当前目标） */
export function nextPending(task: GiveawayTask, excludeUid?: string): GiveawayEntryRow | null {
  return task.entries.find((e) => e.status === 'pending' && e.uid !== excludeUid) ?? null;
}

/* ---------- 展示徽标 / 可编辑判定 ---------- */

export interface BadgeInfo { cls: string; text: string }

export function taskStatusInfo(task: GiveawayTask): BadgeInfo {
  if (task.status === 'draft') return { cls: 'b-gray', text: '草稿' };
  if (task.status === 'active') return { cls: 'b-blue', text: '进行中' };
  return taskStats(task).pending > 0 ? { cls: 'b-yellow', text: '已结束' } : { cls: 'b-green', text: '已完成' };
}

export function entryStatusInfo(entry: GiveawayEntryRow): BadgeInfo {
  if (entry.status === 'pending') {
    return entry.confirmAt ? { cls: 'b-yellow', text: '待确认' } : { cls: 'b-blue', text: '待发' };
  }
  if (entry.status === 'sent') return { cls: 'b-green', text: '已发' };
  if (entry.status === 'skipped') return { cls: 'b-gray', text: '跳过' };
  return { cls: 'b-red', text: '失败' };
}

/** 条目可编辑（需求 D13）：草稿全部可改；进行中仅待发且非待确认；已结束只读 */
export function entryEditable(task: GiveawayTask, entry: GiveawayEntryRow): boolean {
  if (task.status === 'finished') return false;
  if (task.status === 'draft') return true;
  return entry.status === 'pending' && !entry.confirmAt;
}

export function entryRemoveAllowed(task: GiveawayTask, entry: GiveawayEntryRow): boolean {
  if (task.status === 'draft') return true;
  return task.status === 'active' && entry.status === 'pending' && !entry.confirmAt;
}

/** 行尾操作文案：待确认 →「处理」；可编辑 →「编辑」；其它 →「详情」 */
export function entryActionInfo(task: GiveawayTask, entry: GiveawayEntryRow): { label: string; cls: string } {
  if (entry.status === 'pending' && entry.confirmAt) return { label: '处理', cls: 'gw-link warn' };
  if (entryEditable(task, entry)) return { label: '编辑', cls: 'gw-link' };
  return { label: '详情', cls: 'gw-link muted' };
}

/* ---------- 预检（本地规则 + 资源提示：余额 / 库存只由调用方补充数据，不阻断） ---------- */

/** 已结束任务只读：添加目标等写动作在此给出拒绝原因（空串 = 可写） */
export function addTargetsBlockedReason(task: Pick<GiveawayTask, 'status'>): string {
  return task.status === 'finished' ? '任务已结束，只读；要再用请「复制任务」' : '';
}

export interface PrecheckResourceInfo {
  /** 当前钱包现金（无法读取时为 null / undefined → 不显示提示） */
  cash?: number | null;
  /** itemId → 当前可发送库存件数（无法读取时为 null / undefined → 不显示提示） */
  inventory?: Record<string, number> | null;
}

/**
 * 预检提示（不阻断，需求 §2.4 / 技术文档 §5.1）：
 *  - 现金：预计支出（全部条目金额合计）> 当前钱包现金 → 提示差额；
 *  - 物品：按「待发条目」聚合各物品需求，库存不足 → 逐物品提示差额。
 * 资源不可用（null / 未传）一律静默不提示。
 */
export function resourcePrecheckHints(task: GiveawayTask, info: PrecheckResourceInfo): Issue[] {
  const hints: Issue[] = [];
  if (task.form === 'cash') {
    if (info.cash == null) return hints;
    const plan = taskStats(task).plan;
    if (plan > info.cash) {
      hints.push({
        code: 'cash',
        text: `预计支出 ${fmtMoney(plan)} 超过当前钱包现金 ${fmtMoney(info.cash)}（还差 ${fmtMoney(plan - info.cash)}）；请确认余额后再发。`,
      });
    }
    return hints;
  }
  if (!info.inventory) return hints;
  const need = new Map<string, { qty: number; name: string }>();
  for (const e of task.entries) {
    if (e.status !== 'pending') continue;
    const itemId = e.itemId || task.defaultItemId || '';
    const qty = Number(e.qty ?? 0);
    if (!itemId || !Number.isFinite(qty) || qty <= 0) continue;
    const cur = need.get(itemId);
    if (cur) cur.qty += qty;
    else need.set(itemId, { qty, name: e.itemName || task.defaultItemName || '' });
  }
  for (const [itemId, v] of need) {
    const have = Number(info.inventory[itemId] ?? 0);
    const owned = Number.isFinite(have) && have > 0 ? Math.floor(have) : 0;
    if (v.qty > owned) {
      hints.push({
        code: 'item',
        text: `物品 ${v.name || `#${itemId}`} 待发共 ${v.qty} 件，当前可发送库存 ${owned} 件（还差 ${v.qty - owned} 件）；请确认库存后继续。`,
      });
    }
  }
  return hints;
}

export interface PrecheckResult {
  blockers: Issue[];
  notes: Issue[];
}

export function precheck(task: GiveawayTask, selfUid?: string | null): PrecheckResult {
  const blockers: Issue[] = [];
  const notes: Issue[] = [];
  if (!task.entries.length) blockers.push({ code: 'empty', text: '还没有目标：先添加至少 1 条再开始' });
  const seen = new Set<string>();
  let pendingCount = 0;
  for (const e of task.entries) {
    const label = `${e.name ? e.name + ' ' : ''}#${e.uid}`;
    if (!/^\d+$/.test(e.uid) || Number(e.uid) <= 0) blockers.push({ code: 'uid', entryId: e.id, text: `${label}：UID 无效` });
    if (seen.has(e.uid)) blockers.push({ code: 'dup', entryId: e.id, text: `${label}：UID 重复` });
    seen.add(e.uid);
    if (selfUid && e.uid === selfUid) blockers.push({ code: 'self', entryId: e.id, text: `${label}：不能发给自己` });
    if (e.status !== 'pending') continue;
    pendingCount++;
    if (task.form === 'cash') {
      if (!isPosInt(e.money)) blockers.push({ code: 'money', entryId: e.id, text: `${label}：金额须为正整数` });
    } else {
      if (!e.itemId) blockers.push({ code: 'item', entryId: e.id, text: `${label}：没有物品` });
      if (!isPosInt(e.qty)) blockers.push({ code: 'qty', entryId: e.id, text: `${label}：数量须为正整数` });
    }
    if ((e.message || '').length > GIVEAWAY_MESSAGE_LIMIT) {
      blockers.push({ code: 'msg', entryId: e.id, text: `${label}：留言超过上限 ${GIVEAWAY_MESSAGE_LIMIT} 字` });
    }
  }
  if (task.entries.length > 0 && pendingCount === 0) blockers.push({ code: 'none-pending', text: '没有待发目标' });
  if (task.status === 'draft') {
    notes.push(
      task.autoFill
        ? { code: 'autofill', text: '自动预填已开启（B 档）：点开弹窗后自动填入，确认键由你点。' }
        : { code: 'manual', text: '自动预填已关闭（A 档）：只显示内容与复制按钮，由你手动填写。' },
    );
  }
  return { blockers, notes };
}

/* ---------- 任务级动作 ---------- */

export interface NewTaskInput {
  name: string;
  note?: string;
  form: GiveawayForm;
  defaultMoney?: number;
  defaultItemId?: string;
  defaultItemName?: string;
  defaultQty?: number;
  defaultMessage: string;
  autoFill: boolean;
}

export function createDraftTask(input: NewTaskInput, opts: { now: number; idFactory: (p: IdPrefix) => string }): ActionResult {
  const name = String(input.name ?? '').trim();
  if (!name) return { ok: false, reason: '请填任务名称' };
  if (name.length > 40) return { ok: false, reason: '任务名称最多 40 字' };
  const note = String(input.note ?? '').trim();
  if (note.length > 100) return { ok: false, reason: '备注最多 100 字' };
  const message = String(input.defaultMessage ?? '').trim();
  if (message.length > GIVEAWAY_MESSAGE_LIMIT) return { ok: false, reason: `留言超过上限 ${GIVEAWAY_MESSAGE_LIMIT} 字` };
  if (input.form === 'cash') {
    if (!isPosInt(input.defaultMoney)) return { ok: false, reason: '默认金额需为正整数' };
  } else {
    if (!input.defaultItemId) return { ok: false, reason: '请选择默认物品' };
    if (!isPosInt(input.defaultQty)) return { ok: false, reason: '默认数量需为正整数' };
  }
  const task: GiveawayTask = {
    id: opts.idFactory('gt'),
    name,
    note,
    form: input.form,
    status: 'draft',
    autoFill: !!input.autoFill,
    defaultMessage: message,
    createdAt: opts.now,
    updatedAt: opts.now,
    entries: [],
  };
  if (input.form === 'cash') {
    task.defaultMoney = input.defaultMoney;
  } else {
    task.defaultItemId = input.defaultItemId;
    task.defaultItemName = input.defaultItemName ?? '';
    task.defaultQty = input.defaultQty;
  }
  return { ok: true, task };
}

export function startTask(task: GiveawayTask, opts: { now: number; hasOtherActive: boolean; selfUid?: string | null }): ActionResult {
  if (task.status !== 'draft') return { ok: false, reason: '只有草稿可以开始发放' };
  if (opts.hasOtherActive) return { ok: false, reason: '已有进行中任务，同一时间只能进行一个' };
  const pre = precheck(task, opts.selfUid);
  const first = pre.blockers[0];
  if (first) return { ok: false, reason: first.text };
  return {
    ok: true,
    task: { ...task, status: 'active', startedAt: task.startedAt ?? opts.now, finishedAt: undefined, updatedAt: opts.now },
  };
}

export function endTask(task: GiveawayTask, now: number): ActionResult {
  if (task.status !== 'active') return { ok: false, reason: '任务不在进行中' };
  return { ok: true, task: { ...task, status: 'finished', finishedAt: now, updatedAt: now } };
}

export function restartTask(task: GiveawayTask, opts: { now: number; hasOtherActive: boolean }): ActionResult {
  if (task.status !== 'finished') return { ok: false, reason: '只有已结束的任务可以重新开始' };
  if (opts.hasOtherActive) return { ok: false, reason: '已有进行中任务，同一时间只能进行一个' };
  if (!task.entries.some((e) => e.status === 'pending')) return { ok: false, reason: '没有待发条目，无需重新开始' };
  return {
    ok: true,
    task: { ...task, status: 'active', startedAt: task.startedAt ?? opts.now, finishedAt: undefined, updatedAt: opts.now },
  };
}

/** 复制为新草稿：条目全部重置 pending、清时间与待确认、序号保持；名称加「 副本」截 40 字 */
export function copyTask(task: GiveawayTask, opts: { now: number; idFactory: (p: IdPrefix) => string }): GiveawayTask {
  const id = opts.idFactory('gt');
  const entries = task.entries.map((e) => ({
    ...e,
    id: opts.idFactory('ge'),
    taskId: '',
    seq: e.seq,
    status: 'pending' as const,
    confirmAt: undefined,
    settledAt: undefined,
  }));
  return {
    ...task,
    id,
    name: `${task.name} 副本`.slice(0, 40),
    status: 'draft',
    createdAt: opts.now,
    updatedAt: opts.now,
    startedAt: undefined,
    finishedAt: undefined,
    entries,
  };
}

export interface TaskSettingsPatch {
  name?: string;
  note?: string;
  defaultMessage?: string;
  autoFill?: boolean;
  defaultMoney?: number;
  defaultItemId?: string;
  defaultItemName?: string;
  defaultQty?: number;
}

export function updateTaskSettings(task: GiveawayTask, patch: TaskSettingsPatch, now: number): ActionResult {
  if (task.status === 'finished') return { ok: false, reason: '任务已结束，只读' };
  const next: GiveawayTask = { ...task };
  if (patch.name !== undefined) {
    const n = patch.name.trim();
    if (!n) return { ok: false, reason: '任务名称不能为空' };
    if (n.length > 40) return { ok: false, reason: '任务名称最多 40 字' };
    next.name = n;
  }
  if (patch.note !== undefined) {
    const n = patch.note.trim();
    if (n.length > 100) return { ok: false, reason: '备注最多 100 字' };
    next.note = n;
  }
  if (patch.defaultMessage !== undefined) {
    const m = patch.defaultMessage.trim();
    if (m.length > GIVEAWAY_MESSAGE_LIMIT) return { ok: false, reason: `留言超过上限 ${GIVEAWAY_MESSAGE_LIMIT} 字` };
    next.defaultMessage = m;
  }
  if (patch.autoFill !== undefined) next.autoFill = !!patch.autoFill;
  if (next.form === 'cash') {
    if (patch.defaultMoney !== undefined) {
      if (!isPosInt(patch.defaultMoney)) return { ok: false, reason: '默认金额需为正整数' };
      next.defaultMoney = patch.defaultMoney;
    }
  } else {
    if (patch.defaultItemId !== undefined) {
      if (!patch.defaultItemId) return { ok: false, reason: '请选择默认物品' };
      next.defaultItemId = patch.defaultItemId;
      next.defaultItemName = patch.defaultItemName ?? '';
    }
    if (patch.defaultQty !== undefined) {
      if (!isPosInt(patch.defaultQty)) return { ok: false, reason: '默认数量需为正整数' };
      next.defaultQty = patch.defaultQty;
    }
  }
  next.updatedAt = now;
  return { ok: true, task: next };
}

export type ApplyDefaultsResult = { ok: true; task: GiveawayTask; updated: number } | { ok: false; reason: string };

/** 把当前默认奖励与留言覆盖到全部待发（非待确认）条目；已结算 / 待确认不动 */
export function applyDefaultsToPending(task: GiveawayTask, now: number): ApplyDefaultsResult {
  if (task.status === 'finished') return { ok: false, reason: '任务已结束，只读' };
  const patch = defaultPatchFor(task);
  let updated = 0;
  const entries = task.entries.map((e) => {
    if (e.status !== 'pending' || e.confirmAt) return e;
    updated++;
    if ('money' in patch) return { ...e, money: patch.money, message: patch.message };
    return { ...e, itemId: patch.itemId, itemName: patch.itemName, qty: patch.qty, message: patch.message };
  });
  if (!updated) return { ok: false, reason: '没有待发目标可覆盖' };
  return { ok: true, task: { ...task, entries, updatedAt: now }, updated };
}

/* ---------- 条目级动作（手动编辑 / 删除） ---------- */

export interface EntryFieldsPatch {
  money?: number;
  itemId?: string;
  itemName?: string;
  qty?: number;
  message?: string;
}

export function updateEntryFields(task: GiveawayTask, entryId: string, fields: EntryFieldsPatch, now: number): ActionResult {
  const ex = task.entries.find((e) => e.id === entryId);
  if (!ex) return { ok: false, reason: '条目不存在' };
  if (task.status === 'finished') return { ok: false, reason: '任务已结束，只读' };
  if (!entryEditable(task, ex)) return { ok: false, reason: '只可编辑待发（非待确认）条目' };
  const message = fields.message !== undefined ? fields.message.trim() : ex.message;
  if (message.length > GIVEAWAY_MESSAGE_LIMIT) return { ok: false, reason: `留言超过上限 ${GIVEAWAY_MESSAGE_LIMIT} 字` };
  let updated: GiveawayEntryRow;
  if (task.form === 'cash') {
    const money = fields.money !== undefined ? fields.money : ex.money;
    if (!isPosInt(money)) return { ok: false, reason: '金额须为正整数' };
    updated = { ...ex, money, message };
  } else {
    const itemId = fields.itemId !== undefined ? fields.itemId : ex.itemId;
    if (!itemId) return { ok: false, reason: '请选择物品' };
    const qty = fields.qty !== undefined ? fields.qty : ex.qty;
    if (!isPosInt(qty)) return { ok: false, reason: '数量须为正整数' };
    const itemName = fields.itemName !== undefined ? fields.itemName : (fields.itemId !== undefined ? '' : ex.itemName ?? '');
    updated = { ...ex, itemId, itemName, qty, message };
  }
  const entries = task.entries.map((e) => (e.id === entryId ? updated : e));
  return { ok: true, task: { ...task, entries, updatedAt: now } };
}

/** 删除条目：草稿随时；进行中只可删待发（非待确认）；删掉最后一条待发 → 进行中任务自动完成 */
export function removeEntry(task: GiveawayTask, entryId: string, now: number): ActionResult {
  const ex = task.entries.find((e) => e.id === entryId);
  if (!ex) return { ok: false, reason: '条目不存在' };
  if (!entryRemoveAllowed(task, ex)) return { ok: false, reason: '已结算或待确认的条目不能删除；可先重置为待发' };
  const entries = task.entries.filter((e) => e.id !== entryId);
  const next: GiveawayTask = { ...task, entries, updatedAt: now };
  if (task.status === 'active' && !entries.some((e) => e.status === 'pending')) {
    next.status = 'finished';
    next.finishedAt = now;
  }
  return { ok: true, task: next };
}

/**
 * 档案页昵称回填（需求 D11）：只给指定 UID 且 name 为空的条目补写昵称快照。
 *  - 不覆盖已有名字（用户/成员名单/API 已解析的优先）；
 *  - 不 bump task.updatedAt（避免重置详情页设置表单、避免被当成任务改动作）；
 *  - 不改任何状态字段（confirmAt / settledAt / status 全不动）；
 *  - changed=0 时后台无需写库与广播（幂等）。
 */
export function applyProfileNameHint(task: GiveawayTask, uid: string, name: string): { task: GiveawayTask; changed: number } {
  if (!uid || !name) return { task, changed: 0 };
  let changed = 0;
  const entries = task.entries.map((e) => {
    if (e.uid !== uid || e.name.trim() !== '') return e;
    changed++;
    return { ...e, name };
  });
  return changed ? { task: { ...task, entries }, changed } : { task, changed: 0 };
}
