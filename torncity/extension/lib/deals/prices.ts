// 价格体系底层内核 —— 纯函数，零 IO。
//
// 铁律（架构级，改这里前先读 docs/weav3r/价格体系-分层规范.md）：
//   1. 官方回收价（recycle）与市场价（market）是两套**独立体系**，底层并列存放、互不取值。
//   2. value 为 null 是**权威信号**（游戏内 Sell:N/A / 上游无市场数据），不得用另一体系补。
//   3. 只有业务层（threshold.selectBase / bazaarAssist）按配置显式选体系；本层不提供跨体系选择。
//   4. 两个数值用品牌类型区分：把市场价赋给回收价字段是**编译错误**，从类型上杜绝混用。
//
// 这四条是对 2026-12-08 连续三个 bug 的根本修复：兜底链「页面 sell=0 → catalog 回收价」
// 「A 配置缺基准 → B 市场价」「池外比价拿缓存基准」都是跨体系取值，本层使其不可能发生。

/** 回收价品牌：只能由 recycleQuote / asRecycleValue 制造 */
export type RecycleValue = number & { readonly __priceSystem: 'recycle' };
/** 市场价品牌：只能由 marketQuote / asMarketValue 制造 */
export type MarketValue = number & { readonly __priceSystem: 'market' };

/**
 * 回收价来源：只有 catalog（内置物品表官方 shops 派生）。
 * ⚠️ bazaar 挂单行的 sell 字段不是 NPC 回收价，已被排除出体系（Box of Medical Supplies 教训）。
 */
export type RecycleSource = 'catalog';
/** 市场价来源：weav3r 的两个口径，各自独立 */
export type MarketSource = 'market_price' | 'bazaar_average';

/** 体系一 · 官方回收价（玩家卖给 NPC 的价格） */
export interface RecycleQuote {
  /** null = 游戏内 Sell: N/A，权威「不可回收」；绝不用市场价补 */
  value: RecycleValue | null;
  source: RecycleSource;
  /** 时点（ms） */
  at: number;
}

/** 体系二 · 市场价（玩家间成交参考价） */
export interface MarketQuote {
  /** null = 上游无市场数据，权威「无价」；绝不用回收价补 */
  value: MarketValue | null;
  source: MarketSource;
  at: number;
}

/** 一件物品的两套价格，并列存放；两套互不填充、互不 fallback */
export interface PriceBook {
  /** null = 本体系尚未采集（与 value:null「采集到但不可回收」语义不同） */
  recycle: RecycleQuote | null;
  market: MarketQuote | null;
}

export const EMPTY_PRICE_BOOK: PriceBook = { recycle: null, market: null };

/** 品牌构造（仅供本层构造器与迁移适配使用，业务层不要直接调） */
export const asRecycleValue = (n: number): RecycleValue => n as RecycleValue;
export const asMarketValue = (n: number): MarketValue => n as MarketValue;

/** 构造回收价报价：只接受回收价数值。undefined = 未采集 → null；0/负数/非数 = N/A → value:null */
export function recycleQuote(value: number | null | undefined, source: RecycleSource, at: number): RecycleQuote | null {
  if (value === undefined) return null;
  return {
    value: typeof value === 'number' && Number.isFinite(value) && value > 0 ? asRecycleValue(value) : null,
    source, at,
  };
}

/** 构造市场价报价：只接受市场价数值。undefined = 未采集 → null；0/负数/非数 = 无价 → value:null */
export function marketQuote(value: number | null | undefined, source: MarketSource, at: number): MarketQuote | null {
  if (value === undefined) return null;
  return {
    value: typeof value === 'number' && Number.isFinite(value) && value > 0 ? asMarketValue(value) : null,
    source, at,
  };
}

/** 只取回收价：不看 market 字段 */
export function recycleValue(book: PriceBook): number | null {
  return book.recycle?.value ?? null;
}

/** 只取市场价：不看 recycle 字段；source 不匹配返回 null（不换用另一口径） */
export function marketValue(book: PriceBook, source?: MarketSource): number | null {
  const q = book.market;
  if (!q || (source != null && q.source !== source)) return null;
  return q.value ?? null;
}

/** 兼容迁移：旧版单基准缓存按 source 归位到对应体系（不是跨体系兜底，是格式迁移） */
export function legacyBaseToBook(legacy: { value: number; source: string; at: number } | undefined): PriceBook {
  if (!legacy) return EMPTY_PRICE_BOOK;
  if (legacy.source === 'sellPrice') {
    return { recycle: recycleQuote(legacy.value, 'catalog', legacy.at), market: null };
  }
  const source: MarketSource = legacy.source === 'bazaar_average' ? 'bazaar_average' : 'market_price';
  return { recycle: null, market: marketQuote(legacy.value, source, legacy.at) };
}
