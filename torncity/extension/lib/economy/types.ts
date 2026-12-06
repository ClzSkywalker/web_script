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

/**
 * 捐赠礼包（Donator Pack）的物品 id：一个管 31 天捐赠者状态，长度正好等于经常性覆盖的窗口，
 * 所以「每 31 天烧几个」就是维持捐赠者身份的成本（见 recurring.ts 的 donator_pack 行）。
 */
export const DONATOR_ITEM_ID = 283;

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

/**
 * 现金科目：一个科目只对应一种官方日志类型，不把两类日子的钱塞进一个名字里
 * （v0.7.40 起）。命名就是官方类型的翻译，「比官方更细」这件事只发生在口径上，不发生在名字上。
 * 官方日志的「类别 / 类型」原文另存于 LedgerEvent.category / title，明细里并排展示。
 */
export type CashCategory =
  // ── 收入 ──────────────────────────────────────────────
  /** 物品市场卖出（Item market sell） */
  | 'itemmarket_sell'
  /** 集市卖出（Bazaar sell） */
  | 'bazaar_sell'
  /** 商店卖出（Item shop sell，NPC 回收） */
  | 'shop_sell'
  /** 海外卖出（Item abroad sell） */
  | 'abroad_sell'
  /** 玩家交易收款（Trade money incoming / accepted） */
  | 'trade_sell'
  /** 他人转账（Money receive） */
  | 'transfer_in'
  /** 抢钱（Attack mug receive） */
  | 'mug'
  /** 犯罪收益（Crime success money gain） */
  | 'crime'
  /** 犯罪支出（官方 Crime 类别里往流出的一侧，如雇人做案付的钱） */
  | 'crime_cost'
  /** 悬赏所得（Bounty claim） */
  | 'bounty'
  /** 任务奖励（Missions complete / Mission rewards） */
  | 'mission'
  /** 打工工资（Job pay） */
  | 'job_pay'
  /** 公司工资（Company employee pay） */
  | 'company_pay'
  /** 公司利润（经营数据：老板全额 / 代持分成，非日志） */
  | 'company_profit'
  /** 公司提取（Company director pay）：公司钱即我的钱，算内部往来 */
  | 'company_withdraw'
  /** 帮派收益（Faction money balance change receive / OC 奖励） */
  | 'faction_profit'
  /** 点数卖出（Points market sell） */
  | 'points_sell'
  /** 资产卖出（Property sell） */
  | 'asset_sell'
  /** 股票卖出（Stock sell） */
  | 'stock_sell'
  /** 股票分红（Stock special money / Stock special withdrawal ready） */
  | 'stock_cash'
  /** 银行利息（Bank） */
  | 'bank_interest'
  /** 离岸利息（Offshore bank interest） */
  | 'offshore_interest'
  /** 支票兑现（Cashiers check withdraw）：彩票奖金等以支票入账，兑现时才进钱包 */
  | 'check_cash'
  /** 赌场赢（赌场结算条） */
  | 'casino_win'
  /** 赛车奖金（Racing receive winnings） */
  | 'racing_win'
  /** 赛车退款（Racing receive refund） */
  | 'racing_refund'
  /** 旅行退款（Travel refund 类） */
  | 'travel_in'
  /** 手工收入（手动项：月薪 / 分成，无日志） */
  | 'labor'
  | 'other_in'
  // ── 支出 ──────────────────────────────────────────────
  /** 集市买入（Bazaar buy） */
  | 'bazaar_buy'
  /** 物品市场买入（Item market buy） */
  | 'itemmarket_buy'
  /** 商店买入（Item shop buy） */
  | 'shop_buy'
  /** 海外买入（Item abroad buy） */
  | 'abroad_buy'
  /** 弹药购买（Ammo buy） */
  | 'ammo_buy'
  /** 资产买入（Property 相关支出） */
  | 'asset_buy'
  /** 拍卖中标（Auction house item win） */
  | 'auction_buy'
  /** 股票买入（Stock buy） */
  | 'stock_buy'
  /** 点数买入（Points market buy） */
  | 'points_buy'
  /** 赌场（赌场下注条） */
  | 'casino'
  /** 赛车改装（Racing upgrade car） */
  | 'racing'
  /** 赛车报名费（Racing pay join fee） */
  | 'racing_fee'
  /** 旅行费用（Travel fee / business class ticket） */
  | 'travel'
  /** 学费（Education start） */
  | 'education'
  /** 医疗费（Hospital / Rehab） */
  | 'hospital'
  /** 健身房（Gym purchase） */
  | 'gym'
  /** 挂悬赏（Bounty place） */
  | 'bounty_place'
  /** 帮派资金往来（Faction deposit money 等，内部往来的日志侧） */
  | 'faction_deposit'
  /** 转出给他人（Money send） */
  | 'transfer_out'
  /** 玩家交易付款（Trade money outgoing） */
  | 'trade_buy'
  /** 被抢（Attack mug 被打） */
  | 'mugged'
  /** 手续费（Item market / Stock 交易费） */
  | 'fee'
  /** refill（点数，物品账口径的点数消耗） */
  | 'refill'
  /** 贷款利息（手动项） */
  | 'loan_interest'
  /** 内部转移：帮派 / 公司 / 银行之间搬钱，不计收支 */
  | 'internal'
  | 'other';

export const CASH_LABEL: Record<CashCategory, { label: string; dir: FlowDir }> = {
  itemmarket_sell: { label: '物品市场卖出', dir: 'in' },
  bazaar_sell: { label: '集市卖出', dir: 'in' },
  shop_sell: { label: '商店卖出', dir: 'in' },
  abroad_sell: { label: '海外卖出', dir: 'in' },
  trade_sell: { label: '玩家交易收款', dir: 'in' },
  transfer_in: { label: '他人转账', dir: 'in' },
  mug: { label: '抢钱', dir: 'in' },
  crime: { label: '犯罪收益', dir: 'in' },
  bounty: { label: '悬赏所得', dir: 'in' },
  mission: { label: '任务奖励', dir: 'in' },
  job_pay: { label: '打工工资', dir: 'in' },
  company_pay: { label: '公司工资', dir: 'in' },
  company_profit: { label: '公司利润（经营数据）', dir: 'in' },
  company_withdraw: { label: '公司提取', dir: 'in' },
  faction_profit: { label: '帮派收益', dir: 'in' },
  points_sell: { label: '点数卖出', dir: 'in' },
  asset_sell: { label: '资产卖出', dir: 'in' },
  stock_sell: { label: '股票卖出', dir: 'in' },
  stock_cash: { label: '股票分红', dir: 'in' },
  bank_interest: { label: '银行利息', dir: 'in' },
  offshore_interest: { label: '离岸利息', dir: 'in' },
  check_cash: { label: '支票兑现', dir: 'in' },
  casino_win: { label: '赌场赢', dir: 'in' },
  racing_win: { label: '赛车奖金', dir: 'in' },
  racing_refund: { label: '赛车退款', dir: 'in' },
  travel_in: { label: '旅行退款', dir: 'in' },
  labor: { label: '手工录入收入', dir: 'in' },
  other_in: { label: '其他收入', dir: 'in' },

  bazaar_buy: { label: '集市买入', dir: 'out' },
  itemmarket_buy: { label: '物品市场买入', dir: 'out' },
  shop_buy: { label: '商店买入', dir: 'out' },
  abroad_buy: { label: '海外买入', dir: 'out' },
  ammo_buy: { label: '弹药购买', dir: 'out' },
  asset_buy: { label: '资产买入', dir: 'out' },
  auction_buy: { label: '拍卖中标', dir: 'out' },
  stock_buy: { label: '股票买入', dir: 'out' },
  points_buy: { label: '点数买入', dir: 'out' },
  casino: { label: '赌场', dir: 'out' },
  racing: { label: '赛车改装', dir: 'out' },
  racing_fee: { label: '赛车报名费', dir: 'out' },
  travel: { label: '旅行费用', dir: 'out' },
  education: { label: '学费', dir: 'out' },
  hospital: { label: '医疗费', dir: 'out' },
  gym: { label: '健身房', dir: 'out' },
  bounty_place: { label: '挂悬赏', dir: 'out' },
  faction_deposit: { label: '帮派资金往来', dir: 'out' },
  transfer_out: { label: '转出给他人', dir: 'out' },
  trade_buy: { label: '玩家交易付款', dir: 'out' },
  mugged: { label: '被抢', dir: 'out' },
  fee: { label: '手续费', dir: 'out' },
  crime_cost: { label: '犯罪支出', dir: 'out' },
  refill: { label: 'refill（点数）', dir: 'out' },
  loan_interest: { label: '贷款利息', dir: 'out' },
  internal: { label: '内部转移', dir: 'out' },
  other: { label: '其他', dir: 'out' },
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

/** 手动科目：现在只手工录贷款利息（工资走日志、代持分成走经营数据的比例配置）。
 *  salary / share 是 v0.9.4 之前能建、现在只读的旧科目，留着是为了老数据照原样展示与删除。
 *  DB v12 起与配置同表（econ_config），行以 kind:'manual' 区分；kind 缺省 = 老备份/老配置包导入的行。 */
export interface ManualEntry {
  kind?: 'manual';
  id: string;
  type: 'loan' | 'salary' | 'share';
  label: string;
  /** 贷款：本金 */
  principal?: number;
  /** 月利率（贷款） */
  rate?: number;
  startDate?: string;           // YYYY-MM-DD
  endDate?: string;
  monthlyAmount?: number;       // 旧科目（salary / share）的月额，只读
  note?: string;
}

/**
 * 经常性覆盖的人工覆盖项（改了哪项就记哪项，原值仍按日志 / API 算，随时能回滚）。
 * 口径见 docs/经济收益/经常性覆盖-方案.md。
 */
export interface RecurringOverrides {
  xanaxPerDay?: number;
  xanaxPrice?: number;
  refillPrice?: number;
  /** 捐赠礼包：每 31 天烧几个（默认按日志实测；窗口内没开过礼包就按 1 个/31 天） */
  donatorPerMonth?: number;
  /** 捐赠礼包的单价（默认取当前官方估值 Value） */
  donatorPrice?: number;
  /** 合租分摊比例 0–1（默认按 used_by 人数平分） */
  rentShare?: number;
  /** 关掉的项 id */
  off?: string[];
}

/** 模块配置（settings 单行；DB v12 起与手动科目同表 econ_config，行以 kind:'config' 区分） */
export interface EconConfig {
  kind?: 'config';
  /** 经常性覆盖的人工覆盖项（用量 / 单价 / 分摊 / 开关） */
  recurring?: RecurringOverrides;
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
