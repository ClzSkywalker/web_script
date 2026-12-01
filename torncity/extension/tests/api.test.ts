// core/api 的行为契约：串行时隙 / code 5 退避 / 错误码映射 / 网络重试 / 跨上下文共享窗口
// 这是唯一决定「会不会超出官方 100 次/分」的模块，属于合规关键路径——此前零测试。
// 时间与等待通过 API._deps 注入假时钟：sleep 推进时钟，等价于真实等待既消耗时间又消耗配额。
import { afterEach, describe, expect, it, vi } from 'vitest';
import { API, ApiError } from '../lib/core/api';
import { CONFIG } from '../lib/core/config';

const realDeps = { ...API._deps };

/** 假时钟：sleep(ms) 推进 clock，便于断言间隔与退避序列 */
function clock(start = 1_700_000_000_000) {
  const sleeps: number[] = [];
  let now = start;
  API._deps = {
    sleep: (ms: number) => { sleeps.push(ms); now += ms; return Promise.resolve(); },
    now: () => now,
  };
  return { sleeps, advance: (ms: number) => { now += ms; } };
}

/** 依次返回预设响应（用尽后重复最后一个） */
function stubFetch(handler: (call: number) => { body?: unknown; throw?: Error }) {
  let call = 0;
  const fetchMock = vi.fn(() => {
    const r = handler(call++);
    if (r.throw) return Promise.reject(r.throw);
    return Promise.resolve({ ok: true, json: () => Promise.resolve(r.body ?? {}) });
  });
  vi.stubGlobal('fetch', fetchMock);
  return fetchMock;
}

afterEach(() => {
  API._deps = { ...realDeps };
  API._lastCall = 0;
  API._window = [];
  API.onRateLimit = null;
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('API · 串行时隙', () => {
  it('两次请求之间至少间隔 MIN_REQUEST_INTERVAL_MS（并发调用也不穿透）', async () => {
    const { sleeps } = clock();
    stubFetch(() => ({ body: { ok: 1 } }));
    await API.setKey('k');
    await Promise.all([API.raw('user', 'basic'), API.raw('user', 'basic'), API.raw('user', 'basic')]);
    // 第一次预约的槽位就是 now + 670；后续每次再推 670
    expect(sleeps.filter((ms) => ms === CONFIG.MIN_REQUEST_INTERVAL_MS).length).toBeGreaterThanOrEqual(2);
  });
});

describe('API · 错误码映射', () => {
  it('code 2 → BAD_KEY', async () => {
    clock();
    stubFetch(() => ({ body: { error: { code: 2, error: 'Incorrect key' } } }));
    await API.setKey('k');
    await expect(API.v2('/user/log')).rejects.toMatchObject({ kind: 'BAD_KEY', code: 2 });
  });

  it('code 7 / 16 → NO_ACCESS，并保留官方文案', async () => {
    clock();
    await API.setKey('k');
    stubFetch(() => ({ body: { error: { code: 16, error: 'Access level of this key is not high enough' } } }));
    const e = await API.raw('user', 'log').catch((x: unknown) => x);
    expect(e).toBeInstanceOf(ApiError);
    expect(e).toMatchObject({ kind: 'NO_ACCESS', code: 16 });
    expect((e as ApiError).message).toContain('Access level');
  });

  it('其他官方错误码 → API', async () => {
    clock();
    await API.setKey('k');
    stubFetch(() => ({ body: { error: { code: 13, error: 'Something went wrong' } } }));
    await expect(API.raw('user', 'basic')).rejects.toMatchObject({ kind: 'API', code: 13 });
  });

  it('未配置 key → NO_KEY，且不发请求', async () => {
    clock();
    const f = stubFetch(() => ({ body: {} }));
    await API.setKey(null);
    await expect(API.raw('user', 'basic')).rejects.toMatchObject({ kind: 'NO_KEY' });
    expect(f).not.toHaveBeenCalled();
  });
});

describe('API · code 5 退避', () => {
  it('退避 10s×序号 递增重试 5 次后抛 RATE（不再无限重试）', async () => {
    const { sleeps } = clock();
    const f = stubFetch(() => ({ body: { error: { code: 5, error: 'Too many requests' } } }));
    await API.setKey('k');
    await expect(API.raw('user', 'basic')).rejects.toMatchObject({ kind: 'RATE', code: 5 });

    expect(f).toHaveBeenCalledTimes(CONFIG.RATE_MAX_RETRIES + 1);
    const backoffs = sleeps.filter((ms) => ms % CONFIG.RATE_ERROR_BACKOFF_MS === 0 && ms >= CONFIG.RATE_ERROR_BACKOFF_MS);
    expect(backoffs).toEqual([1, 2, 3, 4, 5].map((n) => n * CONFIG.RATE_ERROR_BACKOFF_MS));
  });

  it('限速回调通知 UI（秒/第几次/上限）', async () => {
    clock();
    const seen: Array<[number, number, number]> = [];
    API.onRateLimit = (sec, retry, max) => seen.push([sec, retry, max]);
    stubFetch(() => ({ body: { error: { code: 5, error: 'Too many requests' } } }));
    await API.setKey('k');
    await API.raw('user', 'basic').catch(() => null);
    expect(seen[0]).toEqual([10, 1, CONFIG.RATE_MAX_RETRIES]);
    API.onRateLimit = null;
  });
});

describe('API · 网络失败', () => {
  it('网络错误重试 NETWORK_MAX_RETRIES 次后快速失败', async () => {
    clock();
    const f = stubFetch(() => ({ throw: new Error('boom') }));
    await API.setKey('k');
    await expect(API.raw('user', 'basic')).rejects.toMatchObject({ kind: 'NETWORK' });
    expect(f).toHaveBeenCalledTimes(CONFIG.NETWORK_MAX_RETRIES + 1);
  });
});

describe('API · 跨上下文共享 60s 窗口', () => {
  /** 假 chrome.storage.session：模拟另一个上下文已经用掉的配额 */
  function stubSession(seed: number[]) {
    const rows: Record<string, unknown> = { 'api:reqWindow': seed };
    vi.stubGlobal('chrome', {
      storage: {
        session: {
          get: (k: string) => Promise.resolve({ [k]: rows[k] }),
          set: (o: Record<string, unknown>) => { Object.assign(rows, o); return Promise.resolve(); },
        },
      },
    });
    return { rows };
  }

  it('窗口达到共享上限时先等待最老一条滑出，再发请求', async () => {
    const start = 1_700_000_000_000;
    const { rows } = stubSession(Array.from({ length: CONFIG.RATE_LIMIT_SHARED_CAP }, () => start - 1_000));
    const { sleeps } = clock(start);
    const f = stubFetch(() => ({ body: { ok: 1 } }));
    await API.setKey('k');
    await API.raw('user', 'basic');

    // 等待 ≈ 60s − 已过 1s + 50ms 余量
    const longWait = sleeps.find((ms) => ms > 50_000);
    expect(longWait).toBeGreaterThan(58_000);
    expect(longWait).toBeLessThanOrEqual(59_200);
    expect(f).toHaveBeenCalledTimes(1);
    // 本次请求被记进共享窗口（另一个上下文能看到）
    const window = rows['api:reqWindow'] as number[];
    expect(window.length).toBeGreaterThanOrEqual(1);
  });

  it('未达上限时直接放行，且把本次请求写回共享窗口', async () => {
    const start = 1_700_000_000_000;
    const { rows } = stubSession([]);
    const { sleeps } = clock(start);
    stubFetch(() => ({ body: { ok: 1 } }));
    await API.setKey('k');
    await API.raw('user', 'basic');
    expect(sleeps.some((ms) => ms > 50_000)).toBe(false);
    expect((rows['api:reqWindow'] as number[]).length).toBe(1);
  });
});
