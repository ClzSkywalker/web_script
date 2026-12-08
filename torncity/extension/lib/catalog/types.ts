// 固定信息查询模块 · 类型定义
// 数据源：public/data/catalog/*.json（scripts/gen-catalog.mjs 生成的官方只读快照）
// 只放"基本不变"的字段；会变的（市场价、流通量、股价市值、门店当前库存）一律不进来，运行时走缓存层。

/** 物品在某家店的挂靠条目（官方 /v2/torn/items value.shops[]，含主城 Torn） */
export interface RawItemShop {
  /** 国家/地区，如 Japan、Canada、Torn（主城） */
  country: string | null;
  /** 店名，如 Pharmacy */
  shop: string | null;
  /** 该店售价（玩家从这里买的价），不出售为 null */
  buy: number | null;
  /** 该店收购价（卖给该店得到的钱），不收购为 null */
  sell: number | null;
}

/** 物品固定信息（1509 种） */
export interface ItemInfo {
  id: number;
  name: string;
  /** Weapon / Drug / Armor …（官方 type） */
  type: string | null;
  /** Clubbing / Handgun …（官方 sub_type） */
  subType: string | null;
  /** Melee / Handgun …（官方 details.category，武器类才有） */
  category: string | null;
  /** 使用效果一句话（药品/食品/工具箱才有） */
  effect: string | null;
  /** 使用门槛（如所需物品等级），多数为 null */
  requirement: number | null;
  /** 能否交易 */
  tradable: boolean;
  /** 官方买入价 = 各店售价最低者（官方 shops 派生），无店出售为 null */
  buyPrice: number | null;
  /** 官方回收价 = 主城 Torn 各店收购价最高者（官方 shops 派生）；主城无店收购 = null（游戏内 Sell: N/A，如 Bottle of Moonshine） */
  sellPrice: number | null;
  /** 主城回收价最高的一家店（sellPrice 的出处，UI 溯源用）；主城无店收购为 null */
  shopSell: { price: number; country: string; shop: string } | null;
  /** 图片地址（按 id 规则推导，生成时校验过；少数例外记录在 meta.imageOverrides） */
  image: string;
}

/** 股票分红（官方 bonus） */
export interface StockBonus {
  passive: boolean;
  /** 分红周期（天） */
  frequency: number | null;
  /** 需要持有的股数 */
  requirement: number | null;
  /** 分红内容描述，如 `$50,000,000` */
  description: string | null;
}

/** 股票固定信息（35 支） */
export interface StockInfo {
  id: number;
  name: string;
  /** 交易缩写，如 TSB */
  acronym: string | null;
  /** 方形 logo（SVG） */
  logo: string | null;
  /** 持股页大图（SVG） */
  image: string | null;
  bonus: StockBonus | null;
}

/** 城市商店固定信息（14 家） */
export interface ShopInfo {
  id: number;
  name: string;
  /** 商品 id → 售价（官方价，库存不在这里） */
  items: Record<number, number>;
}

export interface CatalogCounts {
  items: number;
  stocks: number;
  shops: number;
}

export interface CatalogMeta {
  /** 生成时间（ISO） */
  generatedAt: string;
  counts: CatalogCounts;
  /** 物品图片规则，如 https://www.torn.com/images/items/{id}/large.png */
  itemImageRule: string;
}

/** 加载完成的查询句柄：所有方法同步返回，内部是 Map 索引 */
export interface Catalog {
  meta: CatalogMeta;
  item(id: unknown): ItemInfo | null;
  stock(id: unknown): StockInfo | null;
  shop(id: unknown): ShopInfo | null;
  itemName(id: unknown): string | null;
  stockName(id: unknown): string | null;
  shopName(id: unknown): string | null;
  itemImage(id: unknown): string | null;
  /** 某商店里某物品的官方售价 */
  shopPrice(shopId: unknown, itemId: unknown): number | null;
  allItems(): ItemInfo[];
  allStocks(): StockInfo[];
  allShops(): ShopInfo[];
}

// ---- JSON 文件的原始形态（生成器写出的形状）--------------------------------

export interface RawItem {
  name: string;
  type: string | null;
  subType: string | null;
  category: string | null;
  effect: string | null;
  requirement: number | null;
  tradable: boolean;
  /** 官方 shops 数组快照（buyPrice/sellPrice 由此派生；官方扁平字段已废弃且对无店物品带幽灵价） */
  shops: RawItemShop[];
}

export interface RawStock {
  name: string;
  acronym: string | null;
  logo: string | null;
  image: string | null;
  bonus: StockBonus | null;
}

export interface RawShop {
  name: string;
  items: Record<string, number>;
}

export interface ItemsFile {
  schema: number;
  generatedAt: string;
  count: number;
  items: Record<string, RawItem>;
}

export interface StocksFile {
  schema: number;
  generatedAt: string;
  count: number;
  stocks: Record<string, RawStock>;
}

export interface CityshopsFile {
  schema: number;
  generatedAt: string;
  count: number;
  shops: Record<string, RawShop>;
}

export interface MetaFile {
  schema: number;
  generatedAt: string;
  sources: Array<{ file: string; api: string; count: number }>;
  itemImageRule: string;
  /** 少数不遵循 id 规则的物品图片：物品 id → 图片地址 */
  imageOverrides?: Record<string, string>;
}
