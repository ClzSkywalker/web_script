// 经济收益模块 · 类型定义（需求 docs/经济收益/需求文档.md）
// 记账模型：钱（cash）与物品（item）两本账 × 流入/流出/消耗三类流水。
// 关键规则（§3.2/§3.3）：物品只要离开账本（卖出/赠予/被抢/丢弃/消耗）一律记「物品流出」，
// 所以「分红发物 + 之后卖出」不会重复计价。

/** 点数在物品账里的 id */
export const POINTS_ITEM_ID_SENTINEL = -1;

/**
 * 股票也进物品账（钱 ↔ 股票是资产置换，放进同一本账才不会显示成大额亏损）。
 * 物品 id 是正数、点数是 -1，股票占用 -1001 起的负号段，避免与物品 id 撞号。
 */
export const STOCK_ITEM_BASE = -1000;
export const stockItemId = (stockId: number): number => STOCK_ITEM_BASE - stockId;
export const stockIdOfItem = (itemId: number): number => STOCK_ITEM_BASE - itemId;
export const isStockItem = (itemId: number): boolean => itemId <= STOCK_ITEM_BASE;

/** 原始日志条目（官方 /v2/user/log 返回结构，只保留本模块用到的字段） */
export interface RawLogEntry {
  id: string;
  timestamp: number;
  details: { id: number; title: string; category: string };
  data?: Record<string, unknown>;
  params?: Record<string, unknown>;
}

export type FlowKind = 'cash' | 'item';
export type FlowDir = 'in' | 'out';
/** 物品离开账本的原因——决定它算「消费」还是「资产转出」 */
export type ItemReason = 'purchase' | 'consume' | 'sale' | 'gift' | 'loss'
  /** 暂存（会回补）：包裹装箱 / 赛车上场——物品离开账本但不是损失，回补那条成对，
   *  整轮净额为 0（收别人的礼物开箱时只有「回补」一条，就是真实流入） */
  | 'hold';

/** 点数当作物品记账（虚拟物品 id = -1）：买点数 = 钱出 + 点数入，用点数 = 点数消耗 */
export const POINTS_ITEM_ID = -1;
export const POINTS_ITEM_NAME = '点数';

export interface LedgerPost {
  kind: FlowKind;
  dir: FlowDir;
  /** 现金：金额；物品：数量（估值在报表阶段按单价折算） */
  amount: number;
  itemId?: number;
  qty?: number;
  reason?: ItemReason;
  /** 物品的实际金额（买入实付 / 卖出实收）：有值时优先用它，避免用市场价凭空造出盈亏 */
  value?: number;
  /** 表外备忘：帮派物资（借入 / 使用）只记数量，不计收支、不进净收益（需求 §3.4） */
  memo?: boolean;
}

/** 现金科目（用于收支表分类，与需求 §6 的 M 编号一一对应） */
export type CashCategory =
  | 'market_sell' | 'bazaar_sell' | 'stock_cash' | 'bank_interest' | 'crime' | 'mug'
  | 'bounty' | 'mission' | 'faction_profit' | 'labor' | 'transfer_in' | 'points_sell' | 'asset_sell' | 'company_profit'
  /** 股票买卖：钱 ↔ 证券的资产置换，金额进现金账但不进物品账 */
  | 'stock_buy' | 'stock_sell'
  | 'purchase' | 'fee' | 'refill' | 'loan_interest' | 'travel' | 'casino' | 'bounty_place'
  | 'transfer_out' | 'points_buy' | 'faction_deposit' | 'other'
  /** 官方索引兜底层新增的科目：NPC 商店买卖、赌场赢、被抢、其他收入 */
  | 'shop_sell' | 'shop_buy' | 'casino_win' | 'mugged' | 'other_in'
  /** 玩家交易（面对面交易成交）：收款 / 付款 */
  | 'trade_sell' | 'trade_buy'
  /** 内部往来：帮派资金、公司资金与个人钱包之间的转移（不计收支） */
  | 'internal'
  /** 公司提取（director pay）：公司钱即我的钱，内部转移；金额另由经营数据确认为收入 */
  | 'company_withdraw';

export const CASH_LABEL: Record<CashCategory, { label: string; dir: FlowDir }> = {
  market_sell: { label: '市场卖出', dir: 'in' },
  bazaar_sell: { label: '摆摊卖出', dir: 'in' },
  stock_cash: { label: '股票分红（现金）', dir: 'in' },
  bank_interest: { label: '银行 / 离岸利息', dir: 'in' },
  crime: { label: '犯罪收益', dir: 'in' },
  mug: { label: '抢钱', dir: 'in' },
  bounty: { label: '悬赏所得', dir: 'in' },
  mission: { label: '任务奖励', dir: 'in' },
  faction_profit: { label: '帮派收益', dir: 'in' },
  labor: { label: '工资 / 公司提取', dir: 'in' },
  transfer_in: { label: '他人转账', dir: 'in' },
  points_sell: { label: '点数卖出', dir: 'in' },
  asset_sell: { label: '资产卖出', dir: 'in' },
  company_profit: { label: '公司利润（老板 / 分成）', dir: 'in' },
  stock_sell: { label: '股票卖出', dir: 'in' },
  stock_buy: { label: '股票买入', dir: 'out' },
  purchase: { label: '买入物品', dir: 'out' },
  fee: { label: '手续费', dir: 'out' },
  refill: { label: 'refill（点数）', dir: 'out' },
  loan_interest: { label: '贷款利息', dir: 'out' },
  travel: { label: '旅行 / 海外', dir: 'out' },
  casino: { label: '赌场', dir: 'out' },
  bounty_place: { label: '挂悬赏', dir: 'out' },
  transfer_out: { label: '转出给他人', dir: 'out' },
  points_buy: { label: '点数买入', dir: 'out' },
  faction_deposit: { label: '帮派资金往来', dir: 'out' },
  internal: { label: '内部转移', dir: 'out' },
  company_withdraw: { label: '公司提取', dir: 'in' },
  other: { label: '其他', dir: 'out' },
  shop_sell: { label: '商店卖出（NPC）', dir: 'in' },
  trade_sell: { label: '玩家交易收款', dir: 'in' },
  trade_buy: { label: '玩家交易付款', dir: 'out' },
  shop_buy: { label: '商店买入（NPC / 海外）', dir: 'out' },
  casino_win: { label: '赌场赢', dir: 'in' },
  mugged: { label: '被抢', dir: 'out' },
  other_in: { label: '其他收入', dir: 'in' },
};

/** 落库的账本事件（一条日志 → 若干分录） */
export interface LedgerEvent {
  id: string;
  ts: number;
  title: string;
  category: string;
  ruleId: string;
  posts: LedgerPost[];
  cashCategory?: CashCategory;
  /** 该条日志确认属于收入/支出，但官方 data 里没有金额（如 Company director pay） */
  missingAmount?: boolean;
  /** 内部往来（帮派/公司资金）：只做余额对账，不进收入、不计支出 */
  internal?: boolean;
  /** 归属说明（如「分成结算给 #123」），UI 展示用 */
  note?: string;
}

/** 一条日志的解析结果 */
export interface ParseResult {
  event: LedgerEvent | null;
  /** true = 属于「已知忽略」（训练/行程/列表等），不进未识别池 */
  ignored: boolean;
}

/** 物品估值：unitPrice = max(官方回收价, 官方估值 Value)（需求 §4） */
export interface ItemQuote {
  itemId: number;
  name: string;
  official: number | null;
  market: number | null;
  unitPrice: number | null;
}

/** 每日快照（底账：用于对账，不参与记账） */
export interface EconSnapshot {
  date: string;                 // YYYY-MM-DD (UTC)
  ts: number;
  money?: Record<string, unknown>;
  networth?: Record<string, unknown>;
  personalstats?: Record<string, unknown>;
}

/** 手动科目（贷款利息、工资、分成） */
export interface ManualEntry {
  id: string;
  type: 'loan' | 'salary' | 'share';
  label: string;
  /** 贷款：本金；工资/分成：月额或比例 */
  principal?: number;
  /** 月利率（贷款）或分成比例（0~1，代持） */
  rate?: number;
  startDate?: string;           // YYYY-MM-DD
  endDate?: string;
  monthlyAmount?: number;       // 工资 / 固定分成
  note?: string;
}

/** 模块配置（settings 单行） */
export interface EconConfig {
  /** 点数单价（refill 折算用；为空则实时取点数市场价） */
  pointsPrice?: number | null;
  /** 赌场是否计入收支（默认计入：实测是主要支出之一）；关掉则下注与赢回一起不进账 */
  includeCasino: boolean;
  /** 公司身份：老板（公司钱即我的钱）/ 代持（只拿分成）/ 无关 */
  companyMode: 'director' | 'proxy' | 'none';
  /** 代持分成比例（0~1），仅 proxy 用 */
  proxySharePct?: number | null;
  /** 老板 / 委托人 XID：转给他们的钱算分成结算（内部往来），不算支出 */
  principalXids?: number[];
  /**
   * 逐笔改判（日志 id → 判定）：同一个物品一半是自己的、一半是帮派的，
   * 日志里没有来源字段，只能在「物品使用」这一笔上人工指定。
   * 只有这一处来源标注——不再有「整类默认」：同一物品不同批次来源不同，整类默认为帮派物资
   * 会把真实消耗漏记成免支（v0.6.22 移除）。
   * 'faction' = 这笔用帮派物资（只做备忘）；'own' = 这笔算自己的（按估值计消耗）
   */
  memoOverrides?: Record<string, 'faction' | 'own'>;
  /** 日志已处理到的水位线（最新 ts） */
  watermarkTs?: number;
}
