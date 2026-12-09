// 公共缓存（唯一定义与读取入口）—— 规范见 docs/common/公共缓存模块.md
//
// 分层：L1 内存（每个 JS 上下文一份，LRU 上限）+ L2 IndexedDB `cache` 表（跨上下文/跨会话）。
// 读取语义：新鲜 → 直接返回；过期 → 只有「取数失败」且未超 maxStale 才降级返回旧值。
// 并发单飞：同一 namespace+key 同时只跑一次 loader（force 也合并，避免双击刷新打两次 API）。
// 业务只声明策略（lib/core/cachePolicies.ts），存取、降级、失效、淘汰都收敛在这里。
import { DB } from './db';

export type CacheOrigin = 'memory' | 'disk' | 'load';

export interface CachePolicy<T = unknown> {
  /** 新鲜期（ms，必填）：超过即视为过期，需要重新取 */
  ttl: number;
  /** 是否落 IndexedDB `cache` 表（跨会话 / 跨上下文）；默认 false = 纯内存 */
  persist?: boolean;
  /** 取数失败时是否退回旧值；默认跟随 persist */
  staleWhileError?: boolean;
  /** 旧值最长可用年龄（ms）；默认 7 天，0 = 不限 */
  maxStale?: number;
  /** 值无效时不落盘（例：取不到价的估值不该缓存 6 小时） */
  storeIf?: (value: T) => boolean;
}

export interface CacheHit<T> {
  value: T;
  /** 值的产生时间（ms） */
  ts: number;
  /** 是否仍在 ttl 内 */
  fresh: boolean;
  /** 本次是从哪拿到的：内存 / 磁盘 / 现取 */
  origin: CacheOrigin;
}

/** L2 行（IndexedDB `cache` 表，keyPath key；exp = 彻底没用的时刻，供 sweep 清扫） */
export interface CacheRow { key: string; value: unknown; ts: number; exp: number }

/** L2 后端：默认 IndexedDB；单测注入内存实现 */
export interface CacheStore {
  get(key: string): Promise<CacheRow | null>;
  getMany(keys: string[]): Promise<Map<string, CacheRow>>;
  put(row: CacheRow): Promise<void>;
  remove(key: string): Promise<void>;
  keys(): Promise<string[]>;
  /** 整表清空（clearAllCaches 用）；可选——未实现时回退逐条 remove */
  clear?(): Promise<void>;
}

const idbStore: CacheStore = {
  async get(key) {
    try { return (await DB.get<CacheRow>('cache', key)) ?? null; } catch { return null; }
  },
  async getMany(keys) {
    const out = new Map<string, CacheRow>();
    if (!keys.length) return out;
    try {
      for (const [k, row] of await DB.getMany<CacheRow>('cache', keys)) out.set(String(k), row);
    } catch { /* 库不可用视为没有缓存 */ }
    return out;
  },
  async put(row) {
    try { await DB.put('cache', row); } catch { /* 写失败不影响业务结果 */ }
  },
  async remove(key) {
    try { await DB.remove('cache', key); } catch { /* 同上 */ }
  },
  async keys() {
    try { return (await DB.getAllKeys('cache')).map(String); } catch { return []; }
  },
  async clear() {
    try { await DB.clear('cache'); } catch { /* 写失败不影响业务结果 */ }
  },
};

let store: CacheStore = idbStore;

/** 替换 L2 后端（单测注入用；传 null 恢复 IndexedDB） */
export function setCacheStore(next: CacheStore | null): void {
  store = next ?? idbStore;
}

const MEM_LIMIT = 500;                                  // 每个命名空间的内存条目上限
const DEFAULT_MAX_STALE = 7 * 24 * 3600 * 1000;         // 旧值最多可用 7 天
const mem = new Map<string, Map<string, { value: unknown; ts: number }>>();
const inflight = new Map<string, Promise<CacheHit<unknown>>>();

/** 命名空间 + 可选键 → L2 主键（无键的单值缓存直接用命名空间） */
const rowKey = (namespace: string, key: string): string => (key ? `${namespace}:${key}` : namespace);

function memOf(namespace: string): Map<string, { value: unknown; ts: number }> {
  let m = mem.get(namespace);
  if (!m) { m = new Map(); mem.set(namespace, m); }
  return m;
}

/** 超上限删最旧的（缓存丢了最多再取一次，不报错） */
function trim(namespace: string): void {
  const m = memOf(namespace);
  while (m.size > MEM_LIMIT) {
    let oldestKey = '';
    let oldestTs = Infinity;
    for (const [k, e] of m) if (e.ts < oldestTs) { oldestTs = e.ts; oldestKey = k; }
    m.delete(oldestKey);
  }
}

export interface CacheApi<T> {
  /** 只读：新鲜返回新鲜值，过期返回 fresh:false 的旧值，没有则 null。不触发取数 */
  get(key?: string): Promise<CacheHit<T> | null>;
  /** 批量只读（一次 L2 读）：与 get 同语义——过期的内存值也返回（fresh:false），磁盘行覆盖同键。
   *  loadItemMeta / resolveQuotes 这类一次要几十条的调用方用，命中与否由调用方按 fresh 判。 */
  getMany(keys: string[]): Promise<Map<string, CacheHit<T>>>;
  /** 主入口：新鲜即返回；否则（或 force）跑一次 loader 并写回；失败可降级旧值 */
  getOrLoad(key: string | undefined, load: () => Promise<T> | T, opts?: { force?: boolean }): Promise<CacheHit<T>>;
  /** 手动写入（调用方自己拿到新数据时用，如逐条估值算完回填） */
  set(key: string | undefined, value: T): Promise<void>;
  /** 失效：带 key 只清那一条，不带 key 清整个命名空间（内存 + L2） */
  invalidate(key?: string): Promise<void>;
}

/**
 * 定义一个缓存。TTL 与策略在定义处声明（唯一来源：lib/core/cachePolicies.ts），
 * 不允许"按 key 名猜 TTL"——那是上一版 AppCache 的坑。
 */
export function defineCache<T>(namespace: string, policy: CachePolicy<T>): CacheApi<T> {
  const persist = policy.persist === true;
  const staleWhileError = policy.staleWhileError ?? persist;
  const maxStale = policy.maxStale ?? DEFAULT_MAX_STALE;

  const hit = (value: T, ts: number, origin: CacheOrigin): CacheHit<T> => ({
    value, ts, fresh: Date.now() - ts < policy.ttl, origin,
  });

  function readMemory(key: string): CacheHit<T> | null {
    const entry = memOf(namespace).get(key);
    if (!entry) return null;
    return { value: entry.value as T, ts: entry.ts, fresh: Date.now() - entry.ts < policy.ttl, origin: 'memory' };
  }

  async function write(key: string, value: T, ts: number): Promise<void> {
    const m = memOf(namespace);
    m.delete(key);                       // 重新插入，保持「Map 末尾 = 最近写入」
    m.set(key, { value, ts });
    trim(namespace);
    if (persist && (!policy.storeIf || policy.storeIf(value))) {
      // maxStale=0 = 永不过期（策略表约定）：exp=0 表示「不清扫」，与 getOrLoad 的降级判断同一语义；
      // 旧写法在 0 时退化成 ts+ttl，sweepCaches 会把「不限」的行按 ttl 删掉。
      const exp = maxStale === 0 ? 0 : ts + Math.max(policy.ttl, maxStale);
      await store.put({ key: rowKey(namespace, key), value, ts, exp });
    }
  }

  async function get(key?: string): Promise<CacheHit<T> | null> {
    const k = key ?? '';
    const local = readMemory(k);
    if (local?.fresh) return local;
    if (persist) {
      const row = await store.get(rowKey(namespace, k));
      if (row) {
        const m = memOf(namespace);
        m.set(k, { value: row.value, ts: row.ts });
        trim(namespace);
        return hit(row.value as T, row.ts, 'disk');
      }
    }
    return local;                        // 纯内存场景：过期值仍返回（fresh:false），由调用方决定要不要
  }

  async function getMany(keys: string[]): Promise<Map<string, CacheHit<T>>> {
    const out = new Map<string, CacheHit<T>>();
    const missing: string[] = [];
    for (const k of keys) {
      const local = readMemory(k);
      // 过期的内存值也先放进结果（fresh:false）——与 get() 同语义；下面若 L2 有行再覆盖。
      if (local) out.set(k, local);
      if (!local?.fresh) missing.push(k);
    }
    if (!persist || !missing.length) return out;
    const rows = await store.getMany(missing.map((k) => rowKey(namespace, k)));
    for (const k of missing) {
      const row = rows.get(rowKey(namespace, k));
      if (!row) continue;
      out.set(k, hit(row.value as T, row.ts, 'disk'));
    }
    return out;
  }

  async function getOrLoad(
    key: string | undefined,
    load: () => Promise<T> | T,
    opts: { force?: boolean } = {},
  ): Promise<CacheHit<T>> {
    const k = key ?? '';
    const fk = rowKey(namespace, k);
    if (!opts.force) {
      const current = await get(k);
      if (current?.fresh) return current;
    }
    const pending = inflight.get(fk);
    if (pending) return pending as Promise<CacheHit<T>>;
    const run = (async (): Promise<CacheHit<T>> => {
      try {
        const value = await load();
        const ts = Date.now();
        await write(k, value, ts);
        return { value, ts, fresh: true, origin: 'load' };
      } catch (err) {
        if (staleWhileError) {
          const stale = await get(k);
          if (stale && (!maxStale || Date.now() - stale.ts <= maxStale)) return { ...stale, fresh: false };
        }
        throw err;
      }
    })();
    inflight.set(fk, run);
    try {
      return await run;
    } finally {
      inflight.delete(fk);
    }
  }

  async function invalidate(key?: string): Promise<void> {
    if (key === undefined) {
      memOf(namespace).clear();
      if (persist) {
        const prefix = `${namespace}:`;
        for (const k of await store.keys()) {
          if (k === namespace || k.startsWith(prefix)) await store.remove(k);
        }
      }
      return;
    }
    memOf(namespace).delete(key);
    if (persist) await store.remove(rowKey(namespace, key));
  }

  return {
    get,
    getMany,
    getOrLoad,
    async set(key, value) { await write(key ?? '', value, Date.now()); },
    invalidate,
  };
}

/** 清空全部内存缓存（不动 L2；测试与内存释放用） */
export function clearMemoryCaches(): void {
  mem.clear();
}

/** 清空全部缓存（内存 + L2 整表）；L2 走单事务 clear，旧 store 未实现 clear 时回退逐条 remove */
export async function clearAllCaches(): Promise<void> {
  mem.clear();
  if (typeof store.clear === 'function') { await store.clear(); return; }
  for (const k of await store.keys()) await store.remove(k);
}

/** 清扫彻底没用的 L2 行（exp 已过）；返回删除条数 */
export async function sweepCaches(now = Date.now()): Promise<number> {
  const keys = await store.keys();
  if (!keys.length) return 0;
  const rows = await store.getMany(keys);
  let removed = 0;
  for (const [k, row] of rows) {
    if (row.exp > 0 && row.exp < now) { await store.remove(k); removed += 1; }
  }
  return removed;
}
