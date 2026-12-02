// 挖人 · 条件缓存分档（回归：两档的自定义条件各存各的，改完刷新不丢）
// Node 环境无 IndexedDB，用 fake-indexeddb 提供同源实现；store 里除了读盘/落库都不碰网络，
// 网络侧的（行业目录、我司行业）都自带 try/catch，测试里失败也只影响无关字段。
import 'fake-indexeddb/auto';
import { beforeEach, describe, expect, it } from 'vitest';
import { createPinia, setActivePinia } from 'pinia';
import { DB } from '../lib/core/db';
import { useHeadhuntStore } from '../lib/stores/headhunt';

interface CondRow { company?: { starsMin?: number }; sys?: { name?: string }; custom?: { wsMin?: number | null } }
interface ModeRow { source?: string; limits?: { maxResults?: number } }

const KEY = (src: 'company' | 'search') => `headhunt.conditions.${src}` as const;
const MODE_KEY = 'headhunt.conditions.shared';
const LEGACY_KEY = 'headhunt.conditions';

const read = async <T,>(key: string): Promise<T | undefined> =>
  (await DB.get<{ key: string; value: T }>('settings', key))?.value;

/** 等某一行的条件落到库里（watch 走微任务 + IDB 异步，不等就得靠 sleep） */
async function waitFor<T,>(key: string, pred: (v: T) => boolean, ms = 1500): Promise<T | undefined> {
  const t0 = Date.now();
  for (;;) {
    const v = await read<T>(key);
    if (v && pred(v)) return v;
    if (Date.now() - t0 > ms) return v;
    await new Promise((r) => setTimeout(r, 15));
  }
}

const settle = (ms = 120) => new Promise((r) => setTimeout(r, ms));

/** chrome.storage.local 的最小替身（Node 里没有扩展 API）：浏览器进程一侧的兜底写 */
const mirror = new Map<string, unknown>();
(globalThis as { chrome?: unknown }).chrome = {
  storage: {
    local: {
      set: (obj: Record<string, unknown>) => {
        for (const [k, v] of Object.entries(obj)) mirror.set(k, v);
        return Promise.resolve();
      },
      get: (k: string) => Promise.resolve(mirror.has(k) ? { [k]: mirror.get(k) } : {}),
    },
  },
};

function newStore() {
  setActivePinia(createPinia());
  return useHeadhuntStore();
}

beforeEach(async () => {
  mirror.clear();
  DB.db?.close();
  DB.db = null;
  await new Promise<void>((res) => {
    const r = indexedDB.deleteDatabase('torn-company-helper');
    r.onsuccess = () => res();
    r.onerror = () => res();
    r.onblocked = () => res();
  });
  await DB.init();
});

describe('条件缓存分档', () => {
  it('公司员工档的改动不会写进玩家搜索档', async () => {
    const st = newStore();
    st.custom.wsMin = 11111;
    st.company.starsMin = 7;

    const co = await waitFor<CondRow>(KEY('company'), (v) => v.custom?.wsMin === 11111);
    expect(co?.custom?.wsMin).toBe(11111);
    expect(co?.company?.starsMin).toBe(7);
    // 搜索档一个字节都还没写
    expect(await read(KEY('search'))).toBeUndefined();
  });

  it('换档读的是那一档自己的条件，改完立刻落库（无防抖，弹窗关掉也不丢）', async () => {
    const st = newStore();
    st.custom.wsMin = 11111;
    await waitFor<CondRow>(KEY('company'), (v) => v.custom?.wsMin === 11111);

    st.setSource('search');
    await settle();
    expect(st.source).toBe('search');
    // 搜索档自己没存过 → 默认不限，不是公司档的 11111
    expect(st.custom.wsMin).toBeNull();

    st.custom.wsMin = 40000;
    st.sys.name = 'st1ckman';
    const se = await waitFor<CondRow>(KEY('search'), (v) => v.custom?.wsMin === 40000);
    expect(se?.custom?.wsMin).toBe(40000);
    expect(se?.sys?.name).toBe('st1ckman');
    // 公司档原样躺着，没被搜索档的写入带走
    expect((await read<CondRow>(KEY('company')))?.custom?.wsMin).toBe(11111);

    // 切回去：公司档自己的条件回来（搜索档的 WS 40000 不会串过来）
    st.setSource('company');
    await settle();
    expect(st.source).toBe('company');
    expect(st.custom.wsMin).toBe(11111);
    expect(st.company.starsMin).toBe(9);   // 公司档没改过星级 = 默认 9★
  });

  it('重开页面：上次用的档 + 两档各自的条件都恢复', async () => {
    const a = newStore();
    a.custom.wsMin = 11111;
    await waitFor<CondRow>(KEY('company'), (v) => v.custom?.wsMin === 11111);
    a.setSource('search');
    await settle();
    a.custom.wsMin = 40000;
    a.limits.maxResults = 25;
    await waitFor<CondRow>(KEY('search'), (v) => v.custom?.wsMin === 40000);
    await settle();

    const b = newStore();
    await b.loadContext();
    await settle();
    expect(b.source).toBe('search');
    expect(b.custom.wsMin).toBe(40000);
    expect(b.limits.maxResults).toBe(25);

    b.setSource('company');
    await settle();
    expect(b.custom.wsMin).toBe(11111);
  });

  it('改一次条件两处都写：IndexedDB + chrome.storage.local 镜像', async () => {
    const st = newStore();
    st.custom.wsMin = 20000;
    await waitFor<CondRow>(KEY('search').replace('search', 'company'), (v) => v.custom?.wsMin === 20000);
    await settle();
    expect((mirror.get(KEY('company')) as CondRow)?.custom?.wsMin).toBe(20000);
    expect((mirror.get(MODE_KEY) as ModeRow)?.source).toBe('company');
  });

  it('IndexedDB 那份落后时，用镜像里更新的那份顶上（弹窗写库被打断也不丢）', async () => {
    // 库里是老值，镜像里是新值（模拟：写 IndexedDB 那次随弹窗关闭被回滚，镜像活了下来）
    await DB.put('settings', { key: KEY('search'), value: { custom: { wsMin: 10000 }, at: 1000 } });
    await DB.put('settings', { key: MODE_KEY, value: { source: 'search', limits: { maxResults: 3, maxDurationMs: 600000 }, at: 1000 } });
    mirror.set(KEY('search'), { custom: { wsMin: 20000 }, at: 2000 });

    const st = newStore();
    await st.loadContext();
    await settle();
    expect(st.source).toBe('search');
    expect(st.custom.wsMin).toBe(20000);
    // 补回 IndexedDB，两边收敛
    expect((await read<CondRow>(KEY('search')))?.custom?.wsMin).toBe(20000);
  });

  it('停止条件的旧单键（headhunt.maxResults / maxDurationMin）不再盖掉库里那份', async () => {
    // 旧版把停止条件另存过一份；如果载入时两处都读，谁后到谁说话，刷新就会还原
    await DB.put('settings', { key: 'headhunt.maxResults', value: 10 });
    await DB.put('settings', { key: 'headhunt.maxDurationMin', value: 10 });
    const a = newStore();
    a.limits.maxResults = 3;
    a.limits.maxDurationMs = 20 * 60_000;
    await waitFor<ModeRow>(MODE_KEY, (v) => v.limits?.maxResults === 3);
    await settle();

    const b = newStore();
    await b.loadContext();
    await settle();
    expect(b.limits.maxResults).toBe(3);
    expect(b.limits.maxDurationMs).toBe(20 * 60_000);
    // 旧的两个键顺手清掉了
    expect(await read('headhunt.maxResults')).toBeUndefined();
    expect(await read('headhunt.maxDurationMin')).toBeUndefined();
  });

  it('旧版单块快照迁移成两档各自的键（迁移后旧键删掉）', async () => {
    await DB.put('settings', {
      key: LEGACY_KEY,
      value: {
        source: 'search',
        company: { starsMin: 8, starsMax: 9, scope: 'industry', companyIds: [], positions: [], tenureMin: null, tenureMax: null, lastActiveHours: 24, typeId: null },
        sys: { name: 'legacy-name' },
        custom: { wsMin: 40000 },
        limits: { maxResults: 30, maxDurationMs: 600000 },
      },
    });

    const st = newStore();
    await st.loadContext();
    await settle();

    expect(await read(LEGACY_KEY)).toBeUndefined();
    expect((await read<CondRow>(KEY('company')))?.company?.starsMin).toBe(8);
    expect((await read<CondRow>(KEY('search')))?.custom?.wsMin).toBe(40000);
    expect((await read<ModeRow>(MODE_KEY))?.source).toBe('search');
    // 当前状态也按迁移后的数据顶上来了
    expect(st.source).toBe('search');
    expect(st.custom.wsMin).toBe(40000);
    expect(st.sys.name).toBe('legacy-name');
  });
});
