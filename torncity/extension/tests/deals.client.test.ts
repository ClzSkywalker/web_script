// 扫货域 · weav3r 响应解析 + 桶闸门单测
// 响应形状取自 2026-12-08 OpenAPI spec 与真实探针（docs/weav3r/技术文档-扫货.md §3.3）
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  BucketGate, _resetW3bKeySuspend, fillerCapFor, fillerGapFor, fullCapFor, fullGapFor,
  markW3bKeyUnauthorized, parseFiller, parseFull, parseRetryAfterMs, pacer, w3bKeySuspendDeps, w3bKeySuspendedUntil,
} from '../lib/deals';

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

  it('blockedUntil：未阻塞返回 0', async () => {
    expect(await gate.blockedUntil(CAP)).toBe(0);
    await gate.tryAdmit(CAP);
    expect(await gate.blockedUntil(CAP)).toBe(0);            // 窗口未满
  });

  it('blockedUntil：窗口满 → 最老时间戳滑出点（绝对时刻，与挂起时间戳同口径）', async () => {
    for (let i = 0; i < CAP; i++) await gate.tryAdmit(CAP);
    expect(await gate.blockedUntil(CAP)).toBe(1_060_050);       // t[0]+60000+50
    expect(await gate.blockedUntil(CAP + 1)).toBe(0);           // 高档位未满
  });

  it('blockedUntil：窗口超额（并发在途超发）→ 等计数降到 cap 以下', async () => {
    // 固定时钟下连发 CAP+2 条：t.length=5, cap=3，需 3 条滑出，排空点 = t[2]+60s+50
    for (let i = 0; i < CAP + 2; i++) await gate.tryAdmit(CAP);
    expect(await gate.blockedUntil(CAP)).toBe(1_060_050);           // t[2] 也是 1_000_000（同一时刻）
    gate._deps.now = () => 1_000_000 + 60_100;
    expect(await gate.blockedUntil(CAP)).toBe(0);                    // 5 条一起滑出，计数归 0
  });

  it('blockedUntil：挂起中返回挂起结束点；到期后窗口仍满则报排空点', async () => {
    for (let i = 0; i < CAP; i++) await gate.tryAdmit(CAP);
    await gate.suspendUntil(1_000_000 + 30_000);
    expect(await gate.blockedUntil(CAP)).toBe(1_000_000 + 30_000);   // 挂起 > 窗口排空
    gate._deps.now = () => 1_000_000 + 31_000;
    expect(await gate.blockedUntil(CAP)).toBe(1_060_050);        // 挂起已过，窗口仍满
    gate._deps.now = () => 1_000_000 + 61_000;
    expect(await gate.blockedUntil(CAP)).toBe(0);                    // 时间戳全部滑出
  });

  it('suspendUntil：并发挂起取最晚终点（加锁后 readWin→writeWin 不丢更新）', async () => {
    await Promise.all([
      gate.suspendUntil(1_000_000 + 20_000),
      gate.suspendUntil(1_000_000 + 40_000),
      gate.suspendUntil(1_000_000 + 10_000),
    ]);
    expect(await gate.suspendedUntil()).toBe(1_000_000 + 40_000);
    expect((await gate.tryAdmit(CAP)).suspended).toBe(true);
  });
});

describe('起始节拍器（pacer，v0.19）', () => {
  beforeEach(() => {
    pacer._reset();
    pacer._deps.now = () => 2_000_000;
  });

  afterEach(() => {
    pacer._deps.now = () => Date.now();
    vi.restoreAllMocks();
  });

  it('同桶相邻槽位间隔 ≥ gap：首槽立即，后续逐槽 +gap', () => {
    expect(pacer.slot('filler', 250)).toBe(0);
    expect(pacer.slot('filler', 250)).toBe(250);
    expect(pacer.slot('filler', 250)).toBe(500);
  });

  it('两桶节拍互不影响', () => {
    expect(pacer.slot('filler', 250)).toBe(0);
    expect(pacer.slot('full', 1_400)).toBe(0);
    expect(pacer.slot('filler', 250)).toBe(250);
    expect(pacer.slot('full', 1_400)).toBe(1_400);
  });

  it('时钟前进后空闲的节拍立即放行（不累积欠账）', () => {
    pacer.slot('filler', 250);                               // 槽位 2_000_000
    pacer.slot('filler', 250);                               // 槽位 2_000_250
    pacer._deps.now = () => 2_000_000 + 10_000;
    expect(pacer.slot('filler', 250)).toBe(0);               // 已远超上槽 +gap
    expect(pacer.slot('filler', 250)).toBe(250);             // 恢复 250ms 节拍
  });

  it('节拍常量按 key 分档（filler 匿名 250 / key 100，full 匿名 1400 / key 600）', () => {
    expect(fillerGapFor(false)).toBe(250);
    expect(fillerGapFor(true)).toBe(100);
    expect(fullGapFor(false)).toBe(1_400);
    expect(fullGapFor(true)).toBe(600);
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

describe('401 运行时回落（key 本体保留，2026-12-24 用户决定：key 的增删只能在设置页）', () => {
  afterEach(() => {
    _resetW3bKeySuspend();
    w3bKeySuspendDeps.now = () => Date.now();
  });

  it('markW3bKeyUnauthorized：停发终点 = 当前时刻 + 10 分钟', async () => {
    _resetW3bKeySuspend();
    w3bKeySuspendDeps.now = () => 1_000_000;
    expect(await w3bKeySuspendedUntil()).toBe(0);
    await markW3bKeyUnauthorized();
    expect(await w3bKeySuspendedUntil()).toBe(1_600_000);
  });

  it('重复 401 取最晚终点（并发 401 不互相推后/提前）', async () => {
    _resetW3bKeySuspend();
    w3bKeySuspendDeps.now = () => 1_000_000;
    await markW3bKeyUnauthorized();                          // until = 1_600_000
    w3bKeySuspendDeps.now = () => 1_200_000;
    await markW3bKeyUnauthorized();                          // until = 1_800_000
    expect(await w3bKeySuspendedUntil()).toBe(1_800_000);
  });
});
