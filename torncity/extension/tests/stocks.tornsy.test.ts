// 股票域 · Tornsy 客户端契约（技术文档 §3.2 / §4.6 风格：注入假 fetch / 假时钟）
/* eslint-disable @typescript-eslint/require-await, @typescript-eslint/no-unused-vars */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  _resetTornsyClient, fetchTornsyDaily, MIN_DAILY_BARS, TORNSY_MIN_GAP_MS, TORNSY_RATE_COOLDOWN_MS,
  TORNSY_RETRY_DELAY_MS, tornsyDeps, TornsyError,
} from '../lib/stocks';

const T0 = 1700000000;
const okBody = (n = 40) => ({
  data: Array.from({ length: n }, (_, i) => [T0 + i * 86400, 100, 101, 99, 100 + i * 0.1, 1000]),
});
const okRes = (n = 40) => ({ ok: true, status: 200, json: async () => okBody(n) }) as unknown as Response;

let clock = 1_000_000;
const sleeps: number[] = [];
const callTimes: number[] = [];
let fetchImpl: (url: string, init?: RequestInit) => Promise<Response>;
const deps = tornsyDeps;
const orig = { fetch: tornsyDeps.fetch, now: tornsyDeps.now, sleep: tornsyDeps.sleep };

beforeEach(() => {
  _resetTornsyClient();
  clock = 1_000_000;
  sleeps.length = 0;
  callTimes.length = 0;
  tornsyDeps.now = () => clock;
  tornsyDeps.sleep = async (ms: number) => {
    sleeps.push(ms);
    clock += ms;
  };
  fetchImpl = async () => okRes();
  tornsyDeps.fetch = (url: string, init?: RequestInit) => {
    callTimes.push(clock);
    return fetchImpl(url, init);
  };
});

afterEach(() => {
  Object.assign(tornsyDeps, orig);
  _resetTornsyClient();
});

describe('fetchTornsyDaily 正常路径', () => {
  it('GET /api/{sym}?interval=d1&limit=2000；解析为升序日线；代码统一大写', async () => {
    let seenUrl = '';
    fetchImpl = async (url) => { seenUrl = url; return okRes(40); };
    const bars = await fetchTornsyDaily('tsb');
    expect(seenUrl).toBe('https://tornsy.com/api/TSB?interval=d1&limit=2000');
    expect(bars.length).toBe(40);
    expect(bars[0].t).toBe(T0);
    expect(bars[39].t).toBe(T0 + 39 * 86400);
  });

  it('串行 + 间隔 ≥300ms：并发两次调用，第二次在第一次之后且相隔 ≥300ms', async () => {
    fetchImpl = async () => { await new Promise((r) => setTimeout(r, 5)); return okRes(); };
    await Promise.all([fetchTornsyDaily('TSB'), fetchTornsyDaily('SYM')]);
    expect(callTimes.length).toBe(2);
    expect(callTimes[1] - callTimes[0]).toBeGreaterThanOrEqual(TORNSY_MIN_GAP_MS);
    expect(sleeps).toContain(TORNSY_MIN_GAP_MS);
  });
});

describe('失败分类与重试', () => {
  it('网络错误重试 1 次即成功', async () => {
    let calls = 0;
    fetchImpl = async () => {
      calls++;
      if (calls === 1) throw new Error('boom');
      return okRes();
    };
    const bars = await fetchTornsyDaily('TSB');
    expect(bars.length).toBe(40);
    expect(calls).toBe(2);
    expect(sleeps).toContain(TORNSY_RETRY_DELAY_MS);
  });

  it('两次都失败 → TornsyError(network)；只重试一次', async () => {
    let calls = 0;
    fetchImpl = async () => { calls++; throw new Error('down'); };
    await expect(fetchTornsyDaily('TSB')).rejects.toMatchObject({ name: 'TornsyError', kind: 'network' });
    expect(calls).toBe(2);
  });

  it('5xx 重试；4xx 不重试', async () => {
    let calls = 0;
    fetchImpl = async () => { calls++; return { ok: false, status: 503, json: async () => ({}) } as unknown as Response; };
    await expect(fetchTornsyDaily('TSB')).rejects.toMatchObject({ kind: 'http', status: 503 });
    expect(calls).toBe(2);

    calls = 0;
    fetchImpl = async () => { calls++; return { ok: false, status: 404, json: async () => ({}) } as unknown as Response; };
    await expect(fetchTornsyDaily('TSB')).rejects.toMatchObject({ kind: 'http', status: 404 });
    expect(calls).toBe(1);
  });

  it('429 → rate + 冷却 60s：冷却期内再调直接抛 rate、不再打网络', async () => {
    let calls = 0;
    fetchImpl = async () => { calls++; return { ok: false, status: 429, json: async () => ({}) } as unknown as Response; };
    await expect(fetchTornsyDaily('TSB')).rejects.toMatchObject({ kind: 'rate' });
    expect(calls).toBe(1);
    clock += TORNSY_RATE_COOLDOWN_MS - 1000;
    await expect(fetchTornsyDaily('SYM')).rejects.toMatchObject({ kind: 'rate' });
    expect(calls).toBe(1);
    clock += 2000; // 过冷却期
    fetchImpl = async () => okRes();
    await expect(fetchTornsyDaily('SYM')).resolves.toHaveLength(40);
  });

  it('解析失败：data 非数组 / 日线 < 30 根 / 非 JSON → parse（不重试）', async () => {
    let calls = 0;
    fetchImpl = async () => { calls++; return { ok: true, status: 200, json: async () => ({ data: 'x' }) } as unknown as Response; };
    await expect(fetchTornsyDaily('TSB')).rejects.toMatchObject({ kind: 'parse' });
    expect(calls).toBe(1);

    fetchImpl = async () => okRes(MIN_DAILY_BARS - 1);
    await expect(fetchTornsyDaily('TSB')).rejects.toMatchObject({ kind: 'parse' });

    fetchImpl = async () => ({ ok: true, status: 200, json: async () => { throw new Error('bad json'); } }) as unknown as Response;
    await expect(fetchTornsyDaily('TSB')).rejects.toMatchObject({ kind: 'parse' });
    expect(calls).toBe(1);
  });

  it('空代码 → parse 错误', async () => {
    await expect(fetchTornsyDaily('  ')).rejects.toBeInstanceOf(TornsyError);
  });
});
