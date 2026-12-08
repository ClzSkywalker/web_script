// 扫货域 · weav3r 响应解析 + 桶闸门单测
// 响应形状取自 2026-12-08 OpenAPI spec 与真实探针（docs/weav3r/技术文档-扫货.md §3.3）
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { BucketGate, fillerCapFor, fullCapFor, parseFiller, parseFull, parseRetryAfterMs } from '../lib/deals';

describe('parseFiller（实测形状：≤10 条最便宜，仅 price/quantity）', () => {
  it('标准响应', () => {
    const r = parseFiller({
      item_id: 206, item_name: 'Xanax',
      listings: [{ price: 700000, quantity: 1 }, { price: 690000, quantity: 2 }],
    });
    expect(r).toEqual({ itemId: 206, itemName: 'Xanax', listings: [{ price: 700000, qty: 1 }, { price: 690000, qty: 2 }] });
  });

  it('缺字段 / 零价格行防御性丢弃', () => {
    const r = parseFiller({ item_id: 206, listings: [{ price: 0, quantity: 1 }, { price: 100 }, 'bad', null] });
    expect(r.listings).toEqual([{ price: 100, qty: 0 }]);
  });
});

describe('parseFull（200 分支：market_price / bazaar_average / total_count / last_checked Unix 秒）', () => {
  it('标准响应（2026-12-08 Xanax 真实探针形状）', () => {
    const r = parseFull({
      item_id: 206, item_name: 'Xanax', market_price: 828706, bazaar_average: 813383,
      generated_at: 1796703099, page: 1, total_count: 246, has_more: true,
      listings: [
        { id: 117904995, item_id: 206, player_id: 4451634, player_name: 'Garamus', quantity: 1, price: 811891,
          market_price: 828706, total_value: 811891, content_updated: 1796703097, last_checked: 1796703097, uid: '' },
        { id: 117897591, player_id: 363281, player_name: 'goobs', quantity: 206, price: 812999,
          total_value: 167477794, content_updated: 1796702984, last_checked: 1796703014 },
      ],
    });
    expect(r.itemId).toBe(206);
    expect(r.marketPrice).toBe(828706);
    expect(r.totalCount).toBe(246);
    expect(r.listings[0]).toMatchObject({ sellerId: 4451634, sellerName: 'Garamus', price: 811891, checkedAt: 1796703097 });
    expect(r.listings[1]).toMatchObject({ sellerId: 363281, qty: 206 });
  });

  it('player_id 缺失 / 非正数归一化为 null（不参与去重）', () => {
    const r = parseFull({ listings: [{ player_id: 0, price: 100, quantity: 1, last_checked: 1 }, { price: 90, quantity: 1, last_checked: 1 }] });
    expect(r.listings.every((l) => l.sellerId === null)).toBe(true);
  });
});

describe('BucketGate（60s 窗口 + 429 挂起）', () => {
  const CAP = 3;
  let gate: BucketGate;

  beforeEach(() => {
    gate = new BucketGate('test:win', 'test:lock');
    gate._deps.now = () => 1_000_000;                       // 固定时钟
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('窗口计数：cap 内放行，超 cap 报等待', async () => {
    expect((await gate.tryAdmit(CAP)).ok).toBe(true);
    expect((await gate.tryAdmit(CAP)).ok).toBe(true);
    expect((await gate.tryAdmit(CAP)).ok).toBe(true);
    const r = await gate.tryAdmit(CAP);
    expect(r.ok).toBe(false);
    expect(r.suspended).toBe(false);
    expect(r.waitMs).toBeGreaterThan(0);                     // 等最老一条滑出窗口
  });

  it('同一份窗口计数，cap 按调用方档位变：低档已满时高档仍放行', async () => {
    for (let i = 0; i < CAP; i++) await gate.tryAdmit(CAP);
    expect((await gate.tryAdmit(CAP)).ok).toBe(false);
    expect((await gate.tryAdmit(CAP + 1)).ok).toBe(true);     // 注册 key 档位更高，同一窗口继续放行
  });

  it('窗口滚动：60s 后老时间戳滑出，恢复放行', async () => {
    for (let i = 0; i < CAP; i++) await gate.tryAdmit(CAP);
    gate._deps.now = () => 1_000_000 + 61_000;
    expect((await gate.tryAdmit(CAP)).ok).toBe(true);
  });

  it('429 挂起：suspendUntil 后拒绝放行（suspended=true），到期恢复', async () => {
    for (let i = 0; i < CAP; i++) await gate.tryAdmit(CAP);
    await gate.suspendUntil(1_000_000 + 30_000);
    const r = await gate.tryAdmit(CAP);
    expect(r.ok).toBe(false);
    expect(r.suspended).toBe(true);
    expect(r.waitMs).toBe(30_000);
    gate._deps.now = () => 1_000_000 + 31_000;
    // 窗口仍满（挂起不影响窗口），先报窗口等待
    const r2 = await gate.tryAdmit(CAP);
    expect(r2.suspended).toBe(false);
    expect(r2.ok).toBe(false);
  });

  it('usage 只统计窗口内的时间戳', async () => {
    await gate.tryAdmit(CAP);
    await gate.tryAdmit(CAP);
    expect(await gate.usage()).toBe(2);
    gate._deps.now = () => 1_000_000 + 120_000;
    expect(await gate.usage()).toBe(0);
  });
});

describe('自压档位（匿名 / 注册 key）', () => {
  it('filler 与完整查询都按 key 分档', () => {
    expect(fillerCapFor(false)).toBe(540);
    expect(fillerCapFor(true)).toBe(1800);
    expect(fullCapFor(false)).toBe(54);
    expect(fullCapFor(true)).toBe(108);
  });

  it('自压上限 = 官方限额的 90%（filler 600/2000、小页完整查询 60/120）', () => {
    expect(fillerCapFor(false)).toBe(600 * 0.9);
    expect(fillerCapFor(true)).toBe(2000 * 0.9);
    expect(fullCapFor(false)).toBe(60 * 0.9);
    expect(fullCapFor(true)).toBe(120 * 0.9);
  });
});

describe('Retry-After 解析', () => {
  it('Retry-After 兼容 delta-seconds 与 HTTP-date，异常值不挂死', () => {
    const now = Date.parse('2026-12-08T10:00:00Z');
    expect(parseRetryAfterMs('12', now)).toBe(12_000);
    expect(parseRetryAfterMs('Wed, 08 Dec 2026 10:00:30 GMT', now)).toBe(30_000);
    expect(parseRetryAfterMs('0', now)).toBe(0);
    expect(parseRetryAfterMs('not-a-date', now)).toBeNull();
    expect(parseRetryAfterMs('99999', now)).toBe(300_000);   // 5 分钟上限
    expect(parseRetryAfterMs('Wed, 08 Dec 2026 09:00:00 GMT', now)).toBe(0);
  });
});
