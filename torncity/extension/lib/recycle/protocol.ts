// 海外回收域 · 消息契约（纯函数层：只放常量与类型，零 IO / 零扩展 API）
//
// 内容脚本（travel-recycle.content.ts）在 Torn 页源读不到扩展 IndexedDB / 价格池，
// 经 runtime 消息把取数与矩阵计算交给 SW；SW 只读官方价格池（6h 缓存，force 才发 1 次请求）。

import type { RecycleRow } from './model';
import type { InvItem } from './inventory';
import type { SellHintIndex } from './sellHint';

export const MSG_RECYCLE_DATA = 'recycle:data';

/** 卖货页「海外更贵」提示：SW 回每物品海外/本地回收价索引（同源价格池，不新增请求面） */
export const MSG_SELL_HINT_DATA = 'recycle:sellHint';

export interface SellHintRequest {
  type: typeof MSG_SELL_HINT_DATA;
  /** 手动刷新：忽略 6h 缓存重拉 1 次官方 /v2/torn/items */
  force?: boolean;
}

export interface SellHintPayload {
  /** itemId → 海外/本地各店回收价（只收录存在海外回收价的物品） */
  index: SellHintIndex;
  /** 数据时点（ms） */
  asOf: number;
  source: 'pool' | 'catalog';
  fresh: boolean;
}

export interface SellHintResponse {
  ok: boolean;
  data?: SellHintPayload;
  error?: string;
}

export interface RecycleRequest {
  type: typeof MSG_RECYCLE_DATA;
  /** 手动刷新：忽略 6h 缓存重拉 1 次官方 /v2/torn/items */
  force?: boolean;
}

export interface RecyclePayload {
  rows: RecycleRow[];
  /** 数据时点（ms）：价格池拉取时刻 / 静态快照生成时刻 */
  asOf: number;
  /** pool = 官方价格池（实时）；catalog = 包内静态快照（无 key / 池子不可用时的兜底） */
  source: 'pool' | 'catalog';
  /** 仅 pool 有意义：是否在 6h 新鲜期内（false = 旧值降级，UI 标「旧」） */
  fresh: boolean;
  /** 我的库存（官方 /user/inventory 分页；没 key / 权限不足 / 拉取失败时为 null） */
  inventory: RecycleInventory | null;
}

/** 浮窗用的库存快照：条目 + 时点 + 不可用原因（null = 正常） */
export interface RecycleInventory {
  items: InvItem[];
  /** 库存数据时点（ms） */
  asOf: number;
  /** 是否在 5 min 新鲜期内 */
  fresh: boolean;
  /** 读不到时给用户看的原因（无 key / 权限不足…）；有数据时为 null */
  error: string | null;
}

export interface RecycleResponse {
  ok: boolean;
  data?: RecyclePayload;
  error?: string;
}
