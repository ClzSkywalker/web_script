// offscreen document：MV3 Service Worker 无 DOM，这里负责把文本写进剪贴板。
// Chrome 官方示例结论：offscreen document 无法聚焦，navigator.clipboard.writeText 会报
// "Document is not focused"，必须用 textarea + document.execCommand('copy')。
// offscreen 只能用 runtime API；回执走 sendResponse（兼容 Chrome 148 之前的版本）。
(() => {
  const api = globalThis.chrome;
  const textEl = document.querySelector('#text');
  if (!api?.runtime?.onMessage || !textEl) return;
  api.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
    if (msg?.target !== 'offscreen-copy' || msg?.type !== 'copy') return false;
    try {
      textEl.value = String(msg.text ?? '');
      textEl.select();
      sendResponse({ ok: document.execCommand('copy') });
    } catch (e) {
      sendResponse({ ok: false, error: String(e?.message ?? e) });
    }
    return true;
  });
})();
