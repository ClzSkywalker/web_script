// 通知点击路由：notifications.onClicked 是全局事件，各域监听器必须按 id 前缀认领自己的通知。
// 回归：监视域曾不按 id 过滤，点扫货通知会同时开「扩展监视页」+「Torn 卖家页」两个标签。
import { afterEach, describe, expect, it, vi } from 'vitest';
import { bindDealsNotificationClick, parseDealsNotificationId } from '../lib/deals/notify';
import { bindNotificationClick } from '../lib/watch/io';

function setup(): { click(id: string): void; tabs: string[]; messages: unknown[] } {
  const listeners: Array<(id: string) => void> = [];
  const tabs: string[] = [];
  const messages: unknown[] = [];
  vi.stubGlobal('chrome', {
    notifications: { create: vi.fn(), onClicked: { addListener: (cb: (id: string) => void) => listeners.push(cb) } },
    runtime: {
      getURL: (p: string) => `chrome-extension://ext/${p}`,
      getContexts: () => Promise.resolve([]),
      sendMessage: (m: unknown) => { messages.push(m); return Promise.resolve({ ok: true }); },
    },
    offscreen: { createDocument: () => Promise.resolve(), closeDocument: () => Promise.resolve() },
    tabs: { create: (o: { url: string }) => { tabs.push(o.url); } },
  });
  bindNotificationClick();
  bindDealsNotificationClick();
  return { click: (id) => listeners.forEach((l) => l(id)), tabs, messages };
}

afterEach(() => { vi.unstubAllGlobals(); });

describe('通知点击路由（按 id 前缀认领）', () => {
  it('扫货单条通知：只开 Torn 卖家 bazaar，不开扩展页', () => {
    const { click, tabs } = setup();
    click('deals:206:3924143:1700000000000');
    expect(tabs).toEqual(['https://www.torn.com/bazaar.php?userID=3924143']);
  });

  it('监视通知：只开监视页', () => {
    const { click, tabs } = setup();
    click('watch:3924143:1700000000000');
    expect(tabs).toEqual(['chrome-extension://ext/popup.html#/watch']);
  });

  it('扫货摘要通知：只开扫货页', () => {
    const { click, tabs } = setup();
    click('deals:summary:1700000000000');
    expect(tabs).toEqual(['chrome-extension://ext/popup.html#/deals']);
  });

  it('扫货中断 / 提示类通知：不解析卖家，不开任何页', () => {
    const { click, tabs } = setup();
    click('deals:broken:1700000000000');
    click('deals:info:1700000000000');
    expect(tabs).toEqual([]);
  });

  it('扫货单条通知：跳 bazaar 的同时把物品名送进后台剪贴板', async () => {
    const { click, messages } = setup();
    click('deals:206:3924143:1700000000000');
    await vi.waitFor(() => expect(messages).toContainEqual({
      target: 'offscreen-copy', type: 'copy', text: expect.any(String),
    }));
  });

  it('摘要 / 中断类通知不触碰剪贴板', async () => {
    const { click, messages } = setup();
    click('deals:summary:1700000000000');
    click('deals:broken:1700000000000');
    await Promise.resolve();
    expect(messages).toEqual([]);
  });
});

describe('扫货通知 id 解析', () => {
  it('单条 id 解析出物品与卖家；摘要/中断/畸形/零值都不认领', () => {
    expect(parseDealsNotificationId('deals:206:3924143:1700000000000')).toEqual({ itemId: 206, sellerId: 3924143 });
    expect(parseDealsNotificationId('deals:summary:1700000000000')).toBeNull();
    expect(parseDealsNotificationId('deals:broken:1700000000000')).toBeNull();
    expect(parseDealsNotificationId('deals:info:1700000000000')).toBeNull();
    expect(parseDealsNotificationId('deals:206:3924143')).toBeNull();
    expect(parseDealsNotificationId('deals:0:3924143:1700000000000')).toBeNull();
    expect(parseDealsNotificationId('deals:206:0:1700000000000')).toBeNull();
  });
});
