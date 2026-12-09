// 后台写剪贴板（MV3）：Service Worker 没有 DOM，统一走 offscreen document 的 CLIPBOARD reason。
// 调用点只有「点扫货通知跳 bazaar」——把命中的物品名写进剪贴板，到站后可直接搜索定位。
// 只写本地剪贴板，不读页面、不发请求、不代买。
import { chromeApi } from './chrome';
import { ensureOffscreen, OFFSCREEN_TARGET } from './offscreen';

/** 后台上下文写剪贴板；成功返回 true。失败静默（通知仍照常打开 bazaar，不让复制问题挡住主流程）。 */
export async function copyTextInBackground(text: string): Promise<boolean> {
  const value = String(text ?? '').trim();
  if (!value) return false;
  const api = chromeApi();
  if (!api?.runtime?.sendMessage || !api.offscreen) return false;
  try {
    await ensureOffscreen(api);
    const reply = await api.runtime.sendMessage({ target: OFFSCREEN_TARGET, type: 'copy', text: value });
    return !!(reply as { ok?: boolean } | null)?.ok;
  } catch {
    return false;
  }
}
