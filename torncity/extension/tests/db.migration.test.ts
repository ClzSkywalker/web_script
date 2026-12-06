// DB v12 迁移（2026-12-06）：econ_manual 并入 econ_config——config 行补 kind:'config'、手动科目行加 kind:'manual'，
// 迁完删旧表。用户真实数据走这条升级路径，正确性必须有测试锁住（fake-indexeddb 跑真实升级事务）。
import 'fake-indexeddb/auto';
import { afterAll, describe, expect, it } from 'vitest';
import { DB } from '../lib/core/db';

/** 按 v11 形态建库（只建涉事的两张表即可：升级处理器按需补建其余表），塞好迁移前数据后关库 */
function openLegacy(version: number, seed: (tx: IDBTransaction) => void): Promise<void> {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB.NAME, version);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains('econ_config')) db.createObjectStore('econ_config', { keyPath: 'id' });
      if (!db.objectStoreNames.contains('econ_manual')) db.createObjectStore('econ_manual', { keyPath: 'id' });
      const tx = req.transaction;
      if (!tx) return reject(new Error('升级事务不存在'));
      seed(tx);
    };
    req.onsuccess = () => { req.result.close(); resolve(); };
    req.onerror = () => reject(req.error ?? new Error('旧库打开失败'));
  });
}

describe('DB v12 迁移：econ_manual → econ_config', () => {
  it('config 行补 kind:"config"，手动科目行加 kind:"manual"，旧表删除', async () => {
    await openLegacy(11, (tx) => {
      tx.objectStore('econ_config').put({ id: 'main', includeCasino: true, watermarkTs: 123 });
      tx.objectStore('econ_manual').put({ id: 'm1', type: 'loan', label: '借出', principal: 100 });
    });
    await DB.init();
    const rows = await DB.getAll<{ id: string; kind?: string }>('econ_config');
    expect(rows).toContainEqual({ id: 'main', kind: 'config', includeCasino: true, watermarkTs: 123 });
    expect(rows).toContainEqual({ id: 'm1', kind: 'manual', type: 'loan', label: '借出', principal: 100 });
    expect(DB.db?.objectStoreNames.contains('econ_manual')).toBe(false);
  });

  it('迁移后的行能被读取侧正确分类（config 不串进手动科目，反之亦然）', async () => {
    const isManual = (r: { id?: unknown; kind?: unknown }) => r.kind === 'manual' || (r.kind === undefined && r.id !== 'main');
    const rows = await DB.getAll<{ id: string; kind?: string }>('econ_config');
    const manual = rows.filter(isManual);
    const config = rows.filter((r) => !isManual(r));
    expect(manual.map((r) => r.id)).toEqual(['m1']);
    expect(config.map((r) => r.id)).toEqual(['main']);
  });

  afterAll(() => { DB.db?.close(); });
});
