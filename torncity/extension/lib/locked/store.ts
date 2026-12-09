// 锁定物品 · 存储编排（IDB + settings 回收站）—— 纯逻辑在 model.ts，这里只做落库
//
// 分工：内容脚本在 torn.com 源读不到扩展 IndexedDB（见 entrypoints/bazaar-assist.content.ts 注释），
// 一切读写都经 SW 调这里；管理页（popup/PWA）同源，直接调用。
import { DB, getSetting, setSetting } from '../core/db';
import {
  TRASH_LIMIT, compareLocked, instanceKey, normalizeLockedItem, pushTrash, trashEntryOf, typeKey,
  type LockTrashEntry, type LockedItem,
} from './model';

/** 回收站存 settings（local，不进备份：删除是设备级操作，恢复也只对本机有意义） */
export const TRASH_SETTING_KEY = 'locked.trash';
/** 最近一次「校验完成」的全量库存扫描时刻：用于把 lastSeenAt 旧的行标成「未在库存见到」 */
export const LAST_SCAN_KEY = 'locked.lastScanAt';
/** 旧脚本 localStorage 只在首次访问时导入一次 */
export const LEGACY_DONE_KEY = 'locked.legacyDone';
export const STORE = 'locked_items' as const;

export async function listLocked(): Promise<LockedItem[]> {
  await DB.init();
  const rows = await DB.getAll<LockedItem>(STORE);
  return rows.map(normalizeLockedItem).filter((r): r is LockedItem => r !== null).sort(compareLocked);
}

export async function getLocked(key: string): Promise<LockedItem | null> {
  await DB.init();
  const row = await DB.get<LockedItem>(STORE, key);
  return row ? normalizeLockedItem(row) : null;
}

/** 实例锁：按 armoryid 写入；已有则只更新快照/时间，保留 note 与 lockedAt */
export async function lockInstance(input: {
  itemId: number; instanceId: number; name: string; snapshot?: LockedItem['snapshot']; now?: number;
}): Promise<LockedItem> {
  return upsert(instanceKey(input.instanceId), 'instance', input);
}

/** 整类锁：按 itemId 写入（从 catalog 直接加锁也走这条） */
export async function lockType(input: {
  itemId: number; name: string; snapshot?: LockedItem['snapshot']; now?: number;
}): Promise<LockedItem> {
  return upsert(typeKey(input.itemId), 'type', input);
}

async function upsert(
  key: string,
  scope: LockedItem['scope'],
  input: { itemId: number; instanceId?: number; name: string; snapshot?: LockedItem['snapshot']; now?: number },
): Promise<LockedItem> {
  await DB.init();
  const now = input.now ?? Date.now();
  const existing = await getLocked(key);
  const row: LockedItem = {
    key,
    scope,
    itemId: input.itemId,
    instanceId: scope === 'instance' ? (input.instanceId ?? null) : null,
    name: input.name,
    note: existing?.note,
    // 快照只补不清：第一次锁定时抓到的属性比后来抓的更接近「当时为什么锁它」
    snapshot: input.snapshot ?? existing?.snapshot,
    lockedAt: existing?.lockedAt ?? now,
    updated: now,
    lastSeenAt: now,
  };
  await DB.put(STORE, row);
  return row;
}

/** 解锁/删除：先进回收站再删（方案 §4.5：误删可恢复） */
export async function removeLocked(key: string, reason: LockTrashEntry['reason'] = 'manual'): Promise<boolean> {
  const row = await getLocked(key);
  if (!row) return false;
  const trash = await readTrash();
  await setSetting(TRASH_SETTING_KEY, pushTrash(trash, trashEntryOf(row, reason), TRASH_LIMIT));
  await DB.remove(STORE, key);
  return true;
}

/** 批量删除（管理页多选）；返回实际删掉的条数 */
export async function removeLockedMany(keys: readonly string[], reason: LockTrashEntry['reason'] = 'manual'): Promise<number> {
  let removed = 0;
  for (const key of keys) if (await removeLocked(key, reason)) removed++;
  return removed;
}

/** 清空全部（先进回收站，批量上限 30 条，其余只删不记） */
export async function clearLocked(): Promise<number> {
  const rows = await listLocked();
  if (!rows.length) return 0;
  await DB.init();
  let trash = await readTrash();
  for (const row of rows) trash = pushTrash(trash, trashEntryOf(row, 'manual'), TRASH_LIMIT);
  await setSetting(TRASH_SETTING_KEY, trash);
  await DB.clear(STORE);
  return rows.length;
}

export async function readTrash(): Promise<LockTrashEntry[]> {
  const raw = await getSetting<LockTrashEntry[]>(TRASH_SETTING_KEY, []);
  return Array.isArray(raw) ? raw.filter((e): e is LockTrashEntry => !!e && typeof e.key === 'string') : [];
}

/** 从回收站恢复一条（key 冲突时覆盖，语义上就是「重新锁上」） */
export async function restoreFromTrash(key: string): Promise<LockedItem | null> {
  const trash = await readTrash();
  const entry = trash.find((e) => e.key === key);
  if (!entry) return null;
  await DB.init();
  const now = Date.now();
  const row: LockedItem = {
    key: entry.key,
    scope: entry.scope,
    itemId: entry.itemId,
    instanceId: entry.instanceId,
    name: entry.name,
    snapshot: entry.snapshot,
    lockedAt: now,
    updated: now,
    lastSeenAt: 0,          // 还没确认它现在是否在库存
  };
  await DB.put(STORE, row);
  await setSetting(TRASH_SETTING_KEY, trash.filter((e) => e.key !== key));
  return row;
}

export async function clearTrash(): Promise<void> {
  await setSetting(TRASH_SETTING_KEY, []);
}

/** 批量刷新「最近在库存见到」时刻（库存页扫描后调用，只动命中项，不新增行） */
export async function markSeen(keys: readonly string[], at = Date.now()): Promise<void> {
  if (!keys.length) return;
  const rows = await DB.getMany<LockedItem>(STORE, [...keys]);
  const updates: LockedItem[] = [];
  for (const row of rows.values()) {
    const normalized = normalizeLockedItem(row);
    if (normalized) updates.push({ ...normalized, lastSeenAt: at });
  }
  if (updates.length) await DB.putMany(STORE, updates);
}

export async function getLastScanAt(): Promise<number> {
  const v = await getSetting<number>(LAST_SCAN_KEY, 0);
  return typeof v === 'number' && Number.isFinite(v) ? v : 0;
}

/** 一轮校验完成：没命中的锁保持原 lastSeenAt，管理页据此显示「未在库存见到」 */
export async function markScanComplete(keys: readonly string[], at = Date.now()): Promise<void> {
  await markSeen(keys, at);
  await setSetting(LAST_SCAN_KEY, at);
}

/** 备注改动也走这里：只有 note / updated 变，lockedAt 与快照都不动 */
export async function setNote(key: string, note: string): Promise<LockedItem | null> {
  const row = await getLocked(key);
  if (!row) return null;
  const next: LockedItem = { ...row, note: note.trim() || undefined, updated: Date.now() };
  await DB.put(STORE, next);
  return next;
}

/** 旧脚本只有「按物品类型锁」：torn_locked_items（id 数组）/ torn_locked_names（id→名字） */
export async function importLegacy(items: readonly number[], names: Record<string, string> = {}): Promise<number> {
  let added = 0;
  for (const raw of items) {
    const id = typeof raw === 'number' ? raw : Number(raw);
    if (!Number.isSafeInteger(id) || id <= 0) continue;
    const name = names[String(id)] ?? names[String(raw)] ?? `#${id}`;
    if (await getLocked(typeKey(id))) continue;
    await lockType({ itemId: id, name });
    added++;
  }
  return added;
}

export async function legacyDone(): Promise<boolean> {
  return (await getSetting<boolean>(LEGACY_DONE_KEY, false)) === true;
}

export async function markLegacyDone(): Promise<void> {
  await setSetting(LEGACY_DONE_KEY, true);
}
