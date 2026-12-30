// DB v16 迁移（2026-12-30 检视 P0）：v15 存量库升级到 v16 必须建出 rings 表。
// 回归背景：v16 的 rings 建表块曾嵌在 giveaway_entry 分支里——存量库 v15 已有 giveaway_entry，
// 升级时整块被跳过 → rings 永不创建 → saveUserRing 抛 NotFoundError。仅全新安装正常，故原单测全绿仍漏过。
import 'fake-indexeddb/auto';
import { afterAll, describe, expect, it } from 'vitest';
import { DB } from '../lib/core/db';

/** 按 v15 形态建库：giveaway_task / giveaway_entry（带 by_task 索引），塞一行后关库 */
function openV15(): Promise<void> {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB.NAME, 15);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains('giveaway_task')) db.createObjectStore('giveaway_task', { keyPath: 'id' });
      if (!db.objectStoreNames.contains('giveaway_entry')) {
        const ge = db.createObjectStore('giveaway_entry', { keyPath: 'id' });
        ge.createIndex('by_task', 'taskId');
      }
      req.transaction?.objectStore('giveaway_entry').put({ id: 'ge_1', taskId: 'gt_1', seq: 1, uid: '1', status: 'pending' });
    };
    req.onsuccess = () => { req.result.close(); resolve(); };
    req.onerror = () => reject(req.error ?? new Error('旧库打开失败'));
  });
}

describe('DB v16 迁移：v15 存量库升级必须建出 rings', () => {
  it('giveaway_entry 已存在（v15）→ 升到 v16 后 rings 表存在且可写；giveaway_entry 索引与数据保留', async () => {
    await openV15();
    await DB.init();
    expect(DB.VERSION).toBe(16);
    const db = DB.db;
    expect(db).not.toBeNull();
    if (!db) return;
    expect(db.objectStoreNames.contains('rings')).toBe(true);
    expect(db.objectStoreNames.contains('giveaway_entry')).toBe(true);
    const ge = db.transaction('giveaway_entry', 'readonly').objectStore('giveaway_entry');
    expect(ge.indexNames.contains('by_task')).toBe(true);
    // rings 可写（存量用户上传铃声不再 NotFoundError）
    await DB.put('rings', { name: 'a.ogg', blob: new Blob(['x'], { type: 'audio/ogg' }), addedAt: 1 });
    const row = await DB.get<{ name: string }>('rings', 'a.ogg');
    expect(row?.name).toBe('a.ogg');
    // 旧数据保留
    const entries = await DB.getAll<{ id: string }>('giveaway_entry');
    expect(entries.map((e) => e.id)).toEqual(['ge_1']);
  });

  afterAll(() => { DB.db?.close(); DB.db = null; });
});
