// 公共缓存（lib/core/cache.ts）单测：新鲜命中 / 过期重取 / 单飞 / 降级 / storeIf / 失效 / LRU
// L2 用内存假后端注入（真实现是 IndexedDB，Node 环境没有），策略一律显式传 TTL。
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  clearMemoryCaches,
  defineCache,
  setCacheStore,
  sweepCaches,
  type CacheRow,
  type CacheStore,
} from '../lib/core/cache';

/** 内存版 L2：按主键存 CacheRow */
function fakeStore(): CacheStore & { rows: Map<string, CacheRow>; puts: number } {
  const rows = new Map<string, CacheRow>();
  const box = {
    rows,
    puts: 0,
    get: (key: string) => Promise.resolve(rows.get(key) ?? null),
    getMany: (keys: string[]) => {
      const m = new Map<string, CacheRow>();
      for (const k of keys) { const r = rows.get(k); if (r) m.set(k, r); }
      return Promise.resolve(m);
    },
    put: (row: CacheRow) => { box.puts += 1; rows.set(row.key, row); return Promise.resolve(); },
    remove: (key: string) => { rows.delete(key); return Promise.resolve(); },
    keys: () => Promise.resolve([...rows.keys()]),
  };
  return box;
}

/** 测试用 loader：固定返回 / 固定失败（不产生 await，eslint require-await） */
const value = <T>(v: T) => () => Promise.resolve(v);
const failing = (msg: string) => () => Promise.reject(new Error(msg));

let store: ReturnType<typeof fakeStore>;
let seq = 0;
/** 每个用例独立命名空间，避免内存层跨用例串味 */
const ns = () => `test:ns${++seq}`;

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date('2026-11-30T00:00:00Z'));
  clearMemoryCaches();
  store = fakeStore();
  setCacheStore(store);
});

afterEach(() => {
  setCacheStore(null);
  vi.useRealTimers();
});

describe('公共缓存 · 读取语义', () => {
  it('新鲜命中不重复取数；TTL 过后重新取', async () => {
    const c = defineCache<number>(ns(), { ttl: 60_000 });
    const load = vi.fn(value(42));
    expect((await c.getOrLoad('k', load)).value).toBe(42);
    expect((await c.getOrLoad('k', load)).value).toBe(42);
    expect(load).toHaveBeenCalledTimes(1);
    vi.advanceTimersByTime(61_000);
    await c.getOrLoad('k', load);
    expect(load).toHaveBeenCalledTimes(2);
  });

  it('并发同 key 只跑一次 loader（单飞），force 也合并', async () => {
    const c = defineCache<number>(ns(), { ttl: 60_000 });
    let resolveLoad: (v: number) => void = () => {};
    const load = vi.fn(() => new Promise<number>((res) => { resolveLoad = res; }));
    const a = c.getOrLoad('k', load);
    const b = c.getOrLoad('k', load);
    const forced = c.getOrLoad('k', load, { force: true });
    resolveLoad(7);
    expect(await Promise.all([a, b, forced])).toEqual([
      expect.objectContaining({ value: 7 }),
      expect.objectContaining({ value: 7 }),
      expect.objectContaining({ value: 7 }),
    ]);
    expect(load).toHaveBeenCalledTimes(1);
  });

  it('persist 的缓存跨上下文命中 L2（内存清空后仍拿得到，origin=disk）', async () => {
    const n = ns();
    const c = defineCache<number>(n, { ttl: 60_000, persist: true });
    await c.getOrLoad('k', value(99));
    clearMemoryCaches();                                 // 模拟重新打开页面
    const load = vi.fn(value(1));
    const hit = await c.getOrLoad('k', load);
    expect(hit.value).toBe(99);
    expect(hit.origin).toBe('disk');
    expect(load).not.toHaveBeenCalled();
  });

  it('取数失败降级旧值（fresh:false）；超过 maxStale 则抛错', async () => {
    const n = ns();
    const c = defineCache<number>(n, { ttl: 1_000, persist: true, maxStale: 10_000 });
    await c.getOrLoad('k', value(5));
    vi.advanceTimersByTime(5_000);
    const stale = await c.getOrLoad('k', failing('rate limit'));
    expect(stale).toMatchObject({ value: 5, fresh: false });
    vi.advanceTimersByTime(20_000);
    await expect(c.getOrLoad('k', failing('rate limit'))).rejects.toThrow('rate limit');
  });

  it('storeIf 拦住无效值：不落盘，下次仍会重新取', async () => {
    const n = ns();
    const c = defineCache<number | null>(n, { ttl: 60_000, persist: true, storeIf: (v) => v != null });
    await c.getOrLoad(undefined, value<number | null>(null));
    expect(store.rows.size).toBe(0);                     // 内存有值，L2 没有
    clearMemoryCaches();
    const load = vi.fn(value(12));
    expect((await c.getOrLoad(undefined, load)).value).toBe(12);
    expect(load).toHaveBeenCalledTimes(1);
  });

  it('invalidate 只清自己的命名空间（带 key 只清那一条）', async () => {
    const n1 = ns(), n2 = ns();
    const a = defineCache<number>(n1, { ttl: 60_000, persist: true });
    const b = defineCache<number>(n2, { ttl: 60_000, persist: true });
    await a.getOrLoad('x', value(1));
    await a.getOrLoad('y', value(2));
    await b.getOrLoad('x', value(3));
    await a.invalidate('x');
    clearMemoryCaches();
    const hits = await a.getMany(['x', 'y']);
    expect(hits.has('x')).toBe(false);
    expect(hits.get('y')?.value).toBe(2);
    expect((await b.get('x'))?.value).toBe(3);            // 另一个命名空间不受影响

    await a.invalidate();                                // 整命名空间（含单值行）
    clearMemoryCaches();
    expect(await a.get('y')).toBeNull();
  });

  it('getMany 一次读多条；过期的条目不当作新鲜', async () => {
    const c = defineCache<number>(ns(), { ttl: 1_000, persist: true });
    await c.getOrLoad('a', value(1));
    vi.advanceTimersByTime(2_000);
    const hits = await c.getMany(['a', 'b']);
    expect(hits.get('a')).toMatchObject({ value: 1, fresh: false });
    expect(hits.has('b')).toBe(false);
  });

  it('sweep 清掉 exp 已过的行（L2 行数上限靠它兜底）', async () => {
    const c = defineCache<number>(ns(), { ttl: 1_000, persist: true, maxStale: 5_000 });
    await c.getOrLoad('a', value(1));
    await c.getOrLoad('b', value(2));
    expect(store.rows.size).toBe(2);
    vi.advanceTimersByTime(6_000);
    expect(await sweepCaches()).toBe(2);
    expect(store.rows.size).toBe(0);
  });

  it('内存层 LRU 上限：超 500 条淘汰最旧的（不影响 L2）', async () => {
    const n = ns();
    const c = defineCache<number>(n, { ttl: 600_000, persist: true });
    for (let i = 0; i < 501; i += 1) await c.set(`k${i}`, i);
    const oldest = await c.get('k0');
    // 内存里已淘汰（L2 仍有），所以再读一次是 disk 命中
    expect(oldest?.origin).toBe('disk');
    const latest = await c.get('k500');
    expect(latest?.origin).toBe('memory');
  });
});
