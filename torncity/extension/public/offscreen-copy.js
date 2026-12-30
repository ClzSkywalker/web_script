// offscreen document：MV3 Service Worker 没有 DOM，这里代它做两件需要 DOM 的事。
//   · copy       —— 写剪贴板。Chrome 官方示例结论：offscreen document 无法聚焦，navigator.clipboard.writeText 会报
//                   "Document is not focused"，必须用 textarea + document.execCommand('copy')。
//   · blob:create / blob:revoke —— 把文本包成 blob URL 交给 SW 落盘（data: URL 会被 Chromium 忽略 filename）。
// offscreen 只能用 runtime API；回执走 sendResponse（兼容 Chrome 148 之前的版本）。
(() => {
  const api = globalThis.chrome;
  const textEl = document.querySelector('#text');
  if (!api?.runtime?.onMessage || !textEl) return;
  // 提醒闹钟铃声：一个循环音频会话（单实例；新播放先停旧的）
  let audio = null;
  let audioTimer = null;
  let audioObjectUrl = null;
  function stopAudio() {
    if (audioTimer !== null) { clearTimeout(audioTimer); audioTimer = null; }
    if (audio) {
      try { audio.pause(); audio.currentTime = 0; } catch (e) { /* ignore */ }
      audio = null;
    }
    if (audioObjectUrl) {
      try { URL.revokeObjectURL(audioObjectUrl); } catch (e) { /* ignore */ }
      audioObjectUrl = null;
    }
  }
  // 发送方必须是本扩展页面 / SW（content script 的 sender.tab 存在，不算）：防任意扩展上下文驱动 offscreen
  const SELF_ORIGIN = (() => { try { return new URL(api.runtime.getURL('')).origin; } catch { return ''; } })();
  function isSelfSender(sender) {
    if (!sender || sender.id !== api.runtime.id) return false;
    if (sender.tab) return false;
    if (typeof sender.url === 'string' && SELF_ORIGIN && !sender.url.startsWith(SELF_ORIGIN)) return false;
    return true;
  }
  // audio:play 只放行扩展自身资源（chrome-extension://<id>/…）与 data:audio/（用户上传铃声转的 data URL），
  // 不加载任意外链音频
  function isSafeAudioUrl(u) {
    const s = String(u || '');
    if (s.startsWith('data:audio/')) return true;
    return !!SELF_ORIGIN && s.startsWith(SELF_ORIGIN + '/');
  }
  api.runtime.onMessage.addListener((msg, sender, sendResponse) => {
    if (msg?.target !== 'offscreen-copy') return false;
    if (!isSelfSender(sender)) return false;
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
    if (msg.type === 'audio:play') {
      try {
        stopAudio();
        let src = null;
        if (msg.blob instanceof Blob) {
          // 用户上传铃声：Blob 直接结构化克隆过来（≤3MB；不再 base64 转 data URL）→ object URL 播放，停止时 revoke
          if (msg.blob.size > 3 * 1024 * 1024 || (msg.blob.type && !msg.blob.type.startsWith('audio/'))) {
            sendResponse({ ok: false, id: msg.id, error: 'unsupported audio blob' });
            return true;
          }
          audioObjectUrl = URL.createObjectURL(msg.blob);
          src = audioObjectUrl;
        } else if (isSafeAudioUrl(msg.url)) {
          src = String(msg.url);
        }
        if (!src) {
          sendResponse({ ok: false, id: msg.id, error: 'unsupported audio url' });
          return true;
        }
        audio = new Audio(src);
        audio.loop = msg.loop !== false;
        const vol = Number(msg.volume);
        audio.volume = Number.isFinite(vol) ? Math.max(0, Math.min(1, vol)) : 0.9;
        const p = audio.play();
        if (p && typeof p.catch === 'function') p.catch(() => { /* 自动播放策略可能拦截 */ });
        const stopSec = Number(msg.autoStopSec);
        if (Number.isFinite(stopSec) && stopSec > 0) audioTimer = setTimeout(stopAudio, stopSec * 1000);
        sendResponse({ ok: true, id: msg.id });
      } catch (e) {
        sendResponse({ ok: false, id: msg.id, error: String(e?.message ?? e) });
      }
      return true;
    }
    if (msg.type === 'audio:stop') {
      stopAudio();
      sendResponse({ ok: true });
      return true;
    }
    return false;
  });
})();
