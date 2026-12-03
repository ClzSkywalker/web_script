// 行业分析 · DB v8 升级与 getAllByIndex（技术文档 §2.5 / §10.1b）
// Node 环境无 IndexedDB，用 fake-indexeddb 提供同源实现；本文件只验结构与方法语义。
import 'fake-indexeddb/auto';
import { beforeAll, describe, expect, it } from 'vitest';
import { DB } from '../lib/core/db';
import { must } from './must';

const S = (k: string) => `industry_${k}` as const;

beforeAll(async () => {
  await DB.init();
});

describe('DB v8 结构', () => {
  it('新增四张行业表，且三张带 by_type 索引', () => {
    const db = must(DB.db);
    for (const name of ['industry_company', 'industry_prev', 'industry_week', 'industry_meta']) {
      expect(db.objectStoreNames.contains(name)).toBe(true);
    }
    const tx = db.transaction(['industry_company', 'industry_prev', 'industry_week'], 'readonly');
    for (const name of ['industry_company', 'industry_prev', 'industry_week']) {
      expect(tx.objectStore(name).indexNames.contains('by_type')).toBe(true);
    }
  });

  it('既有表不受迁移影响', () => {
    expect(must(DB.db).objectStoreNames.contains('finance_daily')).toBe(true);
    expect(must(DB.db).objectStoreNames.contains('cache')).toBe(true);
  });
});

describe('getAllByIndex', () => {
  it('按 typeId 命中，不串其他类型', async () => {
    await DB.put('industry_company', { key: '37:1', typeId: 37, id: 1 });
    await DB.put('industry_company', { key: '37:2', typeId: 37, id: 2 });
    await DB.put('industry_company', { key: '38:3', typeId: 38, id: 3 });

    const rows = await DB.getAllByIndex<{ id: number }>('industry_company', 'by_type', 37);
    expect(rows.map((r) => r.id).sort()).toEqual([1, 2]);
  });

  it('无命中返回空数组（不是 null）', async () => {
    const rows = await DB.getAllByIndex('industry_company', 'by_type', 999);
    expect(rows).toEqual([]);
  });

  it('索引名不存在时抛错', async () => {
    await expect(DB.getAllByIndex('industry_company', 'nope', 37)).rejects.toBeTruthy();
  });

  it('周行按 typeId 取回并保持 key 唯一', async () => {
    await DB.put(S('week') as 'industry_week', { key: '37:2026-11-30', typeId: 37, week: '2026-11-30' });
    await DB.put(S('week') as 'industry_week', { key: '37:2026-11-30', typeId: 37, week: '2026-11-30' }); // 同键覆盖
    const rows = await DB.getAllByIndex<{ key: string }>('industry_week', 'by_type', 37);
    expect(rows).toHaveLength(1);
  });
});
