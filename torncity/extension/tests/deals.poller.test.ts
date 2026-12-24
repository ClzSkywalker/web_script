// 轮询到期时刻回归：429 / 闸门拒收后没取到数据，不能把 lastScannedAt 推进；
// 配额保险丝只拦无 targets 的整池轮——页面节拍（带 targets）在稳态占用贴 80% 线时必须照常扫描，
// 否则拉长公式钉在 80% 线的稳态会被拦掉一半的拍、实际周期拖慢近一倍（15s 配置实测慢一分钟的主因之一）。
import 'fake-indexeddb/auto';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { DB } from '../lib/core/db';
import {
  EMPTY_META, _resetW3bKeySuspend, fillerGate, fullGate, loadMeta, resetSeenForItem, runDealsTick, w3bKeyStore,
} from '../lib/deals';

afterEach(() => {
  vi.unstubAllGlobals();
});

/** 把 filler 滚动窗口灌到 ≥80% 安全线（匿名 cap 540 × 0.8 = 432）。
 *  注意：本 describe 必须排在「429 中断」用例之前——那个用例会 suspendBuckets 1s，而
 *  BucketGate.suspendUntil 只能延后挂起、不能提前解除，挂在后面窗口就灌不进去了。 */
async function fillFillerWindow(count: number): Promise<void> {
  for (let i = 0; i < count; i++) await fillerGate.tryAdmit(540);
}

/** 把 full 滚动窗口灌到指定用量（匿名 cap 54）：预算过半回落测试用 */
async function fillFullWindow(target: number): Promise<void> {
  const cur = await fullGate.usage();
  for (let i = cur; i < target; i++) await fullGate.tryAdmit(54);
}

/** 双物品种子：206 粗筛必命中（低价巨量），207 探针响应延迟 delayMs（用于观察批次尾巴） */
async function seedTwoItems(): Promise<void> {
  const old = Date.now() - 60_000;
  await DB.put('deals_items', {
    itemId: 206, profileId: 'A', notify: 'inherit', ovOn: false,
    ignoredSellers: [], addedAt: old,
  });
  await DB.put('deals_items', {
    itemId: 207, profileId: 'A', notify: 'inherit', ovOn: false,
    ignoredSellers: [], addedAt: old,
  });
  await DB.put('deals_meta', { ...EMPTY_META, lastScannedAt: { 206: old, 207: old } });
}

const SEC = Math.floor(Date.now() / 1000);

/** fetch 桩：按 URL 打标记录调用顺序与时点；filler:207 延迟 delayMs 返回（制造可观测的批次尾巴） */
function stubTwoItemFetch(calls: string[], times: Record<string, number>, t207res: { v: number }, delayMs: number): void {
  vi.stubGlobal('fetch', vi.fn((input: RequestInfo | URL) => {
    const url = String(input);
    const id = /marketplace\/(\d+)/.exec(url)?.[1] ?? '?';
    const tag = `${url.includes('filler=1') ? 'filler' : 'full'}:${id}`;
    calls.push(tag);
    times[tag] = Date.now();
    const body = tag === 'filler:206'
      ? { listings: [{ price: 1, quantity: 100000 }] }
      : tag === 'filler:207'
        ? { listings: [] }
        : {
            item_id: id, item_name: `Item ${id}`, market_price: 40, bazaar_average: 45,
            total_count: 1,
            listings: [{ id: 1, player_id: 123, player_name: 'Fake', quantity: 100000, price: 1, last_checked: SEC, content_updated: SEC }],
          };
    return new Promise<Response>((resolve) => setTimeout(() => {
      if (tag === 'filler:207') t207res.v = Date.now();
      resolve(new Response(JSON.stringify(body), { status: 200 }));
    }, tag === 'filler:207' ? delayMs : 0));                      // 只延迟 207 的探针；206 立即返回才能先命中
  }));
}

describe('runDealsTick · 命中即查', () => {
  it('粗筛命中后立即精查：full 请求不等整批粗筛跑完', async () => {
    await DB.init();
    await DB.clearAll();
    await seedTwoItems();
    const calls: string[] = [];
    const times: Record<string, number> = {};
    const t207res = { v: Infinity };
    stubTwoItemFetch(calls, times, t207res, 300);

    const r = await runDealsTick({ fromPage: true, targets: [206, 207] });
    expect(r.skipped).toBeUndefined();
    expect(r.scanned).toBe(2);
    expect(calls).toContain('full:206');
    expect(times['full:206']).toBeLessThan(t207res.v);          // 核心：full 在 207 探针返回前就已发出
    expect((await loadMeta()).listings[206]).toBeTruthy();
  });

  it('full 预算过半（此处已耗尽）时回落：full 请求等到整批粗筛结束后才发起', async () => {
    await DB.init();
    await DB.clearAll();
    await seedTwoItems();
    await fillFullWindow(53);                                    // 匿名 full cap 54 → 剩 1，×50% 取整 = 0，不立即精查
    const calls: string[] = [];
    const times: Record<string, number> = {};
    const t207res = { v: Infinity };
    stubTwoItemFetch(calls, times, t207res, 300);

    const r = await runDealsTick({ fromPage: true, targets: [206, 207] });
    expect(r.skipped).toBeUndefined();
    expect(r.scanned).toBe(2);
    expect(calls).toContain('full:206');
    // 回落：批次末统一精查——full 必然不早于 207 探针响应。原为 toBeGreaterThan（毫秒级严格比较），
    // 并行负载下批次末微任务链与 setTimeout(300) 常落同一毫秒 → 既有 flaky（2026-12-09 基线实测：
    // HEAD 同负载 3 连跑失败 3/3/4 次）。改为 ≥：提前发起（< t207res.v）仍被抓，同毫秒不再误报。
    expect(times['full:206']).toBeGreaterThanOrEqual(t207res.v);
  });
});

describe('runDealsTick · 配额保险丝只拦整池轮，不拦页面节拍', () => {
  it('窗口占用 ≥80% 时，带 targets 的页面节拍照常扫描', async () => {
    await DB.init();
    await DB.clearAll();
    const old = Date.now() - 60_000;
    await DB.put('deals_items', {
      itemId: 206, profileId: 'A', notify: 'inherit', ovOn: false,
      ignoredSellers: [], addedAt: old,
    });
    await DB.put('deals_meta', { ...EMPTY_META, lastScannedAt: { 206: old } });
    await fillFillerWindow(432);
    vi.stubGlobal('fetch', vi.fn(() => new Response(JSON.stringify({ listings: [{ price: 5, quantity: 1 }] }), { status: 200 })));

    const r = await runDealsTick({ fromPage: true, targets: [206] });
    expect(r.skipped).toBeUndefined();
    expect(r.scanned).toBe(1);
    expect((await loadMeta()).lastScannedAt[206]).toBeGreaterThan(old);
  });

  it('同样的占用，无 targets 的整池轮仍被 80% 线拦下（skipped quota）', async () => {
    await DB.init();
    await DB.clearAll();
    await DB.put('deals_items', {
      itemId: 206, profileId: 'A', notify: 'inherit', ovOn: false,
      ignoredSellers: [], addedAt: 1_700_000_000_000,
    });
    await DB.put('deals_meta', { ...EMPTY_META });
    await fillFillerWindow(432);
    const fetchSpy = vi.fn(() => new Response(JSON.stringify({ listings: [] }), { status: 200 }));
    vi.stubGlobal('fetch', fetchSpy);

    const r = await runDealsTick({});
    expect(r.skipped).toBe('quota');
    expect(fetchSpy).not.toHaveBeenCalled();
  });
});

describe('runDealsTick · 到期时刻只在探针成功后推进', () => {
  it('429 中断：lastScannedAt 保持旧值，下一拍仍是 due', async () => {
    await DB.init();
    await DB.clearAll();
    const old = 1_700_000_000_000;
    await DB.put('deals_items', {
      itemId: 206, profileId: 'A', notify: 'inherit', ovOn: false,
      ignoredSellers: [], addedAt: old,
    });
    await DB.put('deals_meta', { ...EMPTY_META, lastScannedAt: { 206: old } });
    vi.stubGlobal('fetch', vi.fn(() => new Response('', { status: 429, headers: { 'Retry-After': '1' } })));

    const r = await runDealsTick({ fromPage: true, manual: true, targets: [206] });
    expect(r.scanned).toBe(0);
    expect((await loadMeta()).lastScannedAt[206]).toBe(old);
  });

  it('屏蔽单个卖家只清该卖家的去重记录，其他卖家保留', async () => {
    await DB.init();
    await DB.clearAll();
    const seen = [1, 2].map((sellerId) => ({
      itemId: 206, sellerId, sellerName: `S${sellerId}`, state: 'active' as const,
      lastPrice: 100, lastAlertedAt: 1, lastSeenAt: 1,
    }));
    await DB.putMany('deals_seen', seen);
    await resetSeenForItem(206, 1);
    const left = await DB.getAllByIndex<{ sellerId: number }>('deals_seen', 'by_item', 206);
    expect(left.map((s) => s.sellerId)).toEqual([2]);
  });
});

describe('runDealsTick · 401 不清 key（2026-12-24 用户决定：key 的增删只能在设置页）', () => {
  afterEach(() => {
    _resetW3bKeySuspend();
  });

  it('key 本体一字不动；首请求带 trim 后的 key，停发期内后续请求不再带 X-API-Key', async () => {
    await DB.init();
    await DB.clearAll();
    _resetW3bKeySuspend();
    const mem = new Map<string, string>();
    vi.stubGlobal('localStorage', {
      getItem: (k: string) => mem.get(k) ?? null,
      setItem: (k: string, v: string) => void mem.set(k, v),
      removeItem: (k: string) => void mem.delete(k),
    });
    await w3bKeyStore.set('  test-key  ');
    const old = Date.now() - 60_000;
    await DB.put('deals_items', { itemId: 206, profileId: 'A', notify: 'inherit', ovOn: false, ignoredSellers: [], addedAt: old });
    await DB.put('deals_items', { itemId: 207, profileId: 'A', notify: 'inherit', ovOn: false, ignoredSellers: [], addedAt: old });
    await DB.put('deals_meta', { ...EMPTY_META, lastScannedAt: { 206: old, 207: old } });
    const keys: (string | null)[] = [];
    vi.stubGlobal('fetch', vi.fn((_input: RequestInfo | URL, init?: RequestInit) => {
      keys.push((init?.headers as Record<string, string> | undefined)?.['X-API-Key'] ?? null);
      return Promise.resolve(new Response(JSON.stringify({ error: 'Invalid API key' }), { status: 401 }));
    }));

    const r = await runDealsTick({ fromPage: true, targets: [206, 207] });
    expect(r.scanned).toBe(0);                                    // 401 不推进扫描
    expect(await w3bKeyStore.get()).toBe('  test-key  ');         // key 本体一字不动
    expect(keys[0]).toBe('test-key');                             // 首请求仍带 key（发送前 trim 兜底）
    expect(keys.slice(1).every((k) => k === null)).toBe(true);    // 停发期内改走匿名，key 不再随请求发送
  });
});

