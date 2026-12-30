// 提醒闹钟 · 铃声（ring）副作用层测试：内置走扩展源 URL、用户铃声 Blob 直传（不再 data URL）、缺失回退
import 'fake-indexeddb/auto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { DB } from '../lib/core/db';
import { playRing, resolveSound } from '../lib/core/alarm/ring';

let sent: Array<Record<string, unknown>> = [];

function stubChrome() {
  sent = [];
  vi.stubGlobal('chrome', {
    runtime: {
      id: 'ext',
      getURL: (p: string) => `chrome-extension://ext/${p}`,
      getContexts: () => Promise.resolve([{ contextType: 'OFFSCREEN_DOCUMENT' }]),   // 文档已就绪，不触发创建
      sendMessage: (m: Record<string, unknown>) => { sent.push(m); return Promise.resolve({ ok: true, id: m.id }); },
    },
    offscreen: { createDocument: () => Promise.resolve(), closeDocument: () => Promise.resolve() },
  });
}

beforeEach(async () => {
  await DB.init();
  await DB.clear('rings');
  stubChrome();
});
afterEach(() => { vi.unstubAllGlobals(); });

describe('alarm ring', () => {
  it('resolveSound：默认值、loop/autoStop 钳制、音量 0–1', () => {
    expect(resolveSound()).toEqual({ file: 'audio/birds-ambience.ogg', loop: true, autoStopSec: 60, volume: 0.9 });
    expect(resolveSound({ enabled: true, loop: false, autoStopSec: 0, volume: 2 })).toMatchObject({ loop: false, autoStopSec: 0, volume: 1 });
    expect(resolveSound({ enabled: true, autoStopSec: -5 }).autoStopSec).toBe(60);
    expect(resolveSound({ enabled: true, autoStopSec: 99999 }).autoStopSec).toBe(3600);
    expect(resolveSound({ enabled: true, file: 'user:a.ogg' }).file).toBe('user:a.ogg');
  });

  it('内置铃声：发扩展源 URL，不带 blob', async () => {
    const ok = await playRing({ enabled: true });
    expect(ok).toBe(true);
    expect(sent).toHaveLength(1);
    expect(sent[0]).toMatchObject({
      target: 'offscreen-copy', type: 'audio:play', url: 'chrome-extension://ext/audio/birds-ambience.ogg', loop: true, autoStopSec: 60, volume: 0.9,
    });
    expect(sent[0].blob).toBeUndefined();
  });

  it('用户铃声：从 rings 表读 Blob 直传（结构化克隆），不再转 base64 data URL', async () => {
    const blob = new Blob(['x'], { type: 'audio/ogg' });
    await DB.put('rings', { name: 'a.ogg', blob, addedAt: 1 });
    const ok = await playRing({ enabled: true, file: 'user:a.ogg' });
    expect(ok).toBe(true);
    expect(sent).toHaveLength(1);
    expect(sent[0].blob).toBeInstanceOf(Blob);
    expect((sent[0].blob as Blob).type).toBe('audio/ogg');
    expect(sent[0].url).toBeUndefined();
  });

  it('用户铃声不存在：返回 false，不发消息（不静默播错铃声）', async () => {
    const ok = await playRing({ enabled: true, file: 'user:missing.ogg' });
    expect(ok).toBe(false);
    expect(sent).toHaveLength(0);
  });
});
