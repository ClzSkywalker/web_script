// Torn 聊天桥 · 隔离世界内容脚本（v0.6.31 起只剩这一个世界）
//
// 职责：监听扩展页的 {type:'torn:openDm'} → 点一次该玩家**已存在**的聊天页签 → 回报结果。
// 脚本自身零网络请求；不读 React fiber、不合成输入、不代替用户搜索（合规边界见 lib/torn-site/openDm.ts）。
//
// 为什么不再需要 MAIN 世界脚本：只有「直调 tchat 内部 openDm」才必须跑在页面世界（fiber 键在隔离世界
// 看不到）。砍掉那条路径后，点击已存在的元素与读 DOM 都在隔离世界完成，协议也从 postMessage 双跳
// 变成一次 runtime 消息（lib/torn-site/protocol.ts）。
import { defineContentScript, browser } from '#imports';
import { MSG_OPEN_DM } from '../lib/torn-site/protocol';
import { handleOpenDm } from '../lib/torn-site/openDm';
import { logger } from '../lib/core/log';

const log = logger('chat');

export default defineContentScript({
  matches: ['https://www.torn.com/*'],
  runAt: 'document_idle',
  main() {
    // 纯同步：点一下已存在的页签不需要等任何东西，直接 sendResponse 回结果。
    // （早期三跳链路要走 postMessage + 等 MAIN 世界回传，才有 return true 与 15s 兜底超时；
    //   v0.6.31 删掉那条链路后这些都不需要了。）
    browser.runtime.onMessage.addListener((msg: unknown, _sender, sendResponse) => {
      const m = msg as { type?: string; xid?: unknown; name?: unknown } | null;
      if (m?.type !== MSG_OPEN_DM) return false;
      sendResponse(handleOpenDm(Number(m.xid), String(m.name ?? '')));
      return false;
    });
    log.info('聊天桥（隔离世界）已注入');
  },
});
