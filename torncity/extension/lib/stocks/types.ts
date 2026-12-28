// 股票域 · 类型与常量（纯类型，无运行时依赖）
// 口径见 docs/股票/需求文档.md；工程约定见 docs/股票/技术文档.md §2。
// 关键字段均用真实 key 实测（需求 §10）：/user/stocks 的 bonus{available, increment, progress, frequency}、
// /torn/stocks 的 market.*、/torn/{id}/stocks 的 chart.performance（history 只有 60×60s，仅作 1 小时曲线）。

/** 收益类型：cash / item / points / energy / nerve / happy / perk（被动加成） */
export type StockKind = 'cash' | 'item' | 'points' | 'energy' | 'nerve' | 'happy' | 'perk';

export type PerfWindow = 'last_hour' | 'last_day' | 'last_week' | 'last_month' | 'last_year' | 'all_time';

export const PERF_WINDOWS: readonly PerfWindow[] = [
  'last_hour', 'last_day', 'last_week', 'last_month', 'last_year', 'all_time',
];

export const PERF_LABELS: Record<PerfWindow, string> = {
  last_hour: '1 小时',
  last_day: '1 天',
  last_week: '1 周',
  last_month: '1 月',
  last_year: '1 年',
  all_time: '全部',
};

/** 目录（/v2/torn/stocks）一行；bonus 以行情接口为准（catalog 只兜底 logo / 名称） */
export interface StockRow {
  id: number;
  sym: string;
  name: string;
  passive: boolean;
  /** 分红周期（天）：7 / 31 */
  frequency: number;
  /** 第一块所需股数 */
  requirement: number;
  /** 官方 bonus.description 原文 */
  description: string;
  price: number;
  cap: number;
  shares: number;
  investors: number;
  logo: string | null;
}

/** 官方 chart.performance 的单个窗口（字段原样：change / change_percentage → changePct） */
export interface PerfStat {
  change: number;
  changePct: number;
  start: number;
  end: number;
  high: number;
  low: number;
}

/** /v2/torn/{id}/stocks：TornStock + chart */
export interface StockDetail extends StockRow {
  /** 六窗口；接口缺 chart 时为 null（研究页降级为仅 Tornsy 指标） */
  performance: Record<PerfWindow, PerfStat> | null;
  /** chart.history：60 点 × 60s，时间倒序（最新在前） */
  minuteHistory: { timestamp: number; price: number; change: number }[];
}

/** 股票域解析后的分红信息（parseStockBonus + classifyKind 的合成结果） */
export interface ParsedBonus {
  kind: StockKind;
  /** cash → 金额；points/energy/nerve/happy → 数量；item → 0（数量看 qty）；perk → 0 */
  amount: number;
  /** item 专用：物品名（如 `Drug Pack`） */
  itemName?: string;
  /** item 专用：数量 */
  qty?: number;
  /** 原始文案 */
  raw: string;
}

export interface UserTx {
  id: number;
  shares: number;
  price: number;
  timestamp: number;
}

/** /v2/user/stocks 一项（实测：active={available,increment,progress,frequency}；passive 同构，progress=frequency） */
export interface UserStock {
  id: number;
  shares: number;
  /** 已激活块数（被动股恒 1） */
  increment: number;
  /** 本轮已过天数 0..frequency（主动）/ 已激活 = frequency（被动） */
  progress: number;
  frequency: number;
  /** 主动：是否可领；被动：加成是否已激活 */
  available: boolean;
  transactions: UserTx[];
}

export interface BankRate {
  days: number;
  rate: number;
}

/** /v2/user/money 最小视图（钱包 + 定存；定存本金 = amount − profit，实测） */
export interface UserMoney {
  wallet: number;
  cityBank: { principal: number; profit: number; durationDays: number; aprPct: number } | null;
}

/** Tornsy 日线一根（interval=d1；total_shares 可缺） */
export interface DailyBar {
  t: number;
  o: number;
  h: number;
  l: number;
  c: number;
  shares?: number;
}

/** 估值参数（用户可改；默认值见 DEFAULT_VALUATION） */
export interface ValuationInputs {
  /** 100 能量值多少钱（MCS 用；0 = 不估值） */
  energyPer100: number;
  /** 50 神经值多少钱（CBD 用；0 = 不估值） */
  nervePer50: number;
  /** 1000 快乐值多少钱（EVL 用；0 = 不估值） */
  happyPer1000: number;
  /** 点数单价（null = 未取到）；PTS 用 */
  pointsUnit: number | null;
  /** 物品分红统一折价 %（0–100） */
  itemDiscountPct: number;
  /** 股票 id → 每期手填估值（HRG / BAG / TCC）；null / 缺省 = 未估值 */
  manualItemValue: Record<number, number | null>;
}

/** TCI 专项 · 存款基数档：满额 2B / Oil Rig 3B / 当前定存 / 手填（需求 §5.1） */
export type TciDepositMode = 'max' | 'oilRig' | 'actual' | 'manual';

/** TCI 专项配置（默认满额 $2B、90 天、加成 10%） */
export interface TciConfig {
  depositMode: TciDepositMode;
  /** depositMode='manual' 时的本金；null / 非法回落满额 */
  depositManual: number | null;
  /** 期限（天）；null = 自动选有效 APR 最高期限；默认 90 天 */
  termDays: number | null;
  /** TCI 银行利息加成 %（默认 10，社区口径；可手填覆盖） */
  bonusPct: number;
}

export const DEFAULT_TCI_CONFIG: TciConfig = {
  depositMode: 'max',
  depositManual: null,
  termDays: 90,
  bonusPct: 10,
};

/** settings['stocks.config'] 的持久化格式 */
export interface StocksConfig {
  /** 配置版本：v1（初版）→ v2（2026-12-28：门槛默认改为「银行实时 APR 优先」） */
  v: 1 | 2;
  thresholdMode: 'manual' | 'bank';
  manualThresholdPct: number;
  /** Bank Interest merit 等级（0–10；id=7） */
  bankMerits: number;
  /** 是否持有 TCI（+10%，Wiki 口径，可勾）；Limited key 加载持仓后由实际持仓自动识别优先 */
  hasTci: boolean;
  valuation: ValuationInputs;
  /** 预算（现金额；null = 不限） */
  budget: number | null;
  /** 研究页上次选中的股票 id */
  researchStockId: number;
  /** TCI 银行满额加成专项参数 */
  tci: TciConfig;
}

export const DEFAULT_VALUATION: ValuationInputs = {
  energyPer100: 0,
  nervePer50: 0,
  happyPer1000: 0,
  pointsUnit: null,
  itemDiscountPct: 0,
  manualItemValue: {},
};

export const DEFAULT_CONFIG: StocksConfig = {
  // v2（2026-12-28）：门槛默认「银行实时 APR 优先、手填兜底」（需求 D6 / §5.3）；
  //   研究页默认选股 TSB（id=1，需求 D10）——旧默认 29 是 MCS（需手填能量单价，首屏等于「需估值」）。
  v: 2,
  thresholdMode: 'bank',
  manualThresholdPct: 20,
  bankMerits: 0,
  hasTci: false,
  valuation: DEFAULT_VALUATION,
  budget: null,
  researchStockId: 1,
  tci: DEFAULT_TCI_CONFIG,
};

/** 收益档（只对主动可估值股；被动 / 未估值见 gradeOf 的返回联合） */
export type Grade = 'A' | 'B' | 'C' | 'D';

export type GradeOrNa = Grade | 'na' | 'unvalued';

/** 自身历史估值标签（五信号计分，docs/股票/需求文档.md §5.4） */
export type VerdictLabel = '低位' | '偏冷' | '中性' | '偏热' | '高位';
