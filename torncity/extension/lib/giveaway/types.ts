// 普照助手（Giveaway）· 领域类型（纯函数层：无 DOM / 存储 / 网络依赖）
// 口径见 docs/普照助手/需求文档.md v1.2 §2；存储拆分见 docs/普照助手/技术文档.md §3。
export type GiveawayForm = 'cash' | 'item';
export type GiveawayTaskStatus = 'draft' | 'active' | 'finished';
export type GiveawayEntryStatus = 'pending' | 'sent' | 'skipped' | 'failed';

/** giveaway_task 表行（任务） */
export interface GiveawayTaskRow {
  id: string;
  name: string;
  note: string;
  form: GiveawayForm;
  status: GiveawayTaskStatus;
  /** 现金形式默认金额（正整数） */
  defaultMoney?: number;
  /** 物品形式默认物品（目录 item id 数字串）与名称快照 */
  defaultItemId?: string;
  defaultItemName?: string;
  defaultQty?: number;
  defaultMessage: string;
  /** 自动预填发送弹窗（B 档开关；默认 true） */
  autoFill: boolean;
  createdAt: number;
  updatedAt: number;
  startedAt?: number;
  finishedAt?: number;
}

/** giveaway_entry 表行（目标条目） */
export interface GiveawayEntryRow {
  id: string;
  taskId: string;
  /** 名单顺序（「下一位」按它升序） */
  seq: number;
  uid: string;
  /** 昵称快照；空串显示 #uid */
  name: string;
  money?: number;
  itemId?: string;
  itemName?: string;
  qty?: number;
  message: string;
  status: GiveawayEntryStatus;
  /** 有待确认子态（pending 且存在）：点了确认但没识别到成功提示 */
  confirmAt?: number;
  /** 结算时间（已发 / 跳过 / 失败），毫秒 */
  settledAt?: number;
}

/** 视图与领域函数使用的完整任务（含条目） */
export interface GiveawayTask extends GiveawayTaskRow {
  entries: GiveawayEntryRow[];
}

/** 一次「添加目标」写入的奖励与留言（单个 / 粘贴 / 成员三来源统一） */
export type IncomingPatch =
  | { money: number; message: string }
  | { itemId: string; itemName: string; qty: number; message: string };

export interface Incoming {
  uid: string;
  name: string;
  patch: IncomingPatch;
}

export interface PasteError {
  /** 1-based 行号（对应粘贴文本原行） */
  line: number;
  reason: string;
}

export interface Issue {
  code: string;
  text: string;
  entryId?: string;
}

export interface TaskStats {
  total: number;
  sent: number;
  pending: number;
  skipped: number;
  failed: number;
  /** pending 中带 confirmAt 的条数（包含在 pending 内） */
  confirm: number;
  processed: number;
  /** 计划合计（现金 = Σmoney，物品 = Σqty） */
  plan: number;
  /** 已发合计（sent 条目的金额 / 数量） */
  sentSum: number;
  /** 名单顺序第一条 pending（含待确认） */
  firstPending: GiveawayEntryRow | null;
  /** 名单顺序第一条 pending 且非待确认（「当前目标」提示用） */
  firstActionable: GiveawayEntryRow | null;
}

export type EntryEventType = 'markSent' | 'markFail' | 'skip' | 'confirm' | 'success' | 'notSent' | 'reset';

export interface EntryEvent {
  type: EntryEventType;
  entryId: string;
  /** 仅 reset：任务已结束且无其它进行中任务时，是否把任务自动重新打开 */
  reopenFinished?: boolean;
}

export type ActionResult = { ok: true; task: GiveawayTask } | { ok: false; reason: string };

export type IdPrefix = 'gt' | 'ge';
