// 扫货域 · 去重状态机单测（F6：去重键=物品×卖家；D16 防闪烁；D17 冷启动基线轮；D10 降价重提示）
// 技术文档 §7 每条分支至少一例。NOW = 固定时刻；checkedAt 用相对 NOW 的秒。
import { describe, expect, it } from 'vitest';
import { runDedup, type DedupCtx, type DedupRow } from '../lib/deals';
import type { DealsSeen } from '../lib/deals';

const NOW = 1_700_000_000_000;

function ctx(patch: Partial<DedupCtx> = {}): DedupCtx {
  return {
    itemId: 206,
    base: 828_875,
    thresholds: {
      profileId: 'B', subBase: 'market_price',
      showAmt: 10_000, showPct: 5, notifyAmt: 20_000, notifyPct: 15, minProfit: 5_000, qtyMin: 0,
    },
    ignoredSellers: [],
    flickerMs: 10 * 60_000,
    staleMs: 10 * 60_000,
    dropMs: 30 * 60_000,
    ...patch,
  };
}

function row(sellerId: number, price: number, minsAgo = 1, sellerName = `s${sellerId}`, qty = 1): DedupRow {
  return { sellerId, sellerName, qty, price, checkedAt: Math.floor((NOW - minsAgo * 60_000) / 1000) };
}
function seen(sellerId: number, patch: Partial<DealsSeen> = {}): DealsSeen {
  return {
    itemId: 206, sellerId, sellerName: `s${sellerId}`, state: 'active',
    lastPrice: 700_000, lastAlertedAt: NOW - 60_000, lastSeenAt: NOW - 60_000,
    ...patch,
  };
}

describe('D17 冷启动基线轮', () => {
  it('首轮（无记录）只写基线、不产任何事件', () => {
    const r = runDedup(ctx(), [row(1, 700_000), row(2, 720_000)], [], NOW);
    expect(r.baseline).toBe(true);
    expect(r.events).toEqual([]);
    expect(r.writes).toHaveLength(2);
    expect(r.writes.every((w) => w.state === 'active')).toBe(true);
  });
});

describe('新卖家 / 老卖家', () => {
  // 基线轮判据 = 记录为空；这里放一条已 gone 且超防闪烁窗口的旧记录，既非基线又不参与对账
  const notBaseline = (): DealsSeen[] => [seen(9, { state: 'gone', goneAt: NOW - 20 * 60_000 })];

  it('新卖家满足通知门槛 → alert.new；未达标的新卖家不写记录（将来首次达标 = 新机会）', () => {
    // base 828,875：$700,000 → +15.55% ≥ 15% 且利润 ≥ $5000 → 通知级
    const r = runDedup(ctx(), [row(1, 700_000)], notBaseline(), NOW);
    expect(r.baseline).toBe(false);
    expect(r.events).toHaveLength(1);
    expect(r.events[0]).toMatchObject({ type: 'alert.new', sellerId: 1, price: 700_000 });
    // $810,000 → 利润 $18,875（< 通知 $2万）、+2.3%（< 15%）：任一未达 → 无事件、无记录
    const r2 = runDedup(ctx(), [row(1, 810_000)], notBaseline(), NOW);
    expect(r2.events).toEqual([]);
    expect(r2.writes.some((w) => w.sellerId === 1)).toBe(false);
  });

  it('老卖家价格未变或上升 → 静默，且不更新 lastPrice（F6 #3）', () => {
    const r = runDedup(ctx(), [row(1, 750_000)], [seen(1)], NOW);   // 涨价
    expect(r.events).toEqual([]);
    expect(r.writes[0].lastPrice).toBe(700_000);
    const r2 = runDedup(ctx(), [row(1, 700_000)], [seen(1)], NOW);  // 原价
    expect(r2.events).toEqual([]);
  });

  it('降价且仍达标 → alert.drop 并更新 lastPrice；降价但跌破最低收益额 → 不提示', () => {
    const r = runDedup(ctx(), [row(1, 650_000)], [seen(1)], NOW);
    expect(r.events[0]).toMatchObject({ type: 'alert.drop', price: 650_000 });
    expect(r.writes[0].lastPrice).toBe(650_000);
    // $824,000 → 利润 $4,875 < minProfit $5000：不达门槛（尽管价格在降）
    const r2 = runDedup(ctx(), [row(1, 824_000)], [seen(1)], NOW);
    expect(r2.events).toEqual([]);
  });

  it('涨价后回落到原提示价（未创新低）不重提', () => {
    const r = runDedup(ctx(), [row(1, 700_000)], [seen(1, { lastPrice: 650_000 })], NOW);
    expect(r.events).toEqual([]);
  });
});

describe('D16 防闪烁 / 对账已售', () => {
  it('消失 ≤10min 以相同价格再现 → 不重提示，state 回 active', () => {
    const rec = seen(1, { state: 'gone', goneAt: NOW - 5 * 60_000 });
    const r = runDedup(ctx(), [row(1, 700_000)], [rec], NOW);
    expect(r.events).toEqual([]);
    expect(r.writes[0]).toMatchObject({ state: 'active', lastPrice: 700_000 });
  });

  it('超时再现（>10min）且仍达标 → 视为新机会 alert.new', () => {
    const rec = seen(1, { state: 'gone', goneAt: NOW - 15 * 60_000 });
    const r = runDedup(ctx(), [row(1, 700_000)], [rec], NOW);
    expect(r.events[0]?.type).toBe('alert.new');
  });

  it('防闪烁窗口内但价格不同且达标 → 视为新机会', () => {
    const rec = seen(1, { state: 'gone', goneAt: NOW - 2 * 60_000 });
    const r = runDedup(ctx(), [row(1, 650_000)], [rec], NOW);
    expect(r.events[0]?.type).toBe('alert.new');
  });

  it('对账：上轮 active 本轮不在场 → gone + sold.out（只入流水，不通知）', () => {
    const r = runDedup(ctx(), [row(2, 720_000)], [seen(1)], NOW);
    const sold = r.events.find((e) => e.type === 'sold.out');
    expect(sold).toMatchObject({ sellerId: 1, price: 700_000 });
    const w = r.writes.find((x) => x.sellerId === 1);
    expect(w).toMatchObject({ state: 'gone', goneAt: NOW });
  });

  it('gone 记录未再现时不重写（goneAt 保留，防闪烁窗口不被顺延）', () => {
    const goneAt = NOW - 20 * 60_000;
    const rec = seen(1, { state: 'gone', goneAt });
    const r = runDedup(ctx(), [row(2, 720_000)], [rec], NOW);
    const w = r.writes.find((x) => x.sellerId === 1);
    expect(w).toBeUndefined();
  });
});

describe('时效 / 屏蔽 / 多行', () => {
  it('行 last_checked 超 staleMs（10min）只标灰不产事件；超 dropMs（30min）丢弃并按 gone 对账', () => {
    // 15 分钟前的行：在场、不产事件
    const r1 = runDedup(ctx(), [row(1, 700_000, 15)], [], NOW);
    expect(r1.baseline).toBe(true);          // 无记录 → 基线轮，同样无事件
    // 已有 active 记录 + 过期行：无事件
    const r2 = runDedup(ctx(), [row(1, 700_000, 15)], [seen(1)], NOW);
    expect(r2.events).toEqual([]);
    // 40 分钟前的行：丢弃 → 对账 gone
    const r3 = runDedup(ctx(), [row(1, 700_000, 40)], [seen(1)], NOW);
    expect(r3.events[0]?.type).toBe('sold.out');
  });

  it('屏蔽卖家（D19）：状态机之前过滤，不产事件也不写记录', () => {
    const r = runDedup(ctx({ ignoredSellers: [1] }), [row(1, 650_000), row(2, 700_000)], [], NOW);
    expect(r.events.some((e) => e.sellerId === 1)).toBe(false);
    expect(r.writes.some((w) => w.sellerId === 1)).toBe(false);
  });

  it('同卖家多行取最低价行', () => {
    const r = runDedup(ctx(), [row(1, 720_000), row(1, 650_000, 1, 's1', 3)], [seen(1)], NOW);
    expect(r.events[0]).toMatchObject({ type: 'alert.drop', price: 650_000, qty: 4 });
  });
});

describe('D21 卖家合计（不可堆叠物品一件一条）', () => {
  const notBaseline = (): DealsSeen[] => [seen(9, { state: 'gone', goneAt: NOW - 20 * 60_000 })];

  it('同卖家 10 条 qty=1：单条不达标、合计达标 → alert.new，数量与利润按合计', () => {
    // base 828,875：单条 $810,000 → 利润 $18,875（未达通知 $2万、+2.3% 未达 15%）
    const rows = Array.from({ length: 10 }, () => row(1, 810_000));
    const r = runDedup(ctx(), rows, notBaseline(), NOW);
    expect(r.events).toHaveLength(1);
    expect(r.events[0]).toMatchObject({ type: 'alert.new', sellerId: 1, price: 810_000, qty: 10 });
    expect(r.events[0].profit).toBe(188_750);
  });

  it('组内任一行超 staleMs → 整组只在场不产事件（合计含可能已不在的件）', () => {
    const r = runDedup(ctx(), [row(1, 700_000, 1), row(1, 700_000, 15)], [seen(1)], NOW);
    expect(r.events).toEqual([]);
    expect(r.writes[0]).toMatchObject({ state: 'active', lastPrice: 700_000 });
  });

  it('组内最旧行超 dropMs → 该行丢弃，剩余行照常聚合判定', () => {
    const r = runDedup(ctx(), [row(1, 700_000, 1), row(1, 810_000, 40)], notBaseline(), NOW);
    expect(r.events[0]).toMatchObject({ type: 'alert.new', sellerId: 1, price: 700_000, qty: 1 });
  });
});
