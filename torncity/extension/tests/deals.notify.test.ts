// 通知链回归：摘要只占 1 条保险丝额度；批内计数不依赖未落库的流水。
import 'fake-indexeddb/auto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { DB } from '../lib/core/db';
import { DEFAULT_SETTINGS, type DealsEvent, type DealsSettings } from '../lib/deals';
import { deliverAlerts, sentInLastMinute } from '../lib/deals/notify';

const NOW = Date.parse('2026-12-08T12:00:00Z');
const create = vi.fn();

function events(n: number): DealsEvent[] {
  return Array.from({ length: n }, (_, i): DealsEvent => ({
    itemId: 206, sellerId: i + 1, itemName: 'Xanax', type: 'alert.new',
    at: NOW, price: 100, qty: 1, pct: 10 + i, notified: undefined,
  }));
}

function settings(over: Partial<DealsSettings> = {}): DealsSettings {
  return { ...structuredClone(DEFAULT_SETTINGS), quiet: { ...DEFAULT_SETTINGS.quiet, on: false }, ...over };
}

beforeEach(() => {
  create.mockClear();
  vi.stubGlobal('chrome', {
    notifications: { create, onClicked: { addListener: () => {} } },
    runtime: { getURL: (p: string) => `chrome-extension://fake/${p}`, sendMessage: () => Promise.resolve() },
  });
});

afterEach(() => vi.unstubAllGlobals());

describe('deliverAlerts · 聚合与保险丝', () => {
  it('5 条 > 阈值 3：只弹 1 条摘要，全部标 summary，result.sent = 1', async () => {
    const r = await deliverAlerts(events(5), () => ({
      settings: settings(), itemNotifyOn: true, profileLabel: 'A', baseText: 'NPC $50', ageText: '刚刚',
    }), NOW, 0);
    expect(create).toHaveBeenCalledTimes(1);
    expect(String(create.mock.calls[0][0])).toContain('summary');
    expect(r.sent).toBe(1);
    expect(r.marked.map((e) => e.notified)).toEqual(Array(5).fill('summary'));
  });

  it('保险丝满时摘要也不弹，整批标 fused', async () => {
    const r = await deliverAlerts(events(5), () => ({
      settings: settings(), itemNotifyOn: true, profileLabel: 'A', baseText: 'NPC $50', ageText: '刚刚',
    }), NOW, 6);
    expect(create).not.toHaveBeenCalled();
    expect(r.sent).toBe(0);
    expect(r.marked.every((e) => e.notified === 'fused')).toBe(true);
  });

  it('非聚合批量：批内计数即时生效，fusePerMin=2 且已发 1 条时只再发 1 条', async () => {
    const r = await deliverAlerts(events(4), () => ({
      settings: settings({ aggregateThreshold: 10, fusePerMin: 2 }), itemNotifyOn: true,
      profileLabel: 'A', baseText: 'NPC $50', ageText: '刚刚',
    }), NOW, 1);
    expect(create).toHaveBeenCalledTimes(1);
    expect(r.sent).toBe(1);
    expect(r.marked.filter((e) => e.notified === 'sent').length).toBe(1);
    expect(r.marked.filter((e) => e.notified === 'fused').length).toBe(3);
  });
});

describe('卖家通知冷却 · D26', () => {
  beforeEach(async () => { await DB.init(); await DB.clearAll(); });

  const ctxOf = () => ({
    settings: settings(), itemNotifyOn: true, profileLabel: 'A', baseText: 'NPC $50', ageText: '刚刚',
  });

  it('同卖家 1 分钟内已通知过 → 跳过并标 seller-cooldown，不弹通知', async () => {
    await DB.put('deals_events', { ...events(1)[0], sellerId: 7, at: NOW - 30_000, notified: 'sent' });
    const r = await deliverAlerts([{ ...events(1)[0], sellerId: 7, at: NOW }], ctxOf, NOW, 0);
    expect(create).not.toHaveBeenCalled();
    expect(r.sent).toBe(0);
    expect(r.marked[0].notified).toBe('seller-cooldown');
  });

  it('超过 1 分钟即可再次通知', async () => {
    await DB.put('deals_events', { ...events(1)[0], sellerId: 7, at: NOW - 60_001, notified: 'sent' });
    const r = await deliverAlerts([{ ...events(1)[0], sellerId: 7, at: NOW }], ctxOf, NOW, 0);
    expect(create).toHaveBeenCalledTimes(1);
    expect(r.marked[0].notified).toBe('sent');
  });

  it('摘要（summary）也计入冷却：1 分钟内被摘要通知过的卖家不重复通知', async () => {
    await DB.putMany('deals_events', events(4).map((e, i) => ({
      ...e, sellerId: i + 1, at: NOW - 20_000, notified: 'summary' as const,
    })));
    const r = await deliverAlerts([{ ...events(1)[0], sellerId: 1, at: NOW }], ctxOf, NOW, 0);
    expect(create).not.toHaveBeenCalled();
    expect(r.marked[0].notified).toBe('seller-cooldown');
  });

  it('同批同卖家多条事件只通知第一条，其余标 seller-cooldown', async () => {
    const evs = [0, 1, 2].map((i) => ({
      ...events(1)[0], sellerId: 7, itemId: 206 + i, price: 100 - i, at: NOW,
    }));
    const r = await deliverAlerts(evs, ctxOf, NOW, 0);
    expect(create).toHaveBeenCalledTimes(1);
    expect(r.sent).toBe(1);
    expect(r.marked.filter((e) => e.notified === 'sent')).toHaveLength(1);
    expect(r.marked.filter((e) => e.notified === 'seller-cooldown')).toHaveLength(2);
  });

  it('不同卖家互不影响', async () => {
    await DB.put('deals_events', { ...events(1)[0], sellerId: 7, at: NOW - 10_000, notified: 'sent' });
    const evs = [7, 8].map((sid) => ({ ...events(1)[0], sellerId: sid, at: NOW }));
    const r = await deliverAlerts(evs, ctxOf, NOW, 0);
    expect(create).toHaveBeenCalledTimes(1);
    expect(r.marked.map((e) => [e.sellerId, e.notified])).toEqual([[7, 'seller-cooldown'], [8, 'sent']]);
  });
});

describe('sentInLastMinute · 跨上下文口径', () => {
  beforeEach(async () => { await DB.init(); await DB.clearAll(); });

  it('单条 sent 各算 1；同一批摘要的 N 条事件只算 1 条通知', async () => {
    await DB.putMany('deals_events', [
      ...events(5).map((e) => ({ ...e, notified: 'summary' as const })),
      ...events(2).map((e, i) => ({ ...e, sellerId: 100 + i, notified: 'sent' as const })),
      { ...events(1)[0], at: NOW - 120_000, notified: 'sent' as const },  // 超窗不算
    ]);
    expect(await sentInLastMinute(NOW)).toBe(3);
  });
});
