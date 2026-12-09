// offscreen blob URL（备份落盘的文件名救星）：SW 没有 DOM，blob URL 由 offscreen document 代建。
// 回归点：离屏文档可能是**旧构建留下的**——脚本不认识 blob:create → 不应答/乱应答，
// 只按 URL 查重会误判「文档已就绪」→ 静默退回 data: URL → 下载文件名又变「下载 (N).json」。
// 约定：应答必须带回合请求 id；第一次拿不到合法应答就关掉文档重建再试一次。
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createBlobUrl } from '../lib/core/offscreen';

afterEach(() => { vi.unstubAllGlobals(); });

interface OffscreenStub {
  url(): string | null;
  created: number[];
  closed: number[];
}

/** docMode: 'stale' = 残留旧文档（不应答）；'foreign' = 有文档但应答 id 对不上；'fresh' = 应答合法 */
function setup(docMode: 'stale' | 'foreign' | 'fresh'): OffscreenStub {
  const created: number[] = [];
  const closed: number[] = [];
  const state: { url: string | null } = { url: 'chrome-extension://ext/offscreen-copy.html' };  // 一开始就有一份残留文档
  vi.stubGlobal('chrome', {
    runtime: {
      getURL: (p: string) => `chrome-extension://ext/${p}`,
      getContexts: ({ documentUrls }: { documentUrls?: string[] }) =>
        Promise.resolve(state.url && documentUrls?.includes(state.url)
          ? [{ contextType: 'OFFSCREEN_DOCUMENT', documentUrl: state.url }]
          : []),
      sendMessage: (m: { type: string; id?: string }) => {
        if (m.type !== 'blob:create' || !state.url) return Promise.resolve(null);   // 无文档：无接收方
        if (created.length === 0 && docMode !== 'fresh') {                          // 第一份 = 残留旧文档（仅 stale/foreign 场景）
          return docMode === 'stale'
            ? Promise.resolve(undefined)                                            // 旧脚本不认识这条消息
            : Promise.resolve({ ok: true, id: '别人抢答的', url: 'blob:stale' });
        }
        return Promise.resolve({ ok: true, id: m.id, url: `blob:chrome-extension://ext/${m.id}` });
      },
    },
    offscreen: {
      createDocument: () => { created.push(1); state.url = 'chrome-extension://ext/offscreen-copy.html'; return Promise.resolve(); },
      closeDocument: () => { closed.push(1); state.url = null; return Promise.resolve(); },
    },
  });
  return { url: () => state.url, created, closed };
}

describe('offscreen blob URL · 应答校验与残留文档自愈', () => {
  it('残留旧文档不应答：关掉重建一次后拿到合法 blob URL', async () => {
    const s = setup('stale');
    const url = await createBlobUrl('hello');
    expect(url).toMatch(/^blob:chrome-extension:\/\/ext\/blob-/);
    expect(s.closed).toHaveLength(1);          // 残留文档被关掉
    expect(s.created).toHaveLength(1);         // 重建了一份
  });

  it('应答 id 对不上（第三方抢答）：同样重建重试', async () => {
    const s = setup('foreign');
    const url = await createBlobUrl('hello');
    expect(url).toMatch(/^blob:chrome-extension:\/\/ext\/blob-/);
    expect(s.closed).toHaveLength(1);
  });

  it('文档本就正常：不重建、直接返回', async () => {
    const s = setup('fresh');
    const url = await createBlobUrl('hello');
    expect(url).toMatch(/^blob:chrome-extension:\/\/ext\/blob-/);
    expect(s.created).toHaveLength(0);
    expect(s.closed).toHaveLength(0);
  });
});
