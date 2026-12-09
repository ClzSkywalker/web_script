// 下载命名兜底（core/downloadName.ts）：Chromium 150+ 对 blob: URL 忽略 download() 的 filename 参数，
// onDeterminingFilename 监听器按「发起前登记的 url → 文件名」suggest() 成为唯一命名通道。
// 回归点：监听器必须对每条下载恰好 suggest 一次；他人扩展的下载不插手；
// SW 内存丢失（被回收 / 页面上下文发起）时从 chrome.storage.session 找回。
import { afterEach, describe, expect, it, vi } from 'vitest';
import { installDownloadNameListener, sweepDownloadNames, trackDownloadName } from '../lib/core/downloadName';

type SuggestArg = { filename?: string; conflictAction?: string } | undefined;
type Listener = (item: { url: string; filename?: string; byExtensionId?: string }, suggest: (s?: { filename?: string; conflictAction?: string }) => void) => void;

afterEach(() => { vi.unstubAllGlobals(); });

/** 每个用例独立的 fake chrome：downloads 事件收集监听器，storage.session 是普通对象 */
function setup() {
  const listeners: Listener[] = [];
  const session: Record<string, unknown> = {};
  vi.stubGlobal('chrome', {
    runtime: { id: 'ext-id' },
    storage: {
      session: {
        get: (k: string) => Promise.resolve(k in session ? { [k]: session[k] } : {}),
        set: (o: Record<string, unknown>) => { Object.assign(session, o); return Promise.resolve(); },
      },
    },
    downloads: {
      download: vi.fn(),
      onDeterminingFilename: { addListener: (cb: Listener) => { listeners.push(cb); } },
    },
  });
  /** 模拟 Chromium 文件名裁定：跑掉一轮微任务让异步 suggest 落地，再收集结果 */
  async function determine(item: { url: string; byExtensionId?: string }): Promise<SuggestArg[]> {
    const cb = listeners[0];
    if (!cb) throw new Error('onDeterminingFilename listener not installed');
    const calls: SuggestArg[] = [];
    cb(item, (s) => { calls.push(s); });
    await new Promise<void>((r) => setTimeout(r, 0));
    return calls;
  }
  return { listeners, session, determine };
}

describe('下载命名兜底 · onDeterminingFilename', () => {
  it('登记后按登记值命名（内存命中，同步 suggest），消费后清登记', async () => {
    const { session, determine } = setup();
    await trackDownloadName('blob:u1', 'TornWorkbench/auto/settings.json', 'overwrite');
    installDownloadNameListener();
    expect(await determine({ url: 'blob:u1' })).toEqual([{ filename: 'TornWorkbench/auto/settings.json', conflictAction: 'overwrite' }]);
    await vi.waitFor(() => expect((session['downloadNames'] as Record<string, unknown>)?.['blob:u1']).toBeUndefined());
  });

  it('他人扩展发起的下载：裸 suggest 不插手', async () => {
    const { determine } = setup();
    installDownloadNameListener();
    expect(await determine({ url: 'https://dl.example/x.iso', byExtensionId: 'another-ext' })).toEqual([undefined]);
  });

  it('内存丢失（SW 被回收 / 页面上下文发起）：从 storage.session 找回', async () => {
    const { session, determine } = setup();
    session['downloadNames'] = { 'blob:u2': { filename: 'TornWorkbench/config/torn-workbench-config-20261209-1200.json', conflict: 'uniquify', ts: Date.now() } };
    installDownloadNameListener();
    expect(await determine({ url: 'blob:u2' })).toEqual([{ filename: 'TornWorkbench/config/torn-workbench-config-20261209-1200.json', conflictAction: 'uniquify' }]);
    await vi.waitFor(() => expect((session['downloadNames'] as Record<string, unknown>)?.['blob:u2']).toBeUndefined());
  });

  it('完全未登记的下载：裸 suggest 接受默认名（下载不卡死）', async () => {
    const { determine } = setup();
    installDownloadNameListener();
    expect(await determine({ url: 'blob:u3' })).toEqual([undefined]);
  });

  it('同一 downloads 对象重复安装幂等', () => {
    const { listeners } = setup();
    installDownloadNameListener();
    installDownloadNameListener();
    expect(listeners).toHaveLength(1);
  });

  it('sweep 只清超时孤儿，保留在途登记', async () => {
    const { session } = setup();
    const stale = Date.now() - 11 * 60_000;
    session['downloadNames'] = {
      'blob:dead': { filename: 'a.json', conflict: 'overwrite', ts: stale },
      'blob:alive': { filename: 'b.json', conflict: 'uniquify', ts: Date.now() },
    };
    await sweepDownloadNames();
    const left = session['downloadNames'] as Record<string, unknown>;
    expect(left['blob:dead']).toBeUndefined();
    expect(left['blob:alive']).toBeDefined();
  });
});
