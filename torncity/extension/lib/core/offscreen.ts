// offscreen document 的统一入口（MV3 Service Worker 没有 DOM，剪贴板与 blob URL 都得借它）
//
// 一个扩展同时只能存在一个 offscreen document（重复创建会抛错），所以两件事共用同一个文档：
//   · 写剪贴板（reason=CLIPBOARD）：点扫货通知跳 bazaar 时复制物品名，见 clipboard.ts
//   · 生成 blob URL（reason=BLOBS）：备份落盘用——SW 只能发 data: URL，而 Chromium 对 data: URL
//     忽略 chrome.downloads 的 filename 参数，文件会落成「下载 (N).json」；blob: URL 没有这个限制。
//     2026-12-09 用户实测「点一下图标连下 10 个「下载 (N).json」」的直接成因之一。
import { chromeApi, type ChromeLike } from './chrome';

const OFFSCREEN_PATH = 'offscreen-copy.html';
/** 消息 target：文档侧按它过滤（见 public/offscreen-copy.js） */
export const OFFSCREEN_TARGET = 'offscreen-copy';
let creating: Promise<void> | null = null;

export async function ensureOffscreen(api: ChromeLike): Promise<void> {
  const off = api.offscreen;
  if (!off?.createDocument) throw new Error('offscreen API unavailable');
  const url = api.runtime?.getURL?.(OFFSCREEN_PATH) ?? OFFSCREEN_PATH;
  // Chrome 116+ 用 getContexts 查重；更老的内核（manifest 下限 111）回退 clients.matchAll。
  let exists = false;
  if (api.runtime?.getContexts) {
    const contexts = await api.runtime.getContexts({
      contextTypes: ['OFFSCREEN_DOCUMENT'], documentUrls: [url],
    });
    exists = !!contexts?.length;
  } else {
    const clients = (globalThis as { clients?: { matchAll(): Promise<Array<{ url: string }>> } }).clients;
    if (clients) {
      const matched = await clients.matchAll();
      exists = matched.some((c) => c.url.includes(OFFSCREEN_PATH));
    }
  }
  if (exists) return;
  if (creating) { await creating; return; }
  creating = off.createDocument({
    url: OFFSCREEN_PATH,
    reasons: ['CLIPBOARD', 'BLOBS', 'AUDIO_PLAYBACK'],
    justification: '后台写剪贴板（扫货通知跳转）、生成备份 blob URL（SW 无 DOM，data: URL 会丢下载文件名），以及播放提醒闹钟铃声',
  });
  try { await creating; } finally { creating = null; }
}

/** 在 offscreen document 里把文本包成 blob URL 交给 SW；不可用（无 offscreen 权限 / 文档起不来）返回 null。
 *  应答必须带回合本次请求的 id：离屏文档可能是**旧构建留下的**（脚本不认识 blob:create → 不应答），
 *  只按 URL 查重会误判成「文档已就绪」→ 静默退回 data: URL → 下载文件名又变成「下载 (N).json」。
 *  第一次没拿到合法应答就关掉文档重建再试一次。 */
let seq = 0;
export async function createBlobUrl(text: string, mime = 'application/json'): Promise<string | null> {
  const api = chromeApi();
  if (!api?.runtime?.sendMessage || !api.offscreen) return null;
  const id = `blob-${Date.now()}-${++seq}`;
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      await ensureOffscreen(api);
      const reply = await api.runtime.sendMessage({ target: OFFSCREEN_TARGET, type: 'blob:create', id, text, mime }) as { ok?: boolean; id?: string; url?: string } | null;
      if (reply?.ok && reply.id === id && reply.url) return reply.url;
    } catch { /* 落到下面的重建 / 放弃 */ }
    if (attempt === 0) {
      try { await api.offscreen.closeDocument(); } catch { /* 本来就没有文档 */ }
      creating = null;
    }
  }
  return null;
}

/** 回收 blob URL（调用方负责延后调用：下载管理器可能还没取走内容） */
export async function revokeBlobUrl(url: string): Promise<void> {
  const api = chromeApi();
  if (!api?.runtime?.sendMessage) return;
  try {
    await api.runtime.sendMessage({ target: OFFSCREEN_TARGET, type: 'blob:revoke', url });
  } catch { /* 文档已关：blob 随文档一起回收 */ }
}
