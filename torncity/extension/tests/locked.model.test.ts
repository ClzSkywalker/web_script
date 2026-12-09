// 锁定物品 · 纯模型（docs/锁定物品/方案.md §1 / §4.2）
import { describe, expect, it } from 'vitest';
import {
  INSTANCE_PREFIX, TRASH_LIMIT, TYPE_PREFIX, compareLocked, instanceKey, isRowLocked, lockedSetsOf,
  matchedLockOf, normalizeLockedItem, parseLockKey, pushTrash, trashEntryOf, typeKey,
  type LockTrashEntry, type LockedItem,
} from '../lib/locked/model';

const row = (over: Partial<LockedItem> = {}): LockedItem => ({
  key: instanceKey(15710021271),
  scope: 'instance',
  itemId: 487,
  instanceId: 15710021271,
  name: 'Thompson',
  lockedAt: 1,
  updated: 1,
  lastSeenAt: 1,
  ...over,
});

describe('主键', () => {
  it('实例锁 / 整类锁的键格式固定，且能被反解', () => {
    expect(instanceKey(123)).toBe(`${INSTANCE_PREFIX}123`);
    expect(typeKey(206)).toBe(`${TYPE_PREFIX}206`);
    expect(parseLockKey('u:123')).toEqual({ scope: 'instance', id: 123 });
    expect(parseLockKey('t:206')).toEqual({ scope: 'type', id: 206 });
  });

  it('脏键一律 null（备份/配置包可能夹带别的东西）', () => {
    for (const bad of ['', 'u:', 'u:abc', 't:0', 't:-1', 't:1.5', 'x:1', 'g732f9356', null, undefined, 42]) {
      expect(parseLockKey(bad), String(bad)).toBeNull();
    }
  });
});

describe('拦截判定', () => {
  const rows = [
    row(),
    row({ key: typeKey(206), scope: 'type', itemId: 206, instanceId: null, name: 'Xanax' }),
  ];
  const sets = lockedSetsOf(rows);

  it('实例命中只影响那一件，同型号另一件不拦', () => {
    expect(isRowLocked(sets, { itemId: 487, instanceId: 15710021271 })).toBe(true);
    expect(isRowLocked(sets, { itemId: 487, instanceId: 999 })).toBe(false);
  });

  it('整类锁命中该类型的所有行', () => {
    expect(isRowLocked(sets, { itemId: 206, instanceId: null })).toBe(true);
    expect(isRowLocked(sets, { itemId: 206, instanceId: 12345 })).toBe(true);
  });

  it('可堆叠行（instanceId 为 null）不会被实例锁误伤', () => {
    expect(isRowLocked(sets, { itemId: 487, instanceId: null })).toBe(false);
  });

  it('锁定集合从行自带的 instanceId 取，缺了才退回键里的数字', () => {
    const noField = lockedSetsOf([row({ instanceId: null })]);
    expect(noField.instances.has(15710021271)).toBe(true);
  });
});

describe('matchedLockOf（解锁删哪把锁，按实际命中不按行形态）', () => {
  const sets = lockedSetsOf([
    row(),                                                                              // 实例锁 u:15710021271 / item 487
    row({ key: typeKey(206), scope: 'type', itemId: 206, instanceId: null, name: 'Xanax' }), // 整类锁 t:206
  ]);

  it('带实例号的行只有整类锁时，返回整类锁 key——不按行形态猜实例 key', () => {
    // 审查回归：isRowLocked 因 types 命中显示「已锁」，旧逻辑按行形态删实例 key →
    // SW 删不到仍回 ok、本地误删 types → 假解锁、守卫失效、库里锁还在。
    expect(isRowLocked(sets, { itemId: 206, instanceId: 12345 })).toBe(true);
    expect(matchedLockOf(sets, { itemId: 206, instanceId: 12345 })).toEqual({ scope: 'type', key: typeKey(206) });
  });

  it('实例锁与整类锁同时命中时优先实例锁，与 isRowLocked 优先级一致', () => {
    const both = lockedSetsOf([
      row(),
      row({ key: typeKey(487), scope: 'type', itemId: 487, instanceId: null, name: 'Thompson' }),
    ]);
    expect(matchedLockOf(both, { itemId: 487, instanceId: 15710021271 })).toEqual({
      scope: 'instance', key: instanceKey(15710021271),
    });
    // 同型号另一件只剩整类锁可命中
    expect(matchedLockOf(both, { itemId: 487, instanceId: 999 })).toEqual({ scope: 'type', key: typeKey(487) });
  });

  it('未命中的行返回 null，调用方据此不删任何集合', () => {
    expect(matchedLockOf(sets, { itemId: 777, instanceId: 888 })).toBeNull();
    expect(isRowLocked(sets, { itemId: 777, instanceId: 888 })).toBe(false);
  });

  it('整类锁命中可堆叠行（instanceId 为 null）仍返回整类 key', () => {
    expect(matchedLockOf(sets, { itemId: 206, instanceId: null })).toEqual({ scope: 'type', key: typeKey(206) });
  });
});

describe('normalizeLockedItem（导入防御）', () => {
  it('合法行原样保留关键字段', () => {
    const out = normalizeLockedItem({
      key: 'u:123', scope: 'instance', itemId: 487, instanceId: 123, name: 'Thompson',
      note: '满改', lockedAt: 10, updated: 20, lastSeenAt: 30,
      snapshot: { itemId: 487, name: 'Thompson', source: 'row', capturedAt: 40, stats: { damage: 47.15, accuracy: 48.89 } },
    });
    expect(out).not.toBeNull();
    expect(out?.key).toBe('u:123');
    expect(out?.scope).toBe('instance');
    expect(out?.instanceId).toBe(123);
    expect(out?.note).toBe('满改');
    expect(out?.snapshot?.stats).toEqual({ damage: 47.15, accuracy: 48.89 });
  });

  it('坏键 / 缺 itemId 直接丢弃', () => {
    expect(normalizeLockedItem({ key: 'g732f9356', itemId: 732 })).toBeNull();
    expect(normalizeLockedItem({ key: 't:206' })).toBeNull();
    expect(normalizeLockedItem(null)).toBeNull();
    expect(normalizeLockedItem('t:206')).toBeNull();
  });

  it('缺名字用 #id 兜底，时间戳缺失用当前时间', () => {
    const out = normalizeLockedItem({ key: 't:206', itemId: 206 });
    expect(out?.name).toBe('#206');
    expect(out?.lockedAt).toBeGreaterThan(0);
    expect(out?.instanceId).toBeNull();
  });

  it('快照里的脏字段被剥掉（rarity 非法 / stats 全空 / source 未知）', () => {
    const out = normalizeLockedItem({
      key: 't:206', itemId: 206, name: 'Xanax',
      snapshot: { itemId: 206, name: 'Xanax', rarity: 'purple', stats: {}, source: 'telepathy', capturedAt: 'x' },
    });
    expect(out?.snapshot?.rarity).toBeUndefined();
    expect(out?.snapshot?.stats).toBeUndefined();
    expect(out?.snapshot?.source).toBe('identity');
    expect(out?.snapshot?.capturedAt).toBe(0);
  });
});

describe('回收站', () => {
  it('新的在前，超过上限丢最旧的', () => {
    let list: LockTrashEntry[] = [];
    for (let i = 0; i < TRASH_LIMIT + 5; i++) {
      list = pushTrash(list, trashEntryOf(row({ key: `t:${i}`, name: `i${i}` }), 'manual', i));
    }
    expect(list).toHaveLength(TRASH_LIMIT);
    expect(list[0].name).toBe(`i${TRASH_LIMIT + 4}`);          // 最新
    expect(list.some((e) => e.name === 'i0')).toBe(false);      // 最旧被丢
  });

  it('条目保留快照，恢复后仍能看到属性', () => {
    const entry = trashEntryOf(row({ snapshot: { itemId: 487, name: 'Thompson', source: 'row', capturedAt: 1, stats: { damage: 47.15 } } }), 'manual');
    expect(entry.snapshot?.stats?.damage).toBe(47.15);
    expect(entry.reason).toBe('manual');
  });
});

describe('排序', () => {
  it('先实例后整类，组内按名字', () => {
    const list = [
      row({ key: 't:206', scope: 'type', itemId: 206, instanceId: null, name: 'Xanax' }),
      row({ key: 'u:2', instanceId: 2, name: 'Minigun' }),
      row({ key: 'u:1', instanceId: 1, name: 'AK-47' }),
      row({ key: 't:1', scope: 'type', itemId: 1, instanceId: null, name: 'Hammer' }),
    ].sort(compareLocked);
    expect(list.map((r) => r.name)).toEqual(['AK-47', 'Minigun', 'Hammer', 'Xanax']);
  });
});
