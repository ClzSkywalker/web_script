// 快照存取（IndexedDB faction_targets store，keyPath factionId；db.ts v3）
// 持久化口径：每次「加载成员列表 / 阅兵完成」整行覆盖写入；多帮派并存，互不影响。
import { DB } from '../core/db';
import type { FactionSnapshot } from './types';

export async function loadSnapshot(factionId: number): Promise<FactionSnapshot | null> {
  const row = await DB.get<FactionSnapshot>('faction_targets', factionId);
  return row ?? null;
}

/** IndexedDB 结构化克隆不能拷贝 Vue reactive Proxy（Chrome 报 could not be cloned）——落盘前深拷贝为纯对象 */
function plain<T>(v: T): T {
  return JSON.parse(JSON.stringify(v)) as T;
}

export async function saveSnapshot(s: FactionSnapshot): Promise<void> {
  await DB.put('faction_targets', plain(s));
}

export async function clearSnapshot(factionId: number): Promise<void> {
  await DB.remove('faction_targets', factionId);
}

/** 全部快照（帮派战看板"已缓存帮派"下拉） */
export async function listSnapshots(): Promise<FactionSnapshot[]> {
  return await DB.getAll<FactionSnapshot>('faction_targets');
}
