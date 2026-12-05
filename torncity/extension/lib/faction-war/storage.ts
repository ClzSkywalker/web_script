// 快照存取（IndexedDB faction_targets store，keyPath factionId；db.ts v3）
// 持久化口径：每次「加载成员列表 / 阅兵完成」整行覆盖写入；多帮派并存，互不影响。
import { DB } from '../core/db';
import { locationOf } from './members';
import { statusText } from './region';
import type { FactionSnapshot } from './types';

/**
 * 旧快照升级：v0.10.1 之前 `location` 只有 town/outside，现在拆成 town/flying/abroad。
 * v0.15.11：海外住院官方也标 state=Hospital，旧数据按 state 会误归「城内」——重算时把存量
 * statusDesc/details 一并传给 locationOf 按文本判海外。名册里本来就存着这些字段，
 * 不必重拉成员列表（旧值原样读出来会显示空白位置或错误徽标）。
 */
function upgradeSnapshot(s: FactionSnapshot): FactionSnapshot {
  let changed = false;
  const members = s.members.map((m) => {
    const loc = locationOf(m.state, statusText(m.statusDesc, m.details));
    if (loc === m.location) return m;
    changed = true;
    return { ...m, location: loc };
  });
  return changed ? { ...s, members } : s;
}

export async function loadSnapshot(factionId: number): Promise<FactionSnapshot | null> {
  const row = await DB.get<FactionSnapshot>('faction_targets', factionId);
  return row ? upgradeSnapshot(row) : null;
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
