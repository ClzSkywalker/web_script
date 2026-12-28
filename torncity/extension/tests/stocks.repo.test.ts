// 股票域 · 批量补日线编排（lib/stocks/repo.ts ensureDailySeries）：连续失败中止 / 取消即停 / 进度回调
// L2 用内存假后端注入（Node 环境无 IndexedDB），Tornsy 客户端用假实现（不打真实网络）。
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { clearMemoryCaches, setCacheStore, type CacheRow, type CacheStore } from '../lib/core/cache';
import { ensureDailySeries, fetchTornsyDaily } from '../lib/stocks';

vi.mock('../lib/stocks/tornsy', async (importOriginal) => {
  const orig = await importOriginal<typeof import('../lib/stocks/tornsy')>();
  return { ...orig, fetchTornsyDaily: vi.fn() };
});

/** 内存版 L2：按主键存 CacheRow */
function fakeStore(): CacheStore {
  const rows = new Map<string, CacheRow>();
  return {
    get: (key: string) => Promise.resolve(rows.get(key) ?? null),
    getMany: (keys: string[]) => {
      const m = new Map<string, CacheRow>();
      for (const k of keys) {
        const r = rows.get(k);
        if (r) m.set(k, r);
      }
      return Promise.resolve(m);
    },
    put: (row: CacheRow) => { rows.set(row.key, row); return Promise.resolve(); },
    remove: (key: string) => { rows.delete(key); return Promise.resolve(); },
    clear: () => { rows.clear(); return Promise.resolve(); },
    keys: () => Promise.resolve([...rows.keys()]),
  };
}

const bars = (n: number) => Array.from({ length: n }, (_, i) => ({ t: i + 1, o: 1, h: 1, l: 1, c: 1 + i }));
const mockedFetch = vi.mocked(fetchTornsyDaily);

beforeEach(() => {
  setCacheStore(fakeStore());
  clearMemoryCaches();
  mockedFetch.mockReset();
});

afterEach(() => {
  setCacheStore(null);
  clearMemoryCaches();
});

describe('ensureDailySeries', () => {
  it('串行补齐：全部成功 → ok 列表 + 进度回调', async () => {
    mockedFetch.mockImplementation(() => Promise.resolve(bars(40)));
    const seen: number[] = [];
    const res = await ensureDailySeries(['AAA', 'BBB'], (p) => { seen.push(p.done); });
    expect(res.ok).toEqual(['AAA', 'BBB']);
    expect(res.failed).toEqual([]);
    expect(Object.keys(res.series)).toEqual(['AAA', 'BBB']);
    expect(seen.length).toBeGreaterThan(0);
  });

  it('连续 5 只失败 → 判定数据源不可用，中止整批（不再请求后面的）', async () => {
    mockedFetch.mockRejectedValue(new Error('tornsy down'));
    const res = await ensureDailySeries(['A', 'B', 'C', 'D', 'E', 'F', 'G']);
    expect(res.failed.length).toBe(5);
    expect(res.ok).toEqual([]);
    expect(mockedFetch).toHaveBeenCalledTimes(5);
  });

  it('isCancelled 返回 true → 立即停止后续请求（已取的照常返回）', async () => {
    mockedFetch.mockImplementation(() => Promise.resolve(bars(40)));
    let n = 0;
    const res = await ensureDailySeries(['A', 'B', 'C'], undefined, { isCancelled: () => ++n > 1 });
    expect(res.ok.length).toBeLessThanOrEqual(1);
    expect(mockedFetch.mock.calls.length).toBeLessThanOrEqual(1);
  });
});
