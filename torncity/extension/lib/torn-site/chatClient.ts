// Torn 站点交互层 · 扩展页侧私聊编排（自 lib/faction-war/chat.ts 迁出，v0.5.6 抽为通用站点层）
// 合规边界（与 Torn 玩家列表私聊按钮 v0.3.2 一致）：仅在用户手动点击后触发一次；
// 不批量、不自动化、不自动发消息；本模块自身不构造任何网络请求（DM 服务端同步由 Torn 原生 tchat 完成）。
// 链路：tabs.query 定位 torn.com 标签页 → tabs.sendMessage {type:'torn:openDm'} →
//       隔离世界内容脚本点一次该玩家已存在的聊天页签 → 回传 {ok, stage, message}。
//       （v0.6.31 起不再有 MAIN 世界脚本与 React fiber 直调，见 lib/torn-site/openDm.ts 头注释）
// 降级（用户预期行为，v0.5.3 统一）：无 torn.com 标签页 / 桥未注入 / 调起失败 → 都新开标签打开
//       资料页（用户点 Start chat）；失败信息带桥回传的阶段诊断（no-chat-root / no-tab），便于定位
//       Torn 聊天 DOM 是否改版；用户名复制在**扩展页上下文**做（torn 标签页失焦时其 clipboard 会拒绝）。
// v0.5.4 用户决策：独立全屏页（mode=full）点私聊**不走聊天桥**——后台 torn 标签页定时器被 Chrome
//       强节流，链路又慢又易败；直接新开资料页。仅 popup（悬浮在 torn 页面上）走聊天桥，且优先
//       取"正在看的那个 torn 标签页"（active + lastFocusedWindow，前台无节流，与 userscript 等效）。
import { browser } from '#imports';
import { MSG_OPEN_DM, STAGE_HINTS } from './protocol';
import { getSetting } from '../core/db';
import { logger } from '../core/log';

const log = logger('chat');

export interface ChatResult {
  ok: boolean;
  message: string;
}

const TORN_PATTERN = ['https://www.torn.com/*'];

/**
 * 设置键：聊天页签恢复（点击已存在的 DM 页签，把聊天窗调出来）。
 * **默认关闭**：即使用户开启，也只点一次已有元素、不读 fiber、不合成输入；关闭时
 * 「私聊」= 开资料页 + 复制用户名（v0.6.31 按合规评审 C1 方案 A 删掉了 fiber 直调与搜索兜底）。
 */
export const DM_BRIDGE_KEY = 'tornSite.dmBridge';

/** 原生调起是否开启（读不到设置一律按关闭处理） */
export async function isDmBridgeEnabled(): Promise<boolean> {
  try { return (await getSetting<boolean>(DM_BRIDGE_KEY)) === true; } catch { return false; }
}

/**
 * 看板是否运行在独立全屏页（popup.html?mode=full）。
 * 用户决策（v0.5.4）：独立页点私聊**不走聊天桥**（后台 torn 标签页定时器被 Chrome 强节流，
 * 链路又慢又易败），直接新开资料页标签；popup（悬浮在 torn 页面上 = "在官网"）才走聊天桥直弹 DM。
 */
function isStandaloneBoard(): boolean {
  try { return new URLSearchParams(location.search).get('mode') === 'full'; } catch { return false; }
}

export async function openChatFor(xid: number, name: string): Promise<ChatResult> {
  const nick = name || `玩家${xid}`;
  // 独立全屏页：直接新开资料页（用户决策的快速路径，零等待）
  if (isStandaloneBoard()) {
    return await fallbackProfile(xid, nick, '独立页看板');
  }
  // 原生调起默认关闭（合规默认值）：关闭时直接走资料页，不发消息、不碰 torn.com 页面。
  // 用户名在扩展页指针上下文复制（与桥失败路径一致），用户到资料页点 Start chat 即可粘贴。
  if (!(await isDmBridgeEnabled())) {
    const copied = await copyName(nick);
    const fb = await fallbackProfile(xid, nick, '原生私聊调起未开启（设置页可开启）');
    return { ok: false, message: `${fb.message}${copied ? '（用户名已复制）' : ''}` };
  }
  // popup（用户正看着某个 torn 标签页）：优先取该标签页（前台、无定时器节流，链路与
  // 用户正常使用的私聊 userscript 等效），退而求其次取任意 torn 标签页
  let tabs: Array<{ id?: number; lastAccessed?: number }> = [];
  try {
    tabs = await browser.tabs.query({ url: TORN_PATTERN, active: true, lastFocusedWindow: true });
    if (!tabs.length) tabs = await browser.tabs.query({ url: TORN_PATTERN });
  } catch (e) {
    log.warn('tabs.query 失败（本地预览环境？）', e);
  }
  // 任意 torn 标签页兜底：按最近访问排序（后台页定时器被 Chrome 强节流，链路又慢又易败；
  // active+lastFocusedWindow 已在前一步优先命中前台页，此处只影响多后台页时的成功率）
  const tab = [...tabs].sort((a, b) => (b.lastAccessed ?? 0) - (a.lastAccessed ?? 0)).find((t) => t.id != null);
  if (!tab?.id) {
    return await fallbackProfile(xid, nick, '未找到 torn.com 标签页');
  }
  try {
    const resp: unknown = await browser.tabs.sendMessage(tab.id, { type: MSG_OPEN_DM, xid, name: nick });
    const r = resp as { ok?: boolean; stage?: string; message?: string } | undefined;
    if (r?.ok) {
      try { void browser.tabs.update(tab.id, { active: true }); } catch { /* 聚焦失败不影响调起结果 */ }
      return { ok: true, message: r.message || '聊天窗口已打开' };
    }
    // 桥在但调起失败（v0.5.3 按用户预期改行为）：不再只给手动指引，直接新开资料页标签——
    // 带失败阶段诊断（stage 来自内容脚本），用户名复制放扩展页（文档有焦点，必成功）
    const copied = await copyName(nick);
    const detail = r?.message || STAGE_HINTS[r?.stage ?? ''] || '未知原因';
    const fb = await fallbackProfile(xid, nick, detail);
    return { ok: false, message: `${fb.message}${copied ? '（用户名已复制）' : ''}` };
  } catch (e) {
    // 桥未注入（torn.com 页面早于扩展安装/更新打开）→ 资料页降级
    log.warn('聊天桥无响应（未注入？）', e);
    return await fallbackProfile(xid, nick, '私聊桥未就绪');
  }
}

/** 在扩展页上下文复制用户名（页面有焦点，比 torn 标签页里可靠） */
async function copyName(name: string): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(name);
    return true;
  } catch {
    return false;
  }
}

/** 降级：新标签打开资料页（用户手点 Start chat），并把降级原因带回去 */
async function fallbackProfile(xid: number, name: string, reason: string): Promise<ChatResult> {
  try {
    await browser.tabs.create({ url: `https://www.torn.com/profiles.php?XID=${xid}` });
    return { ok: false, message: `${reason}：已在新标签打开「${name}」资料页，点击 Start chat 即可私聊` };
  } catch {
    return { ok: false, message: `${reason}，且自动打开资料页失败（本地预览环境无 tabs API）` };
  }
}
