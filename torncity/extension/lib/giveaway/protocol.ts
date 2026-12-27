// 普照助手 · 跨上下文消息协议（纯函数层：常量与消息形状，零依赖；技术文档 §7.4）
// background 接 MSG_GW_SNAPSHOT_GET / MSG_GW_EVENT / MSG_GW_OPEN_DETAIL 并转发 MSG_GW_CHANGED；
// 内容脚本读快照、报事件；扩展页（store）写库后发 MSG_GW_CHANGED 让 SW 转发给 Torn 页签。
import type { EntryEvent, GiveawayTask } from './types';

export const MSG_GW_SNAPSHOT_GET = 'giveaway:snapshot';
export const MSG_GW_EVENT = 'giveaway:event';
export const MSG_GW_CHANGED = 'giveaway:changed';
export const MSG_GW_OPEN_DETAIL = 'giveaway:open-detail';
/** 内容脚本只读档案页昵称后，请后台补写到空 name 条目（需求 D11；不覆盖已有名字、不 bump updatedAt） */
export const MSG_GW_PROFILE_NAME = 'giveaway:profile-name';

/** 执行端（内容脚本浮窗 / 预填）已随 M3 交付；false 时配置页禁用开始发放 / 打开目标页 / 重新开始 */
export const GIVEAWAY_EXEC_READY = true;

export interface GiveawaySnapshot {
  active: GiveawayTask | null;
}
export interface GwSnapshotRequest {
  type: typeof MSG_GW_SNAPSHOT_GET;
}
export interface GwSnapshotResponse {
  active: GiveawayTask | null;
}
export interface GwChangedMessage {
  type: typeof MSG_GW_CHANGED;
  taskId: string;
}
export interface GwEventMessage {
  type: typeof MSG_GW_EVENT;
  taskId: string;
  event: EntryEvent;
}
export interface GwEventResponse {
  ok: boolean;
  reason?: string;
  /** 处理后进行中任务的最新快照（无进行中任务为 null）；内容脚本据此重绘 / 卸载浮窗 */
  active?: GiveawayTask | null;
}
export interface GwOpenDetailMessage {
  type: typeof MSG_GW_OPEN_DETAIL;
  taskId: string;
}
export interface GwProfileNameMessage {
  type: typeof MSG_GW_PROFILE_NAME;
  taskId: string;
  /** 当前档案页的 UID（须在名单中） */
  uid: string;
  /** 档案页只读到的昵称，已经过 normalizeProfileName 归一 */
  name: string;
}
export interface GwProfileNameResponse {
  ok: boolean;
  reason?: string;
  active?: GiveawayTask | null;
}

