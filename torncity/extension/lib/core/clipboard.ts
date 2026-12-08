// 后台写剪贴板（MV3）：Service Worker 没有 DOM，统一走 offscreen document 的 CLIPBOARD reason。
// 调用点只有「点扫货通知跳 bazaar」——把命中的物品名写进剪贴板，到站后可直接搜索定位。
// 只写本地剪贴板，不读页面、不发请求、不代买。
import { chromeApi, type ChromeLike } from './chrome';

const OFFSCREEN_PATH = 'offscreen-copy.html';
let creating: Promise<void> | null = null;

async function ensureOffscreen(api: ChromeLike): Promise<void> {
  const off = api.offscreen;
  if (!off?.createDocument) throw new Error('offscreen API unavailable');
  const url = api.runtime?.getURL?.(OFFSCREEN_PATH) ?? OFFSCREEN_PATH;
  // Chrome 116+ 用 getContexts 查重；更老的内核（manifest 下限 111）回退 clients.matchAll。
  // 一个扩展同时只能开一个 offscreen document，重复创建会抛错。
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
    reasons: ['CLIPBOARD'],
    justification: '点扫货通知跳 bazaar 时，把命中的物品名复制到剪贴板以便搜索定位',
  });
  try { await creating; } finally { creating = null; }
}

/** 后台上下文写剪贴板；成功返回 true。失败静默（通知仍照常打开 bazaar，不让复制问题挡住主流程）。 */
export async function copyTextInBackground(text: string): Promise<boolean> {
  const value = String(text ?? '').trim();
  if (!value) return false;
  const api = chromeApi();
  if (!api?.runtime?.sendMessage || !api.offscreen) return false;
  try {
    await ensureOffscreen(api);
    const reply = await api.runtime.sendMessage({ target: 'offscreen-copy', type: 'copy', text: value });
    return !!(reply as { ok?: boolean } | null)?.ok;
  } catch {
    return false;
  }
}
