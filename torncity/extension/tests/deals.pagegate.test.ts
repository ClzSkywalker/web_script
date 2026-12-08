// 扫货后台门控：只有扫货页开着（持 'tci:deals-alive'）后台闹钟才跑一轮
// 用户诉求：页面没开就不要在后台跑 —— 后台 alarm 先问 dealsPageAlive()，false 直接返回（零请求、零 DB 读写）。
import { afterEach, describe, expect, it, vi } from 'vitest';
import { DEALS_ALIVE_LOCK, dealsPageAlive } from '../lib/deals';

const stubLocks = (locks: unknown) => vi.stubGlobal('navigator', { locks });

describe('dealsPageAlive（后台闹钟门控）', () => {
  afterEach(() => { vi.unstubAllGlobals(); });

  it('页面持有存活锁 → 视为开着', async () => {
    stubLocks({ query: () => Promise.resolve({ held: [{ name: DEALS_ALIVE_LOCK }] }) });
    expect(await dealsPageAlive()).toBe(true);
  });

  it('页面可见自跑时（刷新锁 + 存活锁都在）→ 视为开着', async () => {
    stubLocks({ query: () => Promise.resolve({ held: [{ name: 'tci:deals-refresh' }, { name: DEALS_ALIVE_LOCK }] }) });
    expect(await dealsPageAlive()).toBe(true);
  });

  it('只剩刷新锁（页面已关闭）→ 不跑', async () => {
    stubLocks({ query: () => Promise.resolve({ held: [{ name: 'tci:deals-refresh' }] }) });
    expect(await dealsPageAlive()).toBe(false);
  });

  it('无任何锁 / 空快照 → 不跑', async () => {
    stubLocks({ query: () => Promise.resolve({ held: [] }) });
    expect(await dealsPageAlive()).toBe(false);
    stubLocks({ query: () => Promise.resolve(undefined) });
    expect(await dealsPageAlive()).toBe(false);
  });

  it('锁 API 不可用或查询抛错 → 按「没开」处理（宁可少跑）', async () => {
    stubLocks(undefined);
    expect(await dealsPageAlive()).toBe(false);
    stubLocks({ query: () => Promise.reject(new Error('boom')) });
    expect(await dealsPageAlive()).toBe(false);
  });
});
