// 日志公共模块（logHub）单测：单飞合并 / poke 节流与预算 / 事件广播 / readRange 映射 / dayWindow 口径
// 环境：fake-indexeddb + 假 fetch（同 tests/overview.store.test.ts 模式）
import 'fake-indexeddb/auto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { API } from '../lib/core/api';
import {
  __resetLogHubForTests,
  dayWindow,
  ensureDay,
  ensureRange,
  getLogHubStatus,
  isStale,
  onLogUpdated,
  poke,
  readRange,
  refresh,
} from '../lib/loghub';
import { DB } from '../lib/core/db';
import { setSetting } from '../lib/core/db';

const realDeps = { ...API._deps };
let clockNow = 1_770_000_000_000;
const calls: string[] = [];

const ok = (body: unknown) => ({ ok: true, json: () => Promise.resolve(body) });

/** 挡掉文档加载（catalog 名表等），只放行 /user/log */
function stubFetch(logPages: Array<Array<unknown>> = []): void {
  vi.stubGlobal('fetch', vi.fn((input: unknown) => {
    const url = String(typeof input === 'string' ? input : ((input as Request | undefined)?.url ?? ''));
    calls.push(url);
    if (url.includes('/user/log')) {
      const page = logPages.shift();
      return ok({ log: page ?? [], _metadata: {} });   // 无 prev = 翻到底
    }
    return ok({ error: { code: 1, error: 'mocked-out' } });
  }));
}

beforeEach(async () => {
  calls.length = 0;
  clockNow = 1_770_000_000_000;
  __resetLogHubForTests();
  API._deps = {
    sleep: (ms: number) => { clockNow += ms; return Promise.resolve(); },
    now: () => clockNow,
  };
  stubFetch();
  await DB.init();
  // 状态隔离：coverage / poke 节流戳是持久化键，跨用例泄漏会让「无缺口」分支假命中
  await setSetting('econ:coverage', []);
  await DB.remove('settings', 'loghub:pokeAt');
  await DB.remove('settings', 'loghub:pokePages');
  await DB.init();
  await API.setKey('k');
});

afterEach(() => {
  API._deps = { ...realDeps };
  API._lastCall = 0;
  API._window = [];
  API._gateQueue = Promise.resolve();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.clearAllTimers();
});

const logFetchCalls = (): number => calls.filter((u) => u.includes('/user/log')).length;

const entry = (id: string, tsSec: number) => ({
  id, timestamp: tsSec, details: { id: 0, title: 'Item use Xanax', category: 'Items' },
  data: { item: 206 }, params: {},
});

describe('logHub · dayWindow 口径（D3）', () => {
  it('当日 = UTC 0 点起（本地 08:00 / GMT+8）', () => {
    // 2026-12-07 09:00 GMT+8 = 01:00 UTC
    const w = dayWindow(Date.UTC(2026, 11, 7, 1, 0, 0));
    expect(w.from).toBe(Date.UTC(2026, 11, 7, 0, 0, 0) / 1000);
    expect(w.to).toBe(Date.UTC(2026, 11, 7, 1, 0, 0) / 1000);
  });
});

describe('logHub · ensureRange / ensureDay', () => {
  it('缺口补采：抓取入库、广播 updated、status 更新', async () => {
    stubFetch([[entry('log-1', 1500)]]);
    const events: unknown[] = [];
    onLogUpdated((info) => events.push(info));
    const r = await ensureDay({ reason: 'page' });
    expect(r.fetched).toBe(1);
    expect(logFetchCalls()).toBe(1);
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({ fetched: 1, reason: 'page' });
    const st = getLogHubStatus();
    expect(st.lastSyncAt).not.toBeNull();
    expect(st.coveredTo).not.toBeNull();        // 翻到底 → 整段记覆盖
    expect(st.lastError).toBeNull();
  });

  it('同区间并发合并（单飞）：poke 与 ⟳ 同帧触发只发一轮', async () => {
    const p1 = ensureRange(1000, 2000);
    const p2 = ensureRange(1000, 2000);          // 同 key，pending 期间直接合并
    const [r1, r2] = await Promise.all([p1, p2]);
    expect(r1).toBe(r2);
    expect(logFetchCalls()).toBe(1);
  });

  it('无缺口：0 请求（coverage 命中）', async () => {
    await ensureRange(1000, 2000);               // 先抓一次，记覆盖
    const before = logFetchCalls();
    await ensureRange(1000, 2000);               // 同区间已覆盖
    expect(logFetchCalls()).toBe(before);
  });

  it('readRange：StoredLogRow → RawLogEntry 映射收敛', async () => {
    stubFetch([[entry('log-1', 1700)]]);
    await ensureRange(1000, 2000);
    const rows = await readRange(1000, 2000);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      id: 'log-1', timestamp: 1700,
      details: { title: 'Item use Xanax', category: 'Items' },
      data: { item: 206 },
    });
  });
});

describe('logHub · poke（D2/D1 节流与预算）', () => {
  it('10 分钟节流：第二次 poke 直接跳过（0 请求）', async () => {
    const r1 = await poke();
    expect(r1).not.toBeNull();
    const before = logFetchCalls();
    const r2 = await poke();
    expect(r2).toBeNull();
    expect(logFetchCalls()).toBe(before);
  });

  it('缺口判定（钉住时钟）：覆盖贴着 now → poke 0 请求（开页零请求目标）', async () => {
    const spy = vi.spyOn(Date, 'now').mockReturnValue(1_770_000_000_000);
    await ensureRange(dayWindow().from, dayWindow().to);   // 覆盖整段当日窗口（含当前秒）
    __resetLogHubForTests();
    const before = logFetchCalls();                        // 基线：前置覆盖的那 1 页不算
    const r = await poke();
    expect(r).toBeNull();                                  // 无缺口：落节流戳即返回
    expect(logFetchCalls()).toBe(before);
    spy.mockRestore();
  });

  it('refresh(manual) 无节流：时间推进出现尾部缺口 → 恰好补 1 页', async () => {
    const spy = vi.spyOn(Date, 'now').mockReturnValue(1_770_000_000_000);
    await refresh('manual');                               // 覆盖 [dayFrom, t0]
    const before = logFetchCalls();
    spy.mockReturnValue(1_770_000_000_000 + 120_000);      // 推进 2 分钟 → 尾部缺口
    await refresh('manual');
    expect(logFetchCalls()).toBe(before + 1);
    spy.mockRestore();
  });
});

describe('logHub · 新增计数与重叠余量（2026-12-14）', () => {
  it('同一段重抓：fetched > 0 但 saved = 0（「新增」只认真正入库的新行）', async () => {
    stubFetch([[entry('dedupe-1', 1500)]]);
    const first = await ensureRange(1000, 2000, { force: true });
    expect(first).toMatchObject({ fetched: 1, saved: 1 });
    stubFetch([[entry('dedupe-1', 1500)]]);
    const again = await ensureRange(1000, 2000, { force: true });
    expect(again).toMatchObject({ fetched: 1, saved: 0 });
  });

  it('抓取起点回退 600s 重叠余量：已有 [1000,2000] 时补 [1000,3000] 从 1401 起抓', async () => {
    await ensureRange(1000, 2000);                       // 记覆盖 [1000,2000]
    calls.length = 0;
    await ensureRange(1000, 3000);                       // 缺口 [2001,3000] → 回退到 1401
    expect(calls.some((u) => u.includes('/user/log') && u.includes('from=1401&to=3000'))).toBe(true);
  });

  it('force 整段重抓不回退（从窗口起点抓，窗口外的东西不由这轮负责）', async () => {
    await ensureRange(1000, 3000, { force: true });
    expect(calls.some((u) => u.includes('/user/log') && u.includes('from=1000&to=3000'))).toBe(true);
  });

  it('重叠抓到的旧行不触发 updated 广播（否则后台每 5 分钟让页面白重算一次）', async () => {
    stubFetch([[entry('broadcast-1', 1500)]]);
    await ensureRange(1000, 2000);                       // 新行 → 广播
    const events: unknown[] = [];
    onLogUpdated((info) => events.push(info));
    stubFetch([[entry('broadcast-1', 1500)]]);           // 时间推进后的尾部缺口，只重抓到旧行
    const r = await ensureRange(1000, 2100);
    expect(r.saved).toBe(0);
    expect(events).toHaveLength(0);
  });
});

describe('logHub · 新鲜度（D4）', () => {
  it('覆盖后 isStale = false；从未抓过 = true', async () => {
    expect(isStale()).toBe(true);
    stubFetch([[entry('log-1', Math.floor(Date.now() / 1000) - 60)]]);
    await ensureDay();
    expect(isStale()).toBe(false);
  });
});
