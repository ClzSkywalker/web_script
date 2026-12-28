// NPC Loot 域 · LZPT 客户端契约（技术文档 §3.1 / §9.2）：注入假 fetch / 假 sleep
/* eslint-disable @typescript-eslint/require-await */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  LZPT_MIN_GAP_MS, LZPT_RETRY_DELAY_MS, LZPT_TIMEOUT_MS, LZPT_URL, LzptError, _resetLzptClient, fetchLzptLoot, lzptDeps, lzptErrorText,
} from '../lib/npc-loot';
import { must } from './must';

const NOW = 1_800_000_000;
const okBody = () => ({
  time: { clear: 0, current: NOW, attack: false },
  npcs: { 4: { name: 'Duke', hosp_out: NOW - 250 * 60, next: true, life: { current: 5_500_000, max: 5_500_000 } } },
  order: [4],
});
const okRes = (body: unknown = okBody()) => ({ ok: true, status: 200, json: async () => body }) as unknown as Response;
const httpErr = (status: number) => ({ ok: false, status, json: async () => ({}) }) as unknown as Response;
const abortError = () => { const e = new Error('aborted'); e.name = 'AbortError'; return e; };

const orig = { fetch: lzptDeps.fetch, sleep: lzptDeps.sleep, now: lzptDeps.now };
const sleeps: number[] = [];
let calls: { url: string; init?: RequestInit }[] = [];
let fetchImpl: (url: string, init?: RequestInit) => Promise<Response>;

beforeEach(() => {
  _resetLzptClient();
  sleeps.length = 0;
  calls = [];
  lzptDeps.sleep = async (ms: number) => { sleeps.push(ms); };
  fetchImpl = async () => okRes();
  lzptDeps.fetch = (url: string, init?: RequestInit) => {
    calls.push({ url, init });
    return fetchImpl(url, init);
  };
});

afterEach(() => {
  Object.assign(lzptDeps, orig);
  _resetLzptClient();
});

describe('fetchLzptLoot 正常路径', () => {
  it('GET https://api.lzpt.io/loot；Accept/json、no-store、credentials omit、带 AbortSignal；解析成功', async () => {
    const loot = await fetchLzptLoot();
    expect(calls).toHaveLength(1);
    const c = must(calls[0]);
    expect(c.url).toBe(LZPT_URL);
    expect(c.init?.method).toBe('GET');
    expect(c.init?.headers).toEqual({ Accept: 'application/json' });
    expect(c.init?.cache).toBe('no-store');
    expect(c.init?.credentials).toBe('omit');
    expect(c.init?.signal).toBeInstanceOf(AbortSignal);
    expect(loot.order).toEqual([4]);
    expect(must(loot.npcs[4]).name).toBe('Duke');
    expect(sleeps).toEqual([]);
    expect(LZPT_TIMEOUT_MS).toBe(8_000);
  });

  it('单飞：并发两次只发 1 次请求且返回同一 promise；结束后可再次请求', async () => {
    let release!: (r: Response) => void;
    fetchImpl = () => new Promise<Response>((resolve) => { release = resolve; });
    const p1 = fetchLzptLoot();
    const p2 = fetchLzptLoot();
    expect(p2).toBe(p1);
    expect(calls).toHaveLength(1);
    release(okRes());
    await expect(p1).resolves.toMatchObject({ order: [4] });
    fetchImpl = async () => okRes();
    await fetchLzptLoot();
    expect(calls).toHaveLength(2);
  });
});

describe('失败分类与重试', () => {
  it('网络错误重试 1 次即成功（间隔 800ms）', async () => {
    let n = 0;
    fetchImpl = async () => { n++; if (n === 1) throw new Error('boom'); return okRes(); };
    await expect(fetchLzptLoot()).resolves.toMatchObject({ order: [4] });
    expect(n).toBe(2);
    expect(sleeps).toEqual([LZPT_RETRY_DELAY_MS]);
  });

  it('网络两次失败 → LzptError(network)；只重试一次', async () => {
    fetchImpl = async () => { throw new Error('down'); };
    await expect(fetchLzptLoot()).rejects.toMatchObject({ name: 'LzptError', kind: 'network' });
    expect(calls).toHaveLength(2);
  });

  it('超时（AbortError）不重试（避免 2×超时）→ kind timeout', async () => {
    fetchImpl = async () => { throw abortError(); };
    await expect(fetchLzptLoot()).rejects.toMatchObject({ kind: 'timeout' });
    expect(calls).toHaveLength(1);
    expect(sleeps).toEqual([]);
  });

  it('5xx 重试 1 次；429 → rate（冷却、不重试）；403 不重试', async () => {
    let n = 0;
    fetchImpl = async () => { n++; return n === 1 ? httpErr(503) : okRes(); };
    await expect(fetchLzptLoot()).resolves.toBeTruthy();
    expect(calls).toHaveLength(2);

    _resetLzptClient();
    calls = [];
    fetchImpl = async () => httpErr(429);
    await expect(fetchLzptLoot()).rejects.toMatchObject({ kind: 'rate', status: 429 });
    expect(calls).toHaveLength(1); // 429 不重试：立刻再打只会继续被限

    _resetLzptClient();
    calls = [];
    fetchImpl = async () => httpErr(403);
    await expect(fetchLzptLoot()).rejects.toMatchObject({ kind: 'http', status: 403 });
    expect(calls).toHaveLength(1);
  });

  it('429 后进入冷却：冷却期内再请求直接拒（不发网络）', async () => {
    lzptDeps.now = () => NOW;
    fetchImpl = async () => httpErr(429);
    await expect(fetchLzptLoot()).rejects.toMatchObject({ kind: 'rate' });
    expect(calls).toHaveLength(1);

    // 冷却期内：不再打网络
    calls = [];
    await expect(fetchLzptLoot()).rejects.toMatchObject({ kind: 'rate' });
    expect(calls).toHaveLength(0);
  });

  it('两次请求之间至少隔 LZPT_MIN_GAP_MS（不给免费社区服务打太密）', async () => {
    lzptDeps.now = () => NOW;
    await expect(fetchLzptLoot()).resolves.toBeTruthy();
    expect(calls).toHaveLength(1);
    // 紧接着再来一次 → 先补一个最小间隔
    await expect(fetchLzptLoot()).resolves.toBeTruthy();
    expect(calls).toHaveLength(2);
    expect(sleeps).toContain(LZPT_MIN_GAP_MS);
  });

  it('parse：响应结构异常 → kind parse、不重试；JSON 解析失败同样 parse', async () => {
    fetchImpl = async () => okRes({ time: null });
    await expect(fetchLzptLoot()).rejects.toMatchObject({ kind: 'parse' });
    expect(calls).toHaveLength(1);

    _resetLzptClient();
    calls = [];
    fetchImpl = async () => ({ ok: true, status: 200, json: async () => { throw new Error('bad json'); } }) as unknown as Response;
    await expect(fetchLzptLoot()).rejects.toMatchObject({ kind: 'parse' });
    expect(calls).toHaveLength(1);
  });

  it('lzptErrorText 简短中文', () => {
    expect(lzptErrorText(new LzptError('timeout', 'x'))).toBe('LZPT 请求超时');
    expect(lzptErrorText(new LzptError('http', 'x', 503))).toBe('LZPT HTTP 503');
    expect(lzptErrorText(new LzptError('http', 'x'))).toBe('LZPT HTTP ?');
    expect(lzptErrorText(new LzptError('parse', 'x'))).toBe('LZPT 响应结构异常');
    expect(lzptErrorText(new LzptError('network', 'x'))).toBe('LZPT 网络错误');
    expect(lzptErrorText(new Error('boom'))).toBe('boom');
  });
});
