// offscreen document：MV3 Service Worker 没有 DOM，这里代它做两件需要 DOM 的事。
//   · copy       —— 写剪贴板。Chrome 官方示例结论：offscreen document 无法聚焦，navigator.clipboard.writeText 会报
//                   "Document is not focused"，必须用 textarea + document.execCommand('copy')。
//   · blob:create / blob:revoke —— 把文本包成 blob URL 交给 SW 落盘（data: URL 会被 Chromium 忽略 filename）。
// offscreen 只能用 runtime API；回执走 sendResponse（兼容 Chrome 148 之前的版本）。
(() => {
  const api = globalThis.chrome;
  const textEl = document.querySelector('#text');
  if (!api?.runtime?.onMessage || !textEl) return;
  api.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
    if (msg?.target !== 'offscreen-copy') return false;
    if (msg.type === 'copy') {
      try {
        textEl.value = String(msg.text ?? '');
        textEl.select();
        sendResponse({ ok: document.execCommand('copy') });
      } catch (e) {
        sendResponse({ ok: false, error: String(e?.message ?? e) });
      }
      return true;
    }
    if (msg.type === 'blob:create') {
      try {
        const url = URL.createObjectURL(new Blob([String(msg.text ?? '')], { type: String(msg.mime || 'application/json') }));
        sendResponse({ ok: true, id: msg.id, url });   // id 回传：SW 用它确认应答来自本次请求
      } catch (e) {
        sendResponse({ ok: false, id: msg.id, error: String(e?.message ?? e) });
      }
      return true;
    }
    if (msg.type === 'blob:revoke') {
      try { URL.revokeObjectURL(String(msg.url ?? '')); } catch { /* 已回收 */ }
      sendResponse({ ok: true });
      return true;
    }
    return false;
  });
})();
