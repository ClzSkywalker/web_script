// 扫货域 · 类型与默认值（需求 docs/weav3r/需求文档-扫货.md v0.4；技术文档 §3/§4）
// 两套配置模型（D7）：A = 官方回收价（基准来自内置物品表 sellPrice），B = 市场价（weav3r 实时返回）。
// 阈值形态（D8）：每层 = $/% 任一满足，且必须 ≥ 配置级「最低收益额」AND 底线。
//
// 价格体系（2026-12-08 架构修订）：回收价与市场价在底层是两套独立体系，
// 见 lib/deals/prices.ts 与 docs/weav3r/价格体系-分层规范.md；本文件只持有 PriceBook，不做跨体系取值。
import type { PriceBook } from './prices';
export type { MarketQuote, PriceBook, RecycleQuote } from './prices';

/** 价格基准来源：A 固定 sellPrice（内置物品表）；B 二选一（weav3r 完整查询实时返回） */
export type SubBase = 'sellPrice' | 'market_price' | 'bazaar_average';

export interface DealsProfile {
  /** 细分基准：A 只允许 sellPrice；B 允许 market_price / bazaar_average */
  subBase: SubBase;
  /** 展示门槛：绝对金额（$）与百分比（%），任一满足 */
  showAmt: number;
  showPct: number;
  /** 通知门槛（第二层） */
  notifyAmt: number;
  notifyPct: number;
  /** 最低收益额（AND 底线，总利润低于它一律不算机会；0 = 关） */
  minProfit: number;
  /** 数量门槛：卖家合计数量 ≥ N 才提示（0 = 关） */
  qtyMin: number;
}

export type ProfileId = 'A' | 'B';
export type NotifyMode = 'inherit' | 'on' | 'off';

export interface DealsSettings {
  enabled: boolean;
  /**
   * 回收国家白名单（只作用于配置 A · 官方回收口径，需求 D23）：
   *  · 准入：白名单内至少一国可回收的物品才扫描；
   *  · 基准：配置 A 卖出基准 = 白名单内最高回收价（同价优先 Torn）；
   *  · 空 = 不启用国家维度（沿用主城 Torn 价，与 v0.17 等价）。
   */
  recoveryCountries: string[];
  /** 兼容旧字段：历史轮询周期（秒）。新设置一律写 targetInterval，saveSettings 同步它 */
  interval: number;
  /** 每件物品的目标刷新间隔（秒）：15/30/60/120/300/600，默认 60 */
  targetInterval: number;
  notify: boolean;
  quiet: { on: boolean; from: string; to: string };
  /** 防闪烁窗口（ms，D16）：挂单消失后该时间内以相同价格再现 = 同一次机会 */
  flickerMs: number;
  /** 数据时点灰显阈值（ms，F6 #7）：listings.last_checked 距今超过它只标灰不产事件 */
  staleMs: number;
  /** 丢弃阈值（ms）：超过它该行丢弃（对账会判 gone） */
  dropMs: number;
  /** 单轮通知聚合阈值（D13）：超过它合并为一条摘要 */
  aggregateThreshold: number;
  /** 系统通知频率保险丝（条/分钟，F7 #5） */
  fusePerMin: number;
  /** 入池默认归属（无建议时取它；F3 #2） */
  defaultProfile: ProfileId;
  profiles: { A: DealsProfile; B: DealsProfile };
  /** 页面视图偏好（D20 双视图） */
  viewMode: 'card' | 'list';
}

export const PROFILE_DEFAULTS: Record<ProfileId, DealsProfile> = {
  A: { subBase: 'sellPrice', showAmt: 500, showPct: 3, notifyAmt: 1_000, notifyPct: 8, minProfit: 300, qtyMin: 0 },
  B: { subBase: 'market_price', showAmt: 10_000, showPct: 5, notifyAmt: 20_000, notifyPct: 15, minProfit: 5_000, qtyMin: 0 },
};

export const DEFAULT_SETTINGS: DealsSettings = {
  enabled: true,
  recoveryCountries: ['Torn'],
  interval: 60,
  targetInterval: 60,
  notify: true,
  quiet: { on: true, from: '23:00', to: '08:00' },
  flickerMs: 10 * 60_000,
  staleMs: 10 * 60_000,
  dropMs: 30 * 60_000,
  aggregateThreshold: 3,
  fusePerMin: 6,
  defaultProfile: 'B',
  profiles: { A: { ...PROFILE_DEFAULTS.A }, B: { ...PROFILE_DEFAULTS.B } },
  viewMode: 'card',
};

/** 每件物品的目标刷新间隔档位（秒）。15/30 为显式 opt-in；旧 60/120/300/600 保留兼容 */
export const INTERVAL_OPTIONS = [15, 30, 60, 120, 300, 600] as const;

/** 一次性闹钟：页面开着时按目标间隔唤醒页面扫描；页面关了不重建（零请求） */
export const DEALS_SCAN_ALARM = 'deals-scan-kick';
/** 闹钟唤醒页面的消息类型 */
export const DEALS_SCAN_KICK = 'deals:scan-kick';
/** 快照/流水落库后的 UI 同步消息：页面收到立即 reload，不等整轮 tick 结束（通知先于列表的修复） */
export const DEALS_UI_SYNC = 'deals:ui-sync';

/** 单件物品的池内配置 */
export interface DealsItem {
  itemId: number;
  profileId: ProfileId;
  notify: NotifyMode;
  /** 物品级覆盖开关（F5 #3：只能覆盖所属配置的展示/通知两层与数量门槛） */
  ovOn: boolean;
  ov?: { showAmt: number; showPct: number; notifyAmt: number; notifyPct: number; qtyMin: number };
  /**
   * 特殊价值过滤（可选）：命中即视为展示/通知机会，独立于利润门槛，OR 合并。
   * docs/weav3r/特殊价值过滤-方案.md（S1/S2）。
   *  · priceBelow：卖家最低单价 < value（绝对价位，严格小于）
   *  · discountVsBase：基准 − 卖家最低单价 ≥ value（按单价折价，含等号；基准 = 全地点最高回收价含 vendor）
   */
  special?: {
    mode: 'priceBelow' | 'discountVsBase';
    value: number;
    notify: boolean;
  } | null;
  /** 持久屏蔽该物品 × 卖家（D19）——状态机之前过滤 */
  ignoredSellers: number[];
  /** 两套价格体系并列存放（A8：filler 粗筛用；完整查询后各自回写自己的体系，互不填充） */
  priceBook?: PriceBook;
  /** @deprecated 旧版单基准缓存；仅作迁移兼容读取，新代码一律用 priceBook */
  lastKnownBase?: { value: number; source: SubBase; at: number };
  /** 404 物品失效标记（O7 实测：404 = Item not found；复活入口在物品池） */
  invalid?: boolean;
  invalidAt?: number;
  addedAt: number;
}

/** 去重状态机记录（物品 × 卖家，D9） */
export interface DealsSeen {
  itemId: number;
  sellerId: number;
  sellerName: string;
  state: 'active' | 'gone';
  /** 最近一次提示价（卖家最低单价）：降价重提示的基准；涨价不更新（F6 #3/#4） */
  lastPrice: number;
  lastAlertedAt: number;
  lastSeenAt: number;
  /** state=gone 的时刻（防闪烁窗口起点） */
  goneAt?: number;
}

export type DealsEventType =
  | 'alert.new'      // 新卖家满足阈值（或 gone 超时再现）
  | 'alert.drop'     // 老卖家降价重提示（D10）
  | 'sold.out'       // 上轮 active 的挂单本轮消失（灰显，不通知）
  | 'hit.sold'       // filler 命中但完整查询时挂单已消失（仅流水，不通知）
  | 'invalid'        // 物品 404（标记失效，复活入口在物品池）
  | 'ignored';       // 用户屏蔽卖家（D19）

export interface DealsEvent {
  id?: number;
  itemId: number;
  itemName: string;
  type: DealsEventType;
  sellerId?: number;
  sellerName?: string;
  /** 卖家最低单价 */
  price?: number;
  /** 卖家合计数量（全买口径） */
  qty?: number;
  base?: number | null;
  baseSource?: SubBase | null;
  profileId?: ProfileId;
  /** 全买总利润 */
  profit?: number;
  pct?: number;
  /** 数据时点：挂单行 last_checked（Unix 秒） */
  checkedAt?: number;
  /** 事件时刻（ms） */
  at: number;
  /** 通知链结果：DND 拦下保留 24h 重提资格（D18）/ 保险丝拦下只入流水（F7 #5）/
   *  同一卖家 1 分钟内已通知过（D26 冷却，只入流水） */
  notified?: 'sent' | 'summary' | 'suppressed' | 'suppressed-seen' | 'fused' | 'off' | 'seller-cooldown';
  /** 特殊价值过滤命中（用于文案/徽章区分「利润命中」与「价格命中」） */
  specialHit?: boolean;
  read?: boolean;
}

/** 完整查询归一化后的一行挂单（UI 与去重共用） */
export interface DealListing {
  sellerId: number | null;
  sellerName: string | null;
  qty: number;
  price: number;
  /** last_checked（Unix 秒）：本轮数据核实时刻，过期灰显 / 去重仍用它 */
  checkedAt: number;
  /** 首次扫到该卖家本物品的挂单时刻（Unix 秒）：重复扫描沿用，列表排序/展示用它；旧快照可能没有 */
  firstSeenAt?: number;
}

/** 每物品最近一次完整查询快照（deals_meta.listings，UI 卡片/列表数据源；不进备份） */
export interface ListingsSnapshot {
  at: number;
  base: number | null;
  baseSource: SubBase | null;
  /** 配置 A 基准的出处国家（回收国家白名单取高后的胜出地）；配置 B / 无基准 → null */
  baseCountry?: string | null;
  /** 配置 A 基准的出处店名（胜出国家里给最高价的那家店，如 General Store / Recycling Center）；未知 / 配置 B → null */
  baseShop?: string | null;
  /**
   * 特殊折价规则（discountVsBase）专用基准 = 全地点最高回收价（含 vendor 兜底，物品价格页同口径）。
   * 仅当该物品配了 discountVsBase 特殊规则时写入；其余为 null。UI/通知据此展示特殊目标。
   */
  specialBase?: number | null;
  specialBaseCountry?: string | null;
  specialBaseShop?: string | null;
  marketPrice?: number | null;
  bazaarAverage?: number | null;
  totalCount?: number | null;
  listings: DealListing[];
}

/** 触发层积压队列条目（deals_meta.queue，SW 休眠恢复靠它） */
export interface QueueEntry {
  itemId: number;
  /** 粗筛估算利润点位（排序用） */
  estPct: number;
  /** 入队时刻（ms）；积压超 QUEUE_MAX_WAIT_MS 的队尾放弃并记 hit.sold（A6） */
  enqueuedAt: number;
  /** 历史「等了几轮」计数，保留兼容；放弃判定已改为绝对时间 */
  roundsWaited: number;
}

export interface DealsMeta {
  id: 'main';
  /** 上轮完成时刻（60s 手动刷新复用窗口的判据，F2 #5） */
  lastRoundAt: number;
  /** 完成扫描批次计数（状态行「第 N 批」；原来是整池轮次） */
  round: number;
  /** 每件物品上次实际发起 filler 探针的时刻（ms）；到期分片调度的核心状态 */
  lastScannedAt: Record<number, number>;
  failCount: number;
  lastError: string | null;
  /** CF 验证窗口最近一次弹出时刻（节流，技术文档 §8） */
  cfWindowAt: number;
  /** 最近一次「连续失败」系统提醒时刻（节流） */
  lastBrokenAt: number;
  /** 最近一次 key 失效回落匿名提醒时刻（节流） */
  lastKeyErrorAt: number;
  queue: QueueEntry[];
  listings: Record<number, ListingsSnapshot>;
}

export const EMPTY_META: DealsMeta = {
  id: 'main',
  lastRoundAt: 0,
  round: 0,
  lastScannedAt: {},
  failCount: 0,
  lastError: null,
  cfWindowAt: 0,
  lastBrokenAt: 0,
  lastKeyErrorAt: 0,
  queue: [],
  listings: {},
};

/** weav3r 官方 API（OpenAPI spec 2026-12-08 实测核对：https://weav3r.dev/openapi-spec.json） */
export const W3B_BASE = 'https://weav3r.dev/api';

/* ── 请求起始节拍（pacer，v0.19）────────────────────────────────────────────
 *  同桶相邻两次请求的最小起始间隔。60s 窗口闸门只限「量」不限「速」：4 并发下
 *  起始间隔 ≈ RTT÷并发，实测 ≈20 请求/秒的突发会撞上游更短窗口的限速规则（429 频发）。
 *  filler：匿名 250ms = 封顶 240/min（官方 600 的 40%）；带 key 100ms = 600/min（10 次/秒）。
 *  key 档为用户指定的「100ms 内最多发 1 次」＝均匀间隔 100ms（2026-12-10 实测，与 v0.19 原设定一致）。
 *  full 按官方小页档（60/120 每分钟）对齐：匿名 1400ms ≈ 43/min（自压 54）、key 600ms = 100/min（自压 108）。 */
export const FILLER_GAP_MS_ANON = 250;
export const FILLER_GAP_MS_KEY = 100;   // 「100ms 内最多 1 次」＝均匀 100ms 间隔，封顶 600/min
export const FULL_GAP_MS_ANON = 1_400;
export const FULL_GAP_MS_KEY = 600;
export const fillerGapFor = (hasKey: boolean): number => (hasKey ? FILLER_GAP_MS_KEY : FILLER_GAP_MS_ANON);
export const fullGapFor = (hasKey: boolean): number => (hasKey ? FULL_GAP_MS_KEY : FULL_GAP_MS_ANON);

/** 状态灯三态（F9） */
export type LampState = 'ok' | 'degraded' | 'down';
