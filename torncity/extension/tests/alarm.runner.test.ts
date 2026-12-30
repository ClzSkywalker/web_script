// 提醒闹钟 · 触发编排（runner）副作用层测试：fireAlarm 幂等 / 多闹钟合并 / 活动通知落 session /
// 通知点击与手动关闭清理（2026-12-30 检视 🟠 补测试；ring 模块 mock，storage/notifications 用存根）。
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const ringMocks = vi.hoisted(() => ({
  playRing: vi.fn(() => Promise.resolve(true)),
  stopRing: vi.fn(() => Promise.resolve()),
}));
vi.mock('../lib/core/alarm/ring', () => ringMocks);

import { alarmNotificationId, bindAlarmNotificationClick, fireAlarm, stopActiveAlarm } from '../lib/core/alarm/runner';
import { getRecord, upsertRecord } from '../lib/core/alarm/registry';
import type { AlarmRecord } from '../lib/core/alarm/model';

const FIRE = 1_700_000_000_000;

function rec(id: string, over: Partial<AlarmRecord> = {}): AlarmRecord {
  return { id, fireAt: FIRE, triggerAt: FIRE, createdAt: FIRE, title: `t-${id}`, message: `m-${id}`, ...over };
}

function store(data: Record<string, unknown>) {
  return {
    get: (k: string | string[] | Record<string, unknown> | null) => {
      if (typeof k === 'string') return Promise.resolve({ [k]: data[k] });
      if (Array.isArray(k)) {
        const out: Record<string, unknown> = {};
        for (const key of k) out[key] = data[key];
        return Promise.resolve(out);
      }
      return Promise.resolve({ ...data });
    },
    set: (items: Record<string, unknown>) => { Object.assign(data, items); return Promise.resolve(); },
    remove: (keys: string | string[]) => {
      for (const k of (Array.isArray(keys) ? keys : [keys])) delete data[k];
      return Promise.resolve();
    },
  };
}

function stubChrome() {
  const local: Record<string, unknown> = {};
  const session: Record<string, unknown> = {};
  const created: Array<{ id: string; options: Record<string, unknown> }> = [];
  const updated: Array<{ id: string; options: Record<string, unknown> }> = [];
  const cleared: string[] = [];
  const tabs: string[] = [];
  const listeners: { clicked?: (id: string) => void; button?: (id: string, i: number) => void; closed?: (id: string) => void } = {};
  vi.stubGlobal('chrome', {
    runtime: {
      id: 'ext',
      getURL: (p: string) => `chrome-extension://ext/${p}`,
      sendMessage: () => Promise.resolve({ ok: true }),
    },
    storage: { local: store(local), session: store(session) },
    notifications: {
      create: (id: string, options: Record<string, unknown>) => { created.push({ id, options }); },
      update: (id: string, options: Record<string, unknown>) => { updated.push({ id, options }); },
      clear: (id: string) => { cleared.push(id); },
      onClicked: { addListener: (cb: (id: string) => void) => { listeners.clicked = cb; } },
      onButtonClicked: { addListener: (cb: (id: string, i: number) => void) => { listeners.button = cb; } },
      onClosed: { addListener: (cb: (id: string) => void) => { listeners.closed = cb; } },
    },
    tabs: { create: (o: { url: string }) => { tabs.push(o.url); return Promise.resolve(); } },
  });
  return { local, session, created, updated, cleared, tabs, listeners };
}

beforeEach(() => { vi.clearAllMocks(); });
afterEach(() => { vi.unstubAllGlobals(); });

describe('alarm runner · fireAlarm', () => {
  it('首次到点：新建通知 + 标记 firedAt；重复触发（已 fired）直接忽略', async () => {
    const c = stubChrome();
    await upsertRecord(rec('travel:arrive'));
    await fireAlarm('travel:arrive');
    expect(c.created).toHaveLength(1);
    expect(c.created[0].id).toBe(alarmNotificationId(rec('travel:arrive')));
    expect(c.created[0].options).toMatchObject({ title: 't-travel:arrive', silent: true, requireInteraction: true });
    expect((await getRecord('travel:arrive'))?.firedAt).toBeTypeOf('number');
    expect(ringMocks.playRing).toHaveBeenCalledTimes(1);
    await fireAlarm('travel:arrive');
    expect(c.created).toHaveLength(1);
    expect(ringMocks.playRing).toHaveBeenCalledTimes(1);
  });

  it('多闹钟到点合并进同一张通知（update 文案），活动状态落 session', async () => {
    const c = stubChrome();
    await upsertRecord(rec('travel:arrive'));
    await upsertRecord(rec('drug:ready', { fireAt: FIRE + 1 }));
    await fireAlarm('travel:arrive');
    await fireAlarm('drug:ready');
    expect(c.created).toHaveLength(1);
    expect(c.updated).toHaveLength(1);
    expect(c.updated[0].id).toBe(c.created[0].id);
    expect(c.updated[0].options.title).toContain('2 个提醒');
    expect(c.session['alarm.activeNotif']).toMatchObject({ id: c.created[0].id, count: 2 });
  });

  it('stopActiveAlarm：清通知 + 清 session 活动状态 + 停铃', async () => {
    const c = stubChrome();
    await upsertRecord(rec('travel:arrive'));
    await fireAlarm('travel:arrive');
    await stopActiveAlarm();
    expect(c.cleared).toEqual([c.created[0].id]);
    expect(c.session['alarm.activeNotif']).toBeUndefined();
    expect(ringMocks.stopRing).toHaveBeenCalled();
  });
});

describe('alarm runner · 通知点击 / 关闭', () => {
  it('点通知卡片：清通知 + 打开对应页面（外链优先；popup 走扩展路由）+ 停铃', async () => {
    const c = stubChrome();
    bindAlarmNotificationClick();
    await upsertRecord(rec('travel:arrive', { onClick: { popup: '#/travel' } }));
    await upsertRecord(rec('drug:ready', { onClick: { url: 'https://www.torn.com/item.php' } }));
    await fireAlarm('travel:arrive');
    c.listeners.clicked?.(alarmNotificationId(rec('travel:arrive')));
    await vi.waitFor(() => expect(c.tabs).toHaveLength(1));
    expect(c.tabs[0]).toBe('chrome-extension://ext/popup.html#/travel');
    await fireAlarm('drug:ready');
    c.listeners.clicked?.(alarmNotificationId(rec('drug:ready', { fireAt: FIRE })));
    await vi.waitFor(() => expect(c.tabs).toHaveLength(2));
    expect(c.tabs[1]).toBe('https://www.torn.com/item.php');
    expect(ringMocks.stopRing).toHaveBeenCalled();
  });

  it('手动关闭通知（×）：重置活动通知，下一个到点重新起卡（不 update 到已消失的 id）', async () => {
    const c = stubChrome();
    bindAlarmNotificationClick();
    await upsertRecord(rec('travel:arrive'));
    await fireAlarm('travel:arrive');
    const firstId = c.created[0].id;
    c.listeners.closed?.(firstId);
    await vi.waitFor(() => expect(c.session['alarm.activeNotif']).toBeUndefined());
    await upsertRecord(rec('drug:ready', { fireAt: FIRE + 1 }));
    await fireAlarm('drug:ready');
    expect(c.created).toHaveLength(2);
    expect(c.updated).toHaveLength(0);
  });
});
