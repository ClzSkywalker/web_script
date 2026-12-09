// 锁定物品 · 消息协议（纯函数层：只定义常量、类型与守卫，零 IO）
//
// 内容脚本在 torn.com 源读不到扩展 IndexedDB（隔离世界），所有锁读写都经 SW 转发；
// popup / PWA 同源，扩展里也统一走 SW，保证「落库 → 广播 → 防抖同步」只有一条路径。
import { instanceKey, typeKey } from './model';

export const MSG_LOCKED_GET = 'locked:get';
export const MSG_LOCKED_TOGGLE = 'locked:toggle';
export const MSG_LOCKED_CHANGED = 'locked:changed';
export const MSG_LOCKED_SEEN = 'locked:seen';
export const MSG_LOCKED_VERIFY = 'locked:verify';
export const MSG_LOCKED_NOTE = 'locked:note';
export const MSG_LOCKED_REMOVE = 'locked:remove';
export const MSG_LOCKED_RESTORE = 'locked:restore';
export const MSG_LOCKED_CLEAR = 'locked:clear';
export const MSG_LOCKED_TRASH = 'locked:trash';
export const MSG_LOCKED_IMPORT_LEGACY = 'locked:importLegacy';
export const MSG_LOCKED_OPEN = 'locked:open';
export const MSG_LOCKED_SYNC_STATUS = 'locked:syncStatus';

/** 落库后广播给所有扩展页 / 内容脚本：{ keys: 变更主键, count: 当前总数 } */
export interface LockedChanged {
  keys: string[];
  count: number;
}

/** 锁定请求：内容脚本传快照，管理页从目录加锁时只有 itemId/name */
export interface LockToggleInput {
  scope: 'instance' | 'type';
  itemId: number;
  instanceId?: number | null;
  name: string;
  snapshot?: unknown;
  /** 已是锁定态时点同一按钮 = 解锁（不做临时解锁，见方案 D4） */
  unlock?: boolean;
}

/** 本模块消息公共回执 */
export interface LockedResult {
  ok: boolean;
  error?: string;
  key?: string;
  count?: number;
}

export function lockKeyOf(input: Pick<LockToggleInput, 'scope' | 'itemId' | 'instanceId'>): string {
  return input.scope === 'instance' && input.instanceId ? instanceKey(input.instanceId) : typeKey(input.itemId);
}

/** 消息体守卫：扩展消息通道是 any，进业务前先挡一层结构脏数据 */
export function isToggleInput(v: unknown): v is LockToggleInput {
  if (typeof v !== 'object' || v === null) return false;
  const m = v as Record<string, unknown>;
  return (m.scope === 'instance' || m.scope === 'type')
    && Number.isSafeInteger(m.itemId) && (m.itemId as number) > 0
    && typeof m.name === 'string' && m.name.length > 0;
}

export function isStringArray(v: unknown): v is string[] {
  return Array.isArray(v) && v.every((s) => typeof s === 'string');
}
