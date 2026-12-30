// 提醒闹钟 · 注册表（chrome.storage.local 存根）：读-改-写串行化与 prune 语义（2026-12-30 检视 🟠）
import { afterEach, describe, expect, it, vi } from 'vitest';
import { getRecord, loadRecords, markFired, pruneRecords, removeRecord, upsertRecord } from '../lib/core/alarm/registry';
import type { AlarmRecord } from '../lib/core/alarm/model';

function rec(id: string, over: Partial<AlarmRecord> = {}): AlarmRecord {
  return { id, fireAt: 1_700_000_000_000, triggerAt: 1_700_000_000_000, createdAt: 0, title: 't', message: 'm', ...over };
}

function stubStorage() {
  const data: Record<string, unknown> = {};
  vi.stubGlobal('chrome', {
    storage: {
      local: {
        get: (key: string) => Promise.resolve({ [key]: data[key] }),
        set: (items: Record<string, unknown>) => { Object.assign(data, items); return Promise.resolve(); },
        remove: (keys: string | string[]) => { for (const k of (Array.isArray(keys) ? keys : [keys])) delete data[k]; return Promise.resolve(); },
      },
    },
  });
  return data;
}

afterEach(() => { vi.unstubAllGlobals(); });

describe('alarm registry', () => {
  it('并发 upsert 不丢更新（串行化读-改-写）', async () => {
    stubStorage();
    await Promise.all([upsertRecord(rec('a')), upsertRecord(rec('b')), upsertRecord(rec('c'))]);
    const all = await loadRecords();
    expect(all.map((r) => r.id).sort()).toEqual(['a', 'b', 'c']);
  });

  it('markFired 写入 firedAt；pruneRecords 清已响 >30min 与未响过期 >10min', async () => {
    stubStorage();
    const now = 1_700_000_000_000;
    await upsertRecord(rec('fired', { fireAt: now - 40 * 60_000 }));
    await markFired('fired', now - 31 * 60_000);
    await upsertRecord(rec('stale', { fireAt: now - 11 * 60_000 }));
    await upsertRecord(rec('keep', { fireAt: now - 5 * 60_000 }));
    expect(await pruneRecords(now)).toBe(2);
    const all = await loadRecords();
    expect(all.map((r) => r.id)).toEqual(['keep']);
    await removeRecord('keep');
    expect(await getRecord('keep')).toBeNull();
  });
});
