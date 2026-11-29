// Torn 站点交互层 · 消息协议（content script 双世界 ↔ 扩展页/background 的唯一契约）
// 历史：协议 v1 由帮派战目标看板引入（v0.5.2，前缀 fw:*）；v0.5.6 起「与 torn.com 站点交互」
//   从帮派战域抽为通用层（lib/torn-site/），消息 type 与 postMessage 标记同步更名 torn:*。
//   三方（background / 隔离世界桥 torn-chat-bridge / MAIN 世界执行器 torn-chat-main）必须同 commit 更新。
// 合规边界（Torn《SCRIPTING ABUSE》规则）：聊天调起只由用户逐个手动点击触发；协议本身零网络请求。

/** window.postMessage 通道标记（防与页面自身/其他脚本消息撞车） */
export const TORN_POST_FLAG = '__tornSite';

/** 扩展页 → 隔离世界桥 → MAIN 世界：调起 Torn 原生 DM 窗口 */
export const MSG_OPEN_DM = 'torn:openDm';
/** MAIN 世界 → 隔离世界桥 → 扩展页：openDm 执行结果 */
export const MSG_OPEN_DM_RESULT = 'torn:openDmResult';
/** 内容脚本 🎯 入口 → background：新标签打开扩展页 */
export const MSG_OPEN_BOARD = 'torn:openBoard';

/** 桥整体兜底超时（MAIN 链内部各级 waitFor 有界，正常亚秒级成功；失败路径超时后扩展页降级开资料页） */
export const DM_BRIDGE_TIMEOUT_MS = 15_000;

/** MAIN 世界 → 桥 → 扩展页 的 openDm 执行结果（stage 用于失败诊断与用户指引） */
export interface BridgeResult { ok: boolean; stage: string; message: string }

/** 扩展页 → MAIN 世界 openDm 请求体（经隔离世界桥透传） */
export interface OpenDmRequest {
  flag: typeof TORN_POST_FLAG;
  type: typeof MSG_OPEN_DM;
  requestId: string;
  xid: number;
  name: string;
}

/** openDm 失败阶段 → 用户指引（stage 由 MAIN 世界产出、桥透传、扩展页消费） */
export const STAGE_HINTS: Record<string, string> = {
  'no-chat-root': 'torn 聊天应用未加载：请刷新 torn 页面后重试',
  'timeout': '聊天桥响应超时：请确认 torn 页面已完全加载后重试',
};

/** 隔离请求 id（时间 36 进制 + 随机后缀；桥按其配对唤醒等待者） */
export function newRequestId(): string {
  return Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
}
