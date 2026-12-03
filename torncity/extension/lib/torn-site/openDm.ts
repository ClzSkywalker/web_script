// Torn 站点交互层 · 私聊页签恢复（隔离世界执行）
//
// 职责只有一件事：该玩家已经有 DM 页签（`#chat_panel_button:{XID}`）→ 点它，把聊天窗恢复出来。
//
// 为什么只剩这一条（v0.6.31 合规评审，审核 C1 方案 A）：v0.5.2 的实现会遍历 #chatRoot 的 React fiber
// 直调 tchat 内部 `openDm()`，兜底还会自动展开 People 面板、往搜索框写用户名、点结果卡。那是
// 「驱动站点交互」，与 AGENTS.md 红线「模拟人工操作、绕过客户端交互」正面重叠，也随 Torn 前端改版
// 随时失效。删除后：无页签/点不动时，扩展页降级为「开资料页 + 复制用户名」，用户自己点一下 Start chat。
//
// 合规边界：只读 DOM、只点一次已存在的元素、零网络请求、不批量。
import { nativeClick, visible } from './dom';
import { logger } from '../core/log';

const log = logger('chat');

export interface OpenDmResult { ok: boolean; stage: string; message: string }

export function handleOpenDm(xid: number, rawName: string): OpenDmResult {
  const name = rawName || `玩家${xid}`;
  const root = typeof document !== 'undefined' ? document.getElementById('chatRoot') : null;
  if (!root) return { ok: false, stage: 'no-chat-root', message: '聊天应用未加载（无 #chatRoot）' };
  const tab = root.querySelector(`[id="chat_panel_button:${xid}"]`);
  if (!tab || !visible(tab)) {
    return { ok: false, stage: 'no-tab', message: `没有与 ${name} 的聊天页签` };
  }
  try {
    nativeClick(tab);
    return { ok: true, stage: 'tab', message: `已恢复与 ${name} 的聊天页签` };
  } catch (err) {
    log.warn('点击聊天页签失败:', err);
    return { ok: false, stage: 'error', message: (err as Error)?.message || '点击聊天页签失败' };
  }
}
