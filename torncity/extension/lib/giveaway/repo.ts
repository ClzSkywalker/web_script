// 普照助手 · IndexedDB 读写（giveaway_task / giveaway_entry；DB v15）
// 数据只存本机：刻意不注册备份域、不进配置同步包（需求 D10，用户 2026-12-26 决定）。
// 写入前 JSON 往返一次：Vue reactive Proxy 不能进结构化克隆（v0.5.1 踩过的坑），顺带丢掉 undefined 字段。
import { DB } from '../core/db';
import type { GiveawayEntryRow, GiveawayTask, GiveawayTaskRow, IdPrefix } from './types';

/** 生成任务 / 条目主键：gt_<uuid> / ge_<uuid>（无 crypto.randomUUID 的旧环境退回时间戳 + 随机串） */
export function makeGiveawayId(prefix: IdPrefix): string {
  const hasUuid = typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function';
  const uuid = hasUuid
    ? crypto.randomUUID()
    : `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
  return `${prefix}_${uuid}`;
}

function toPlain<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T;
}

function splitTask(task: GiveawayTask): { row: GiveawayTaskRow; entries: GiveawayEntryRow[] } {
  const plain = toPlain(task);
  const { entries, ...row } = plain;
  return { row: { ...row }, entries: entries.map((e) => ({ ...e, taskId: plain.id })) };
}

function joinTask(row: GiveawayTaskRow, entries: GiveawayEntryRow[]): GiveawayTask {
  return { ...row, entries: entries.slice().sort((a, b) => a.seq - b.seq) };
}

/** 全部任务（含条目，按 seq 升序）；数据量为几十～几百条，整量读即可 */
export async function listGiveawayTasks(): Promise<GiveawayTask[]> {
  await DB.init();
  const [rows, entries] = await Promise.all([
    DB.getAll<GiveawayTaskRow>('giveaway_task'),
    DB.getAll<GiveawayEntryRow>('giveaway_entry'),
  ]);
  const byTask = new Map<string, GiveawayEntryRow[]>();
  for (const e of entries) {
    const arr = byTask.get(e.taskId);
    if (arr) arr.push(e);
    else byTask.set(e.taskId, [e]);
  }
  return rows.map((row) => joinTask(row, byTask.get(row.id) ?? []));
}

export async function getGiveawayTask(id: string): Promise<GiveawayTask | null> {
  await DB.init();
  const row = await DB.get<GiveawayTaskRow>('giveaway_task', id);
  if (!row) return null;
  const entries = await DB.getAllByIndex<GiveawayEntryRow>('giveaway_entry', 'by_task', id);
  return joinTask(row, entries);
}

/** 保存任务 + 条目：删掉已不在列表里的旧条目 → 批量写条目 → 写任务行（任务行只是状态镜像） */
export async function saveGiveawayTask(task: GiveawayTask): Promise<void> {
  await DB.init();
  const { row, entries } = splitTask(task);
  const existing = await DB.getAllByIndex<GiveawayEntryRow>('giveaway_entry', 'by_task', row.id);
  const keep = new Set(entries.map((e) => e.id));
  const stale = existing.filter((e) => !keep.has(e.id)).map((e) => e.id);
  if (stale.length) await DB.removeMany('giveaway_entry', stale);
  if (entries.length) await DB.putMany('giveaway_entry', entries);
  await DB.put('giveaway_task', row);
}

export async function removeGiveawayTask(taskId: string): Promise<void> {
  await DB.init();
  const existing = await DB.getAllByIndex<GiveawayEntryRow>('giveaway_entry', 'by_task', taskId);
  if (existing.length) await DB.removeMany('giveaway_entry', existing.map((e) => e.id));
  await DB.remove('giveaway_task', taskId);
}
