// 锁定物品 · 存储（DB v14 的 locked_items + settings 回收站）
// Node 无 IndexedDB，用 fake-indexeddb；本文件只验结构与语义，不碰网络/DOM。
import 'fake-indexeddb/auto';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { DB } from '../lib/core/db';
import { must } from './must';
import {
  clearLocked, clearTrash, getLocked, listLocked, lockInstance, lockType, markSeen, readTrash,
  removeLocked, removeLockedMany, restoreFromTrash, STORE,
} from '../lib/locked/store';

beforeAll(async () => {
  await DB.init();
});

beforeEach(async () => {
  await DB.clear(STORE);
  await clearTrash();
});

afterAll(() => {
  DB.db?.close();
  DB.db = null;
});

describe('DB v14 结构', () => {
  it('locked_items 表存在，主键 key', () => {
    const db = must(DB.db);
    expect(db.objectStoreNames.contains(STORE)).toBe(true);
    const tx = db.transaction(STORE, 'readonly');
    expect(tx.objectStore(STORE).keyPath).toBe('key');
  });
});

describe('写入与读取', () => {
  it('实例锁与整类锁共存，列表按「先实例后整类」排序', async () => {
    await lockInstance({ itemId: 487, instanceId: 15710021271, name: 'Thompson' });
    await lockType({ itemId: 206, name: 'Xanax' });
    const rows = await listLocked();
    expect(rows.map((r) => r.key)).toEqual(['u:15710021271', 't:206']);
    expect(rows[0].scope).toBe('instance');
    expect(rows[0].instanceId).toBe(15710021271);
    expect(rows[1].instanceId).toBeNull();
  });

  it('重复锁定保留 lockedAt 与备注，只刷新 updated/快照', async () => {
    const first = await lockInstance({ itemId: 487, instanceId: 1, name: 'Thompson', now: 1000 });
    await DB.put(STORE, { ...first, note: '满改' });
    const second = await lockInstance({
      itemId: 487, instanceId: 1, name: 'Thompson', now: 2000,
      snapshot: { itemId: 487, name: 'Thompson', source: 'row', capturedAt: 2000, stats: { damage: 50 } },
    });
    expect(second.lockedAt).toBe(1000);
    expect(second.note).toBe('满改');
    expect(second.updated).toBe(2000);
    expect(second.snapshot?.stats?.damage).toBe(50);
  });

  it('再次锁定不覆盖已有快照（第一次抓到的更接近「当时为什么锁」）', async () => {
    await lockInstance({
      itemId: 487, instanceId: 1, name: 'Thompson', now: 1000,
      snapshot: { itemId: 487, name: 'Thompson', source: 'row', capturedAt: 1000, stats: { damage: 47 } },
    });
    const again = await lockInstance({ itemId: 487, instanceId: 1, name: 'Thompson', now: 2000 });
    expect(again.snapshot?.stats?.damage).toBe(47);
  });
});

describe('删除与回收站', () => {
  it('删除进回收站，可恢复', async () => {
    await lockInstance({ itemId: 487, instanceId: 1, name: 'Thompson' });
    expect(await removeLocked('u:1')).toBe(true);
    expect(await getLocked('u:1')).toBeNull();

    const trash = await readTrash();
    expect(trash.map((e) => e.key)).toEqual(['u:1']);
    expect(trash[0].reason).toBe('manual');

    const restored = await restoreFromTrash('u:1');
    expect(restored?.name).toBe('Thompson');
    expect(restored?.lastSeenAt).toBe(0);          // 恢复后还没确认在不在库存
    expect(await readTrash()).toHaveLength(0);
  });

  it('删不存在的键返回 false，不产生垃圾条目', async () => {
    expect(await removeLocked('u:404')).toBe(false);
    expect(await readTrash()).toHaveLength(0);
  });

  it('批量删除只计数真实删掉的', async () => {
    await lockType({ itemId: 1, name: 'Hammer' });
    await lockType({ itemId: 2, name: 'Bat' });
    expect(await removeLockedMany(['t:1', 't:404', 't:2'])).toBe(2);
    expect(await listLocked()).toHaveLength(0);
  });

  it('清空：全部进回收站，表清空', async () => {
    await lockType({ itemId: 1, name: 'Hammer' });
    await lockType({ itemId: 2, name: 'Bat' });
    expect(await clearLocked()).toBe(2);
    expect(await listLocked()).toHaveLength(0);
    expect((await readTrash()).map((e) => e.key).sort()).toEqual(['t:1', 't:2']);
  });
});

describe('markSeen', () => {
  it('只刷新命中项的 lastSeenAt，不新增行', async () => {
    await lockInstance({ itemId: 487, instanceId: 1, name: 'Thompson', now: 100 });
    await lockType({ itemId: 206, name: 'Xanax', now: 100 });
    await markSeen(['u:1', 't:999'], 5000);
    expect((await getLocked('u:1'))?.lastSeenAt).toBe(5000);
    expect((await getLocked('t:206'))?.lastSeenAt).toBe(100);
    expect(await getLocked('t:999')).toBeNull();
  });
});
