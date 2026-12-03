// Torn 站点交互层 · 消息协议（隔离世界内容脚本 ↔ 扩展页的唯一契约）
//
// 历史：v0.5.2 引入时是「扩展页 → 隔离世界桥 → MAIN 世界执行器」三跳——MAIN 世界要读 React fiber
// 才能直调 tchat 内部 openDm。v0.6.31 按合规评审（2026-12-03 审核 C1）砍掉 fiber 直调与
// People 搜索兜底后，只剩「点一次已存在的聊天页签」，隔离世界直接能做，于是 MAIN 世界脚本与
// window.postMessage 通道一并删除：本协议只剩扩展页 ↔ 隔离世界的一次 runtime 消息。
//
// 合规边界（Torn《SCRIPTING ABUSE》）：不调用页面内部方法、不合成受控输入、不代替用户搜索；
// 只在用户点击「私聊」后点一次已存在的元素，零网络请求。

/** 扩展页 → 隔离世界：恢复与该玩家的聊天页签 */
export const MSG_OPEN_DM = 'torn:openDm';

/** 执行结果（stage 用于失败诊断与用户指引） */
export interface BridgeResult { ok: boolean; stage: string; message: string }

/** 失败阶段 → 用户指引（stage 由 openDm 产出、扩展页消费） */
export const STAGE_HINTS: Record<string, string> = {
  'no-chat-root': 'torn 聊天应用未加载：请刷新 torn 页面后重试',
  'no-tab': '没有与该玩家的聊天页签（先在 Torn 里和他聊过一次，或从资料页发起）',
};
