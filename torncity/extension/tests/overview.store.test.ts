// 总仪表盘 store · 请求数契约（docs/总仪表盘/需求文档.md §12.1/§12.5，D9）
// 核心断言：打开页面实时条（bars,cooldowns,status,travel 合并 selection）恰好 1 条；
// 60s 内重开 0 条；手动 ⟳ 恰好 +1 条；驻留（tick）0 条。防实现漂移悄悄加请求。
// 环境：fake-indexeddb + 假 fetch（按 selections 分发）+ API 假时钟注入（同 tests/api.test.ts 模式）。
import 'fake-indexeddb/auto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createPinia, setActivePinia } from 'pinia';
import { API } from '../lib/core/api';
import { defineCache } from '../lib/core/cache';
import { CACHE_POLICIES } from '../lib/core/cachePolicies';
import { useOverviewStore } from '../lib/stores/overview';

const realDeps = { ...API._deps };
const clockStart = 1_770_000_000_000;
let clockNow = clockStart;
const calls: string[] = [];
// 与 store 同 namespace 拿到同一缓存实例（memOf 模块级共享）：测试间清缓存防「60s 命中」跨用例泄漏
const liveCache = defineCache<Record<string, unknown>>('overview:live', CACHE_POLICIES['overview:live']);

const ok = (body: unknown) => ({ ok: true, json: () => Promise.resolve(body) });

function stubFetch(): void {
  vi.stubGlobal('fetch', vi.fn((input: unknown) => {
    const url = String(typeof input === 'string' ? input : ((input as Request | undefined)?.url ?? ''));
    calls.push(url);
    if (url.includes('bars,cooldowns,profile,travel')) {
      return ok({
        energy: { current: 134, maximum: 180, fulltime: 6000 },
        nerve: { current: 5, maximum: 5, fulltime: 0 },
        happy: { current: 640, maximum: 1000, fulltime: 7200 },
        cooldowns: { medical: 0, drug: 300, booster: 600 },
        // F2 实测（2026-12-06）：profile selection 的 status 子对象在响应顶层平铺
        status: { state: 'Okay', until: 0, description: 'In a good condition', details: '', color: 'green' },
        // 实测（2026-12-07）：v1 travel 字段 = {destination, method, timestamp, departed, time_left}，无 arrival_at
        travel: { destination: '', method: '', time_left: 0, timestamp: 0, departed: 0 },
      });
    }
    if (url.includes('battlestats')) {
      return ok({
        strength: 200, defense: 150, speed: 180, dexterity: 120,
        happy: { current: 500, maximum: 1000 }, energy: { maximum: 180 },
        personalstats: { xantaken: 100, busts: 50, refills: 30, offenses: 500, traveltimes: 200 },
        donator: 0,
      });
    }
    if (url.includes('/user/log')) return ok({ log: [], _metadata: {} });   // 空页：翻到底，恰好 1 条
    return ok({ error: { code: 1, error: 'mocked-out' } });                 // 公司数据等：失败且不缓存
  }));
}

const liveCalls = (): number => calls.filter((u) => u.includes('bars,cooldowns,profile,travel')).length;

beforeEach(async () => {
  calls.length = 0;
  clockNow = clockStart;
  await liveCache.invalidate();
  setActivePinia(createPinia());
  API._deps = {
    sleep: (ms: number) => { clockNow += ms; return Promise.resolve(); },
    now: () => clockNow,
  };
  stubFetch();
  await API.setKey('k');
});

afterEach(() => {
  API._deps = { ...realDeps };
  API._lastCall = 0;
  API._window = [];
  API._gateQueue = Promise.resolve();
  API.onRateLimit = null;
  vi.unstubAllGlobals();
  vi.clearAllTimers();
});

/** 等待 init 的 fire-and-forget 分支（闸门 / 实时条）走到终态 */
async function settle(s: ReturnType<typeof useOverviewStore>): Promise<void> {
  await vi.waitFor(() => expect(s.gatesDone).toBe(true), { timeout: 8000 });
  await vi.waitFor(() => expect(s.live !== null || s.liveError !== null).toBe(true), { timeout: 8000 });
}

describe('总仪表盘 store · 请求数契约（§12.1）', () => {
  it('打开页面：实时条恰好 1 条（合并 selection；状态条解析成功）', async () => {
    const s = useOverviewStore();
    await s.init();
    await settle(s);
    expect(liveCalls()).toBe(1);
    expect(s.live?.state).toBe('Okay');
    expect(s.live?.cds.drug).toBe(300);
    expect(s.liveError).toBeNull();
    s.stopTick();
  }, 15_000);

  it('60s 内重开页面：实时条仍 1 条（overview:live 缓存命中，0 新增）', async () => {
    const first = useOverviewStore();
    await first.init();
    await settle(first);
    first.stopTick();
    expect(liveCalls()).toBe(1);

    const second = useOverviewStore();     // 同 pinia / 同缓存域 = 「60s 内重开」
    await second.init();
    await settle(second);
    second.stopTick();
    expect(liveCalls()).toBe(1);
    // 重开后的本地视图仍然有数据（缓存回放 + 本地管道）
    expect(second.local).not.toBeNull();
  });

  it('手动 ⟳：实时条恰好 +1 条（强刷绕缓存）', async () => {
    const s = useOverviewStore();
    await s.init();
    await settle(s);
    expect(liveCalls()).toBe(1);
    await s.refresh();
    expect(liveCalls()).toBe(2);
    s.stopTick();
  });

  it('驻留：tick 走 2 秒不发任何请求（D9 不轮询）', async () => {
    const s = useOverviewStore();
    await s.init();
    await settle(s);
    const before = calls.length;
    s.startTick();
    await new Promise((r) => setTimeout(r, 2100));
    expect(calls.length).toBe(before);
    s.stopTick();
  });

  it('状态联动（D10）：Traveling 时 paused = true，落地数据照常', async () => {
    const s = useOverviewStore();
    await s.init();
    await settle(s);
    expect(s.paused).toBe(false);          // Okay
    if (!s.live) throw new Error('init 后 live 应已就位');
    s.live = {
      ...s.live,
      state: 'Traveling',
      travel: { destination: 'Mexico', timeLeftSec: 1200, arrivalSec: Math.floor(Date.now() / 1000) + 1200, departedSec: Math.floor(Date.now() / 1000) + 300 },
    };
    expect(s.paused).toBe(true);
    s.stopTick();
  });

  it('travel 解析（2026-12-07 在飞实测）：落地时刻读 timestamp（无 arrival_at 字段），进度条数据齐备', async () => {
    // 在飞响应原样（单/合并 selection 返回一致）：timestamp = 落地时刻，departed = 出发时刻
    vi.stubGlobal('fetch', vi.fn((input: unknown) => {
      const url = String(typeof input === 'string' ? input : ((input as Request | undefined)?.url ?? ''));
      if (url.includes('bars,cooldowns,profile,travel')) {
        return ok({
          energy: { current: 35, maximum: 150, fulltime: 13489 },
          nerve: { current: 25, maximum: 115, fulltime: 26989 },
          happy: { current: 4767, maximum: 5025, fulltime: 46489 },
          cooldowns: { drug: 21442, medical: 0, booster: 35050 },
          status: { description: 'Traveling from Torn to Switzerland', details: '', state: 'Traveling', color: 'blue', until: 0 },
          travel: { destination: 'Switzerland', method: 'Airstrip', timestamp: 1_770_003_600, departed: 1_770_000_000, time_left: 3600 },
        });
      }
      if (url.includes('/user/log')) return ok({ log: [], _metadata: {} });
      return ok({ error: { code: 1, error: 'mocked-out' } });
    }));
    await liveCache.invalidate();
    const s = useOverviewStore();
    await s.init();
    await settle(s);
    expect(s.live?.state).toBe('Traveling');
    expect(s.paused).toBe(true);
    expect(s.live?.travel?.arrivalSec).toBe(1_770_003_600);   // 此前读 arrival_at 恒 0 → 进度条永不显示
    expect(s.live?.travel?.departedSec).toBe(1_770_000_000);
    expect(s.live?.travel?.timeLeftSec).toBe(3600);
    s.stopTick();
  });
});

// 首屏快照预填（docs/总仪表盘/首屏快照-技术方案.md §8）
// 要守住两件事：① 有快照时首帧就有 live/local；② **请求行为完全不变**（打开仍恰好 1 条）
describe('总仪表盘 store · 首屏快照预填', () => {
  function stubSnapshot(live: unknown, local: unknown, at: number): void {
    // 真实快照是完整 OverviewLocal 序列化而来；这里给局部夹具补默认嵌套对象，
    // 避免 readSnapshot 的结构探测（防 refills 漂移渲染 NaN）把简化夹具当损坏快照丢弃。
    // 传入字段后置覆盖，测试只写自己关心的字段即可。
    const fullLocal = {
      refills: { energy: { count: 0, points: 0 }, nerve: { count: 0, points: 0 } },
      crime: { cashNet: 0, itemValue: 0, total: 0, nerve: 0 },
      drugs: { xan: 0, ext: 0, total: 0 },
      nerve: { crime: 0, bust: 0, total: 0 },
      income: { net: 0 },
      ...(local as Record<string, unknown>),
    };
    const m = new Map<string, string>();
    m.set('tcm.firstPaint.overview', JSON.stringify({ v: 1, at, live, local: fullLocal }));
    vi.stubGlobal('localStorage', {
      get length() { return m.size; },
      clear: () => m.clear(),
      getItem: (k: string) => m.get(k) ?? null,
      key: (i: number) => [...m.keys()][i] ?? null,
      removeItem: (k: string) => { m.delete(k); },
      setItem: (k: string, v: string) => { m.set(k, String(v)); },
    });
  }

  it('有快照：首帧即有 live/local，打开仍恰好 1 条请求，数据到达后撤掉陈旧标记', async () => {
    const realNow = Date.now();
    const snapLive = {
      at: realNow - 5 * 60_000,
      state: 'Okay', stateUntilSec: null, color: 'green', description: 'In a good condition',
      travel: null,
      cds: { medical: 0, drug: 300, booster: 600 },
      bars: {
        energy: { cur: 100, max: 180, fullSec: 4800 },
        nerve: { cur: 5, max: 5, fullSec: 0 },
        happy: { cur: 500, max: 1000, fullSec: 7200 },
      },
      serverTimeSec: Math.floor(realNow / 1000) - 300,
    };
    const snapLocal = { flyProfit: 999, trips: 2, busts: 3, income: { net: 100 } };
    stubSnapshot(snapLive, snapLocal, realNow - 5 * 60_000);

    const s = useOverviewStore();
    // init 之前：预填已生效（这是「首帧不出现空态」的全部依据）
    expect(s.live).not.toBeNull();
    expect(s.live?.state).toBe('Okay');
    expect(s.local?.flyProfit).toBe(999);
    expect(s.stale).toBe(true);
    expect(s.localPrefilled).toBe(true);

    await s.init();
    await settle(s);

    expect(liveCalls()).toBe(1);      // 预填只影响显示，不改变请求行为
    expect(s.stale).toBe(false);      // 真实数据到达 → 陈旧标记撤销
    expect(s.localReady).toBe(true);
    expect(s.localPrefilled).toBe(false);
    s.stopTick();
  }, 15_000);

  it('快照里的住院已过期：首帧按 Okay 渲染，不显示「住院中」', () => {
    const realNow = Date.now();
    stubSnapshot({
      at: realNow - 30 * 60_000,
      state: 'Hospital', stateUntilSec: Math.floor(realNow / 1000) - 600,
      color: 'red', description: 'In hospital', travel: null,
      cds: { medical: 0, drug: 0, booster: 0 },
      bars: {
        energy: { cur: 10, max: 180, fullSec: 9000 },
        nerve: { cur: 1, max: 5, fullSec: 800 },
        happy: { cur: 100, max: 1000, fullSec: 20000 },
      },
      serverTimeSec: Math.floor(realNow / 1000) - 1800,
    }, { flyProfit: 0 }, realNow - 30 * 60_000);

    const s = useOverviewStore();
    expect(s.live?.state).toBe('Okay');          // 清洗过，不是 Hospital
    expect(s.live?.stateUntilSec).toBeNull();
    s.stopTick();
  });

  it('没有快照：行为与改动前一致（local 在读库完成前为 null，走骨架）', async () => {
    const s = useOverviewStore();
    expect(s.live).toBeNull();
    expect(s.stale).toBe(false);
    expect(s.local).toBeNull();                  // 读库未完成 → 不渲染零值
    await s.init();
    await settle(s);
    expect(s.localReady).toBe(true);
    expect(s.local).not.toBeNull();
    expect(liveCalls()).toBe(1);
    s.stopTick();
  }, 15_000);
});

// 账本断档提示口径（2026-12-07 修复：此前用「最后一条日志时刻」，在飞/不操作时必然误报，
// 且刷新永远消不掉；改为 loghub 的 coveredTo「已抓取覆盖到的时刻」）
describe('总仪表盘 store · 账本新鲜度口径', () => {
  it('无日志但 coverage 已覆盖到当前：logStale = false（不该因「没新日志」误报断档）', async () => {
    const { setSetting } = await import('../lib/core/db');
    const { ensureDay, isStale: isLogHubStale, __resetLogHubForTests } = await import('../lib/loghub');
    await setSetting('econ:coverage', []);
    __resetLogHubForTests();
    expect(isLogHubStale()).toBe(true);                    // 从未抓过 = 断档

    // 种一条覆盖到现在的区间（模拟「抓过了，只是没有新日志」）
    const nowSec = Math.floor(Date.now() / 1000);
    await setSetting('econ:coverage', [{ from: nowSec - 3600, to: nowSec }]);
    await ensureDay({ reason: 'manual' });                  // 触发 refreshCoveredTo
    expect(isLogHubStale()).toBe(false);

    const s = useOverviewStore();
    await s.init();
    await settle(s);
    // 日志是空的（stubFetch 返回空页）→ coveredAt 仍为 null，但告警不该亮
    expect(s.local?.income.coveredAt).toBeFalsy();
    expect(s.logStale).toBe(false);
    s.stopTick();
  }, 15_000);
});
