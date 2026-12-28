// 物品价格池 · 模型与解析（纯函数，Node 可测；需求见 docs/物品价格/需求文档.md）
//
// 行情真相源：全量 /v2/torn/items（1 次请求 = 全站 ~1500 条）。本模块只做「官方响应 → 池子行」的
// 解析与派生，零 IO —— 取数与缓存在 pool.ts，名称兜底链也在那边（需要 catalog）。
//
// 回收价口径（2026-12-09 真 key 实测定稿，证据见需求文档 §2）：
//   1. Torn 本地分店最高回收价（shops[] 里 country==='Torn'）—— 主城就能卖；
//   2. 否则海外分店最高回收价（其余 country）—— 要飞去那个国家卖；
//   3. 否则官方 vendor（默认回收点）的扁平 sell_price —— 黑市类物品分店明细全是 null，
//      只有扁平字段有值（Xanax：4 家海外黑市 shops[].sell_price 全 null，vendor=UK Black Market，
//      value.sell_price=$825k）。现状 maxSell() 两级都落空导致这类物品回收价恒缺，本模块补上。
//   官方 vendor 本身就遵循「本地优先、否则海外」，与上述口径天然一致，vendor 只做第三级兜底与溯源。

/** 官方 vendor（默认回收点）：官方已经把「本地优先、否则海外」的判断做好了 */
export interface PoolVendor {
  country: string;
  name: string;
}

/** 分店回收条目（shops[] 里 sell_price > 0 的行；海外回收矩阵按它逐国展开） */
export interface PoolSellShop {
  country: string;
  shop: string;
  sell: number;
}

/** 池子结构版本：2 起保留分店回收明细 sellShops（旧缓存缺该字段 → 视为过期重拉一次） */
export const PRICE_POOL_SCHEMA = 2;

/** 池子行：只存会变的行情 + 新物品兜底所需的最小字段（目录类信息归 catalog，不进池子） */
export interface PricePoolRow {
  /** 官方响应里的名字（新物品在 catalog 重生成前的兜底；查询链：池子 name → catalog name → #id） */
  name: string;
  /** 官方类型（Drug / Weapon / …），筛选与展示用 */
  type: string;
  /** Torn 本地最高回收价；null = 主城没有店收购 */
  tornSell: number | null;
  /** tornSell 的出处店名（溯源） */
  tornShop: string | null;
  /** 海外最高回收价 */
  abroadSell: number | null;
  /** abroadSell 的出处 "国家 · 店名" */
  abroadWhere: string | null;
  /** 分店回收明细（含 Torn 本地；黑市类 shops[] 全 null → 空数组，回收价靠 vendor 兜底） */
  sellShops: PoolSellShop[];
  /** 官方默认回收点（原样保留，UI 溯源） */
  vendor: PoolVendor | null;
  /** 扁平 value.sell_price（vendor 店的价；黑市类唯一有值的字段） */
  vendorSell: number | null;
  /** 默认回收价 = tornSell ?? abroadSell ?? vendorSell（三级兜底） */
  recycle: number | null;
  /** recycle 的来源档位 */
  recycleScope: 'torn' | 'abroad' | 'none';
  /** 官方估值 Value（value.market_price；0 视为无估值 —— AK-47/白玫瑰实测为 0） */
  market: number | null;
  /** 可交易（官方响应原文；false 才为 false） */
  tradable: boolean;
  /** 整池拉取时刻（行级冗余，单行展示数据时点用） */
  asOf: number;
}

export interface PricePool {
  /** 结构版本（PRICE_POOL_SCHEMA）；旧缓存无此字段 → 不算当前格式 */
  schema: number;
  asOf: number;
  rows: Record<string, PricePoolRow>;
}

/** 缓存里的池子是否为当前结构（缺 schema / 旧版只有聚合价 → 需要重拉一次） */
export function isPoolCurrent(pool: PricePool | null | undefined): boolean {
  return !!pool && (pool as { schema?: unknown }).schema === PRICE_POOL_SCHEMA;
}

/** 全量 /v2/torn/items 响应条目（只声明本模块消费的字段；其余不认识也不需要） */
export interface RawItemEntry {
  id?: unknown;
  name?: unknown;
  type?: unknown;
  tradable?: unknown;
  value?: {
    vendor?: { country?: unknown; name?: unknown };
    sell_price?: unknown;
    market_price?: unknown;
    shops?: { country?: unknown; shop?: unknown; sell_price?: unknown }[];
  };
}

/** > 0 的有限数才当有效价（0 / null / 负数 / 非数字一律视为「没有」） */
const posNum = (v: unknown): number | null => {
  const n = Number(v);
  return Number.isFinite(n) && n > 0 ? n : null;
};

const vendorOf = (raw: unknown): PoolVendor | null => {
  if (!raw || typeof raw !== 'object') return null;
  const v = raw as { country?: unknown; name?: unknown };
  const country = typeof v.country === 'string' && v.country ? v.country : null;
  const name = typeof v.name === 'string' && v.name ? v.name : null;
  if (!country && !name) return null;
  return { country: country ?? '?', name: name ?? '?' };
};

/**
 * 全量响应 → 池子行表。
 * items 兼容数组与对象映射两种形态（v2 按批返回数组、历史快照是对象）。
 */
export function buildPoolRows(items: unknown, asOf: number): Record<string, PricePoolRow> {
  const list: unknown[] = Array.isArray(items)
    ? items
    : (items && typeof items === 'object' ? Object.values(items as Record<string, unknown>) : []);
  const rows: Record<string, PricePoolRow> = {};
  for (const raw of list) {
    if (!raw || typeof raw !== 'object') continue;
    const it = raw as RawItemEntry;
    const id = Number(it.id);
    if (!Number.isFinite(id) || id <= 0) continue;

    // ① 分店明细：Torn 本地最高 + 海外最高（黑市分店价官方给 null，天然被 posNum 滤掉）
    let tornSell: number | null = null;
    let tornShop: string | null = null;
    let abroadSell: number | null = null;
    let abroadWhere: string | null = null;
    const sellShops: PoolSellShop[] = [];
    const shops = Array.isArray(it.value?.shops) ? it.value.shops : [];
    for (const s of shops) {
      if (!s || typeof s !== 'object') continue;
      const sell = posNum(s.sell_price);
      if (sell == null) continue;
      const shop = typeof s.shop === 'string' && s.shop ? s.shop : '?';
      const country = typeof s.country === 'string' && s.country ? s.country : '?';
      sellShops.push({ country, shop, sell });
      if (country === 'Torn') {
        if (tornSell == null || sell > tornSell) { tornSell = sell; tornShop = shop; }
      } else {
        if (abroadSell == null || sell > abroadSell) { abroadSell = sell; abroadWhere = `${country} · ${shop}`; }
      }
    }

    // ② vendor 与扁平价（第三级兜底）
    const vendor = vendorOf(it.value?.vendor);
    const vendorSell = posNum(it.value?.sell_price);

    // ③ 三级兜底定回收价与档位
    let recycle: number | null = null;
    let recycleScope: PricePoolRow['recycleScope'] = 'none';
    if (tornSell != null) { recycle = tornSell; recycleScope = 'torn'; }
    else if (abroadSell != null) { recycle = abroadSell; recycleScope = 'abroad'; }
    else if (vendorSell != null && vendor) {
      recycle = vendorSell;
      recycleScope = vendor.country === 'Torn' ? 'torn' : 'abroad';
    }

    rows[String(id)] = {
      name: typeof it.name === 'string' && it.name ? it.name : `#${id}`,
      type: typeof it.type === 'string' ? it.type : '',
      tornSell, tornShop, abroadSell, abroadWhere, sellShops, vendor, vendorSell,
      recycle, recycleScope,
      market: posNum(it.value?.market_price),
      tradable: it.tradable !== false,
      asOf,
    };
  }
  return rows;
}

/** 回收÷市场比：两价都有才有意义（比值高 = 回收兜底好，卖玩家折价也不吃亏） */
export function recycleRatio(row: PricePoolRow): number | null {
  if (row.recycle == null || row.market == null) return null;
  return row.recycle / row.market;
}

// ── 展示口径：全部回收地点（2026-12-28，物品价格页多地点展示）──
//
// 与 `recycle` 解耦：`recycle` 是「Torn 本地优先」的估值口径（经济收益页在用，语义不动）；
// 物品价格页关心「最高能卖多少」，所以按全地点取 max。海外价严格高于本地时（快照里 69 件），
// 旧展示只给本地价 + Torn 徽标会把更高价藏掉。

/** 单个可回收地点（同国多店只留最高价那家） */
export interface PoolSellOption {
  country: string;
  shop: string;
  sell: number;
  /** 是否 Torn 本地店（本地回收不用飞） */
  local: boolean;
  /** 是否来自 vendor 兜底（黑市类分店明细全 null，只有官方默认回收点的扁平价） */
  vendorFallback: boolean;
}

/**
 * 一个物品的全部可回收地点，按回收价降序（并列时本地优先）。
 * 来源：`sellShops` 按国家取最高店；`vendor + vendorSell` 兜底/补高（黑市类唯一有价的来源）。
 */
export function sellOptions(row: PricePoolRow): PoolSellOption[] {
  const byCountry = new Map<string, PoolSellOption>();
  for (const s of row.sellShops ?? []) {
    if (!s || !(s.sell > 0)) continue;
    const prev = byCountry.get(s.country);
    if (!prev || s.sell > prev.sell) {
      byCountry.set(s.country, {
        country: s.country,
        shop: s.shop,
        sell: s.sell,
        local: s.country === 'Torn',
        vendorFallback: false,
      });
    }
  }
  // vendor 兜底：黑市类 shops[] 全 null；有分店明细时仅当 vendor 价更高才覆盖同国条目
  const v = row.vendor;
  const vs = row.vendorSell;
  if (v && vs != null && vs > 0) {
    const prev = byCountry.get(v.country);
    if (!prev || vs > prev.sell) {
      byCountry.set(v.country, {
        country: v.country,
        shop: v.name,
        sell: vs,
        local: v.country === 'Torn',
        vendorFallback: !prev,
      });
    }
  }
  return [...byCountry.values()].sort((a, b) => {
    if (b.sell !== a.sell) return b.sell - a.sell;
    if (a.local !== b.local) return a.local ? -1 : 1;
    return a.country.localeCompare(b.country);
  });
}

/** 最高回收价（全地点 max）；无任何回收点 → null */
export function bestSell(row: PricePoolRow): number | null {
  return sellOptions(row)[0]?.sell ?? null;
}

/** 海外最高价是否严格高于 Torn 本地价（筛「值得飞」的候选；任一侧缺失 → false） */
export function isAbroadBetter(options: readonly PoolSellOption[]): boolean {
  const local = options.find((o) => o.local);
  const abroad = options.find((o) => !o.local);
  return !!local && !!abroad && abroad.sell > local.sell;
}
