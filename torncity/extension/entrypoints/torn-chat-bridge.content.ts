// Torn 聊天桥 · 隔离世界脚本（薄壳；协议在 lib/torn-site/protocol.ts，扩展页编排在其 chatClient.ts）
// 职责只有两件，脚本自身绝不发起任何网络请求：
// 1) 监听扩展页（帮派战目标看板等）转发的 {type:'torn:openDm'} → 经 window.postMessage 交给
//    MAIN 世界脚本（torn-chat-main.content.ts）执行 openDm 三级降级链 → 等结果回传给扩展页。
//    为什么拆两个世界：隔离世界读不到页面 JS 挂在 DOM 上的 React fiber 键（__reactProps$ 等），
//    openDm 定位必须跑在 MAIN 世界；而 chrome.* 消息 API 只在隔离世界可用。
// 2) 右下角 🎯 入口按钮（帮派战看板业务入口）→ 发 torn:openBoard → background 打开目标看板
//    标签页（右键隐藏，localStorage 记忆）。
// 合规边界（Torn《SCRIPTING ABUSE》规则）：只读取用户手动浏览页面的 DOM；聊天调起只由用户在看板中
//   逐个手动点击触发，绝不自动化、绝不批量、不自动发消息；DM 服务端同步由 Torn 原生 tchat 完成。
import { defineContentScript, browser } from '#imports';
import {
  TORN_POST_FLAG, MSG_OPEN_DM, MSG_OPEN_DM_RESULT, MSG_OPEN_BOARD, DM_BRIDGE_TIMEOUT_MS,
  newRequestId, type BridgeResult,
} from '../lib/torn-site/protocol';
import { logger } from '../lib/core/log';

const log = logger('chat');

export default defineContentScript({
  matches: ['https://www.torn.com/*'],
  runAt: 'document_idle',
  main() {
    // ── MAIN 世界结果回传：按 requestId 配对唤醒等待者 ──
    const pending = new Map<string, { resolve: (r: BridgeResult) => void; timer: number }>();
    window.addEventListener('message', (e: MessageEvent) => {
      const d = e.data as { flag?: unknown; type?: string; requestId?: string; ok?: boolean; stage?: string; message?: string } | null;
      if (e.source !== window || d?.flag !== TORN_POST_FLAG || d.type !== MSG_OPEN_DM_RESULT || !d.requestId) return;
      const p = pending.get(d.requestId);
      if (!p) return;
      clearTimeout(p.timer);
      pending.delete(d.requestId);
      p.resolve({ ok: !!d.ok, stage: String(d.stage ?? 'unknown'), message: String(d.message ?? '') });
    });

    // ── 扩展页消息入口：torn:openDm {xid, name} → 转发 MAIN 世界 → 回传 {ok, stage, message} ──
    // 回应走 sendResponse + 同步 return true（Chrome 148 之前不认监听器返回 Promise，
    // 那时扩展页收到 undefined 会把「调起成功」误判成「桥未就绪」而直接开资料页）
    browser.runtime.onMessage.addListener((msg: unknown, _sender, sendResponse) => {
      const m = msg as { type?: string; xid?: unknown; name?: unknown } | null;
      if (m?.type !== MSG_OPEN_DM) return false;
      void forwardOpenDm(Number(m.xid), String(m.name ?? '')).then(sendResponse);
      return true;
    });

    // 整体兜底超时（15s：MAIN 链内部各级 waitFor 有界，正常亚秒级成功；
    // 失败路径超时后由扩展页降级开资料页，不让用户久等）
    function forwardOpenDm(xid: number, name: string): Promise<BridgeResult> {
      const requestId = newRequestId();
      return new Promise<BridgeResult>((resolve) => {
        const timer = window.setTimeout(() => {
          pending.delete(requestId);
          resolve({ ok: false, stage: 'timeout', message: '聊天桥响应超时' });
        }, DM_BRIDGE_TIMEOUT_MS);
        pending.set(requestId, { resolve, timer });
        window.postMessage({ flag: TORN_POST_FLAG, type: MSG_OPEN_DM, requestId, xid, name }, window.location.origin);
      });
    }

    ensureLauncher();
    log.info('聊天桥（隔离世界）已注入');
  },
});

// ── 入口按钮（🎯，帮派战看板业务入口；通用站点层只提供消息协议，不放业务入口） ──
// 点击 → background 打开看板标签页；右键 → 隐藏（localStorage 记忆）

const LAUNCHER_ID = 'fw-board-launcher';
const LAUNCHER_HIDDEN_KEY = 'fw.boardLauncherHidden';

function ensureLauncher() {
  if (document.getElementById(LAUNCHER_ID)) return;
  if (localStorage.getItem(LAUNCHER_HIDDEN_KEY) === '1') return;
  const btn = document.createElement('div');
  btn.id = LAUNCHER_ID;
  btn.textContent = '🎯';
  btn.title = '帮派战目标看板（点击打开 / 右键隐藏）';
  btn.addEventListener('click', () => { void browser.runtime.sendMessage({ type: MSG_OPEN_BOARD }); });
  btn.addEventListener('contextmenu', (e) => {
    e.preventDefault();
    localStorage.setItem(LAUNCHER_HIDDEN_KEY, '1');
    btn.remove();
  });
  document.body.appendChild(btn);
}
