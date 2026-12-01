// Torn 聊天桥 · MAIN 世界脚本（薄壳；openDm 链在 lib/torn-site/openDm.ts，DOM 工具在 dom.ts）
// 根因（v0.5.2 架构，取代 v0.5.0 在隔离世界里的 openDm 链）：React 把 __reactProps$/__reactContainer$
//   等 fiber 键挂在 DOM 元素的 JS 属性上，扩展内容脚本的隔离世界**读不到页面 JS 设置的扩展属性**——
//   v0.5.0 的 openDm 链因此每一步都定位失败。userscript 私聊按钮（@grant none）注入页面世界所以能工作。
// 本脚本运行在页面世界（manifest content_scripts world:"MAIN"，Chrome 111+）：
//   能看到 React fiber → openDm 三级降级链可正常执行；但无 chrome.* API，
//   与隔离世界脚本（torn-chat-bridge.content.ts）用 window.postMessage 通信（协议见 lib/torn-site/protocol.ts，
//   带通道标记防撞车；ESLint 对 torn-site 的 dom/openDm 禁 chrome/browser/#imports 兜底红线）。
// 合规边界不变：纯 DOM/React fiber 操作、零网络请求；仅由用户在看板中手动逐个点击触发，不批量不自动化。
import { defineContentScript } from '#imports';
import { TORN_POST_FLAG, MSG_OPEN_DM, MSG_OPEN_DM_RESULT, type OpenDmRequest } from '../lib/torn-site/protocol';
import { handleOpenDm } from '../lib/torn-site/openDm';
import { logger } from '../lib/core/log';

const log = logger('chat');

export default defineContentScript({
  matches: ['https://www.torn.com/*'],
  world: 'MAIN',
  runAt: 'document_idle',
  main() {
    window.addEventListener('message', (e: MessageEvent) => {
      const d = e.data as OpenDmRequest | null;
      if (e.source !== window || d?.flag !== TORN_POST_FLAG || d.type !== MSG_OPEN_DM || !d.requestId) return;
      void handleOpenDm(Number(d.xid), String(d.name ?? '')).then((r) => {
        window.postMessage({ flag: TORN_POST_FLAG, type: MSG_OPEN_DM_RESULT, requestId: d.requestId, ...r }, window.location.origin);
      });
    });
    log.info('聊天桥（MAIN 世界）已注入');
  },
});
