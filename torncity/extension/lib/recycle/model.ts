// 海外回收域 · 纯函数层（Node 可测；禁 DOM / 存储 / 网络，见 eslint PURE_LAYER_FILES）
//
// 口径（docs/海外回收/需求文档.md §3）：
//   · 一行 =（国家 × 物品），回收价 = 该国分店收购价（官方 /v2/torn/items value.shops[].sell_price）
//     或黑市类 vendor 兜底（shops[] 全 null，只有扁平 sell_price + vendor.country）；
//   · 利润 = 回收价 − 官方市场估值（value.market_price，0 视为无估值 → 利润 null 显示「—」，不猜）；
//   · 并列参考：较 Torn 本地回收差价 = 回收价 − Torn 本地最高回收价（本地不收则 null）；
//   · 排序：单件利润 / 满箱利润（× 28 件标准箱）/ 每分钟（满箱 ÷ 标准航班往返分钟）。

import { PRICE_POOL_SCHEMA, type PricePool, type PricePoolRow } from '../itemprices/model';

/** 标准行李箱格数（飞花默认 capacity = 28；只用于排序折算，不代表玩家实际公司额外格） */
export const RECYCLE_CAPACITY = 28;

export interface RecycleCountry {
  code: string;
  /** 官方 shops[].country 名 */
  name: string;
  zh: string;
  flag: string;
  /** 标准航班单程分钟（docs/飞花/需求文档.md §3.3 静态表） */
  flightMinutes: number;
}

/** Torn 11 个海外目的地（顺序按标准单程分钟升序；与飞花静态航程表一致） */
export const RECYCLE_COUNTRIES: readonly RecycleCountry[] = [
  { code: 'mex', name: 'Mexico', zh: '墨西哥', flag: '🇲🇽', flightMinutes: 24 },
  { code: 'cay', name: 'Cayman Islands', zh: '开曼群岛', flag: '🇰🇾', flightMinutes: 33 },
  { code: 'can', name: 'Canada', zh: '加拿大', flag: '🇨🇦', flightMinutes: 39 },
  { code: 'haw', name: 'Hawaii', zh: '夏威夷', flag: '🌺', flightMinutes: 127 },
  { code: 'uni', name: 'United Kingdom', zh: '英国', flag: '🇬🇧', flightMinutes: 151 },
  { code: 'arg', name: 'Argentina', zh: '阿根廷', flag: '🇦🇷', flightMinutes: 158 },
  { code: 'swi', name: 'Switzerland', zh: '瑞士', flag: '🇨🇭', flightMinutes: 166 },
  { code: 'jap', name: 'Japan', zh: '日本', flag: '🇯🇵', flightMinutes: 213 },
  { code: 'chi', name: 'China', zh: '中国', flag: '🇨🇳', flightMinutes: 229 },
  { code: 'uae', name: 'UAE', zh: '阿联酋', flag: '🇦🇪', flightMinutes: 257 },
  { code: 'sou', name: 'South Africa', zh: '南非', flag: '🇿🇦', flightMinutes: 282 },
];

const COUNTRY_BY_NAME = new Map<string, RecycleCountry>(
  RECYCLE_COUNTRIES.flatMap((c) => {
    const aliases = c.name === 'UAE' ? [c.name, 'United Arab Emirates'] : [c.name];
    return aliases.map((n) => [n, c] as const);
  }),
);

const COUNTRY_BY_CODE = new Map<string, RecycleCountry>(RECYCLE_COUNTRIES.map((c) => [c.code, c]));

/** 国家 code（mex / haw …）→ 11 国表条目；不认识的 code 返回 null */
export function countryByCode(code: string): RecycleCountry | null {
  return COUNTRY_BY_CODE.get(code) ?? null;
}

export interface CountryMeta {
  countryCode: string;
  countryZh: string;
  flag: string;
  flightMinutes: number | null;
}

/** 官方国名 → 展示元数据；不在 11 国表内时保留原名、无航程（不丢弃，避免上游新增国家静默消失） */
export function countryMeta(name: string): CountryMeta {
  const hit = COUNTRY_BY_NAME.get(name);
  if (!hit) return { countryCode: '', countryZh: name, flag: '🏳️', flightMinutes: null };
  return { countryCode: hit.code, countryZh: hit.zh, flag: hit.flag, flightMinutes: hit.flightMinutes };
}

export interface RecycleRow {
  itemId: number;
  name: string;
  type: string;
  /** 官方国名（shops[].country / vendor.country） */
  country: string;
  countryCode: string;
  countryZh: string;
  flag: string;
  /** 回收店名 */
  shop: string;
  /** 该国回收价（该店收购价） */
  sell: number;
  /** Torn 本地最高回收价（主城不收 → null） */
  tornSell: number | null;
  /** 官方市场估值（market_price；0 / 缺失 → null） */
  market: number | null;
  /** 单件利润 = sell − market（market 缺失 → null，不猜） */
  profit: number | null;
  /** 利润率 = profit ÷ market（market 缺失 → null） */
  profitPct: number | null;
  /** 较 Torn 本地回收差价 = sell − tornSell（本地不收 → null） */
  deltaTorn: number | null;
  /** 标准航班单程分钟（未知国家 → null） */
  flightMinutes: number | null;
}

/**
 * 排序口径：只有「单件利润」一档。
 *
 * 原先还有「满箱」（单件利润 × 28）与「每分钟」（满箱 ÷ 往返分钟）两档，2026-12-19 用户指出
 * 「每分钟的利润不需要，单件利润与满箱切换没区别」——确实没区别：满箱只是把同一列乘以同一个
 * 常数 28，降序排名完全不变，是个空转的开关。每分钟那档还依赖标准航班静态航程，与实际飞行方式
 * 无关，容易被误读成「这趟能赚多少」。两档一并删除。
 */
export type RecycleSort = 'profit';

export interface RecycleSortOption {
  key: RecycleSort;
  label: string;
  title: string;
}

export const RECYCLE_SORTS: readonly RecycleSortOption[] = [
  { key: 'profit', label: '单件利润', title: '单件利润 = 该国回收价 − 官方市场估值（降序）' },
];

export interface CountryEntry { country: string; shop: string; sell: number }

/** 从一个物品行取出「海外各店回收价」：按国家取最高（同国多店只留最高那家） */
export function overseasEntries(row: PricePoolRow): CountryEntry[] {
  const byCountry = new Map<string, CountryEntry>();
  for (const s of row.sellShops ?? []) {
    if (!s || s.country === 'Torn' || !(s.sell > 0)) continue;
    const prev = byCountry.get(s.country);
    if (!prev || s.sell > prev.sell) byCountry.set(s.country, { country: s.country, shop: s.shop, sell: s.sell });
  }
  if (byCountry.size === 0) {
    // 黑市类兜底：shops[] 全 null，官方只给 vendor（默认回收点）+ 扁平 sell_price
    const v = row.vendor;
    if (v && v.country && v.country !== 'Torn' && row.vendorSell != null && row.vendorSell > 0) {
      byCountry.set(v.country, { country: v.country, shop: v.name, sell: row.vendorSell });
    }
  }
  return [...byCountry.values()];
}

/**
 * 价格池 → 海外回收矩阵（国家 × 物品，按国家去重取最高回收价）。
 * 只保留海外国家；Torn 本地店不在此列（本地价作为 deltaTorn 参考列展示）。
 */
export function buildRecycleRows(pool: PricePool): RecycleRow[] {
  const out: RecycleRow[] = [];
  const rows = pool?.rows ?? {};
  for (const [idKey, row] of Object.entries(rows)) {
    const itemId = Number(idKey);
    if (!Number.isFinite(itemId) || itemId <= 0 || !row) continue;
    const entries = overseasEntries(row);
    if (!entries.length) continue;
    const market = row.market != null && row.market > 0 ? row.market : null;
    for (const e of entries) {
      const meta = countryMeta(e.country);
      const profit = market != null ? e.sell - market : null;
      out.push({
        itemId,
        name: row.name,
        type: row.type,
        country: e.country,
        countryCode: meta.countryCode,
        countryZh: meta.countryZh,
        flag: meta.flag,
        shop: e.shop,
        sell: e.sell,
        tornSell: row.tornSell,
        market,
        profit,
        profitPct: profit != null && market != null && market > 0 ? profit / market : null,
        deltaTorn: row.tornSell != null ? e.sell - row.tornSell : null,
        flightMinutes: meta.flightMinutes,
      });
    }
  }
  return out;
}

export interface CatalogRawItem {
  name?: unknown;
  type?: unknown;
  tradable?: unknown;
  shops?: { country?: unknown; shop?: unknown; sell?: unknown }[];
}

/**
 * 包内静态快照（items.json 原始形态）→ 价格池结构，供无 key / 价格池不可用时兜底。
 * 静态快照没有市场估值（market_price 会变，不落静态文件）→ market 恒 null，利润显示「—」，
 * 只能看回收价与较 Torn 本地差价；UI 必须标「静态快照（旧）」。
 */
export function poolFromCatalogItems(items: unknown, asOf: number): PricePool {
  // 静态快照是 { "<id>": RawItem } 对象映射（RawItem 自身无 id 字段）；数组形态兼容带 id 的历史数据
  const list: Array<{ key: string | null; raw: unknown }> = Array.isArray(items)
    ? items.map((raw) => ({ key: null, raw }))
    : (items && typeof items === 'object'
      ? Object.entries(items as Record<string, unknown>).map(([key, raw]) => ({ key, raw }))
      : []);
  const rows: Record<string, PricePoolRow> = {};
  for (const { key, raw } of list) {
    if (!raw || typeof raw !== 'object') continue;
    const it = raw as CatalogRawItem;
    const id = Number(key ?? (it as { id?: unknown }).id);
    if (!Number.isFinite(id) || id <= 0) continue;
    const sellShops: PricePoolRow['sellShops'] = [];
    let tornSell: number | null = null;
    let tornShop: string | null = null;
    let abroadSell: number | null = null;
    let abroadWhere: string | null = null;
    for (const s of Array.isArray(it.shops) ? it.shops : []) {
      if (!s || typeof s !== 'object') continue;
      const sell = Number(s.sell);
      if (!Number.isFinite(sell) || sell <= 0) continue;
      const shop = typeof s.shop === 'string' && s.shop ? s.shop : '?';
      const country = typeof s.country === 'string' && s.country ? s.country : '?';
      sellShops.push({ country, shop, sell });
      if (country === 'Torn') {
        if (tornSell == null || sell > tornSell) { tornSell = sell; tornShop = shop; }
      } else if (abroadSell == null || sell > abroadSell) {
        abroadSell = sell;
        abroadWhere = `${country} · ${shop}`;
      }
    }
    let recycle: number | null = null;
    let recycleScope: PricePoolRow['recycleScope'] = 'none';
    if (tornSell != null) { recycle = tornSell; recycleScope = 'torn'; }
    else if (abroadSell != null) { recycle = abroadSell; recycleScope = 'abroad'; }
    rows[String(id)] = {
      name: typeof it.name === 'string' && it.name ? it.name : `#${id}`,
      type: typeof it.type === 'string' ? it.type : '',
      tornSell, tornShop, abroadSell, abroadWhere, sellShops,
      vendor: null, vendorSell: null, recycle, recycleScope,
      market: null,
      tradable: it.tradable !== false,
      asOf,
    };
  }
  return { schema: PRICE_POOL_SCHEMA, asOf, rows };
}

export interface CountrySummary {
  country: string;
  countryCode: string;
  countryZh: string;
  flag: string;
  /** 该国可回收物品数（行数） */
  count: number;
  /** 该国最佳单件利润（全为 null → null） */
  bestProfit: number | null;
  /** 最佳单件利润对应物品名 */
  bestItem: string;
}

// ── 他区更高价提示（2026-12-24，用户「假如我选了 a 地区，但 a1 物品在 a 地区并不是回收的最高价，
//    你可以提示用户什么地方卖价格更高」）──
//
// 口径：比「回收价 sell」。同一物品的官方市场估值 market_price 全网一致，回收价更高 ⇔ 单件利润更高，
// 比回收价与比利润等价；sell 是始终可算的字段（静态快照兜底也有），不依赖市场估值。
// 索引必须用**全量矩阵行**构建（与国家筛选无关），否则筛掉的国家参与不了比较。

export interface BetterSellHint {
  country: string;
  countryZh: string;
  flag: string;
  shop: string;
  /** 那边的回收价（更高那档） */
  sell: number;
  /** 比当前行多赚 = 更高回收价 − 当前回收价 */
  gain: number;
}

/** itemId → 全球最高回收价所在行（矩阵行已按「同国多店取最高」去重，这里再跨国家取最高） */
export function bestSellIndex(rows: readonly RecycleRow[]): Map<number, RecycleRow> {
  const idx = new Map<number, RecycleRow>();
  for (const r of rows) {
    const prev = idx.get(r.itemId);
    if (!prev || r.sell > prev.sell) idx.set(r.itemId, r);
  }
  return idx;
}

/** 当前行的「他区更高价」提示：他国回收价**严格**更高才给（同国不算——同国已取最高店；并列不提示） */
export function betterSellHint(row: RecycleRow, idx: ReadonlyMap<number, RecycleRow>): BetterSellHint | null {
  const best = idx.get(row.itemId);
  if (!best || best.country === row.country || best.sell <= row.sell) return null;
  return {
    country: best.country,
    countryZh: best.countryZh,
    flag: best.flag,
    shop: best.shop,
    sell: best.sell,
    gain: best.sell - row.sell,
  };
}

/** 按国家汇总（国家筛选条）：按该国最佳利润降序，其次物品数降序、中文名 */
export function summarizeCountries(rows: readonly RecycleRow[]): CountrySummary[] {
  const map = new Map<string, CountrySummary>();
  for (const r of rows) {
    const key = r.country;
    let s = map.get(key);
    if (!s) {
      s = {
        country: r.country, countryCode: r.countryCode, countryZh: r.countryZh, flag: r.flag,
        count: 0, bestProfit: null, bestItem: '',
      };
      map.set(key, s);
    }
    s.count += 1;
    if (r.profit != null && (s.bestProfit == null || r.profit > s.bestProfit)) {
      s.bestProfit = r.profit;
      s.bestItem = r.name;
    }
  }
  const num = (v: number | null) => (v == null ? Number.NEGATIVE_INFINITY : v);
  return [...map.values()].sort((a, b) => {
    const d = num(b.bestProfit) - num(a.bestProfit);
    if (d !== 0) return d;
    if (b.count !== a.count) return b.count - a.count;
    return a.countryZh.localeCompare(b.countryZh);
  });
}

export interface RecycleFilter {
  /** '' = 全部国家；否则官方国名（Mexico / United Kingdom …） */
  country?: string;
  /** 只看正利润（profit > 0） */
  onlyProfit?: boolean;
}

export function filterRecycleRows(rows: readonly RecycleRow[], filter: RecycleFilter = {}): RecycleRow[] {
  const country = filter.country ?? '';
  return rows.filter((r) => {
    if (country && r.country !== country) return false;
    if (filter.onlyProfit === true && !(r.profit != null && r.profit > 0)) return false;
    return true;
  });
}

/** 排序度量：null（不可算）沉底 */
export function sortMetric(r: RecycleRow, sort: RecycleSort): number | null {
  if (r.profit == null) return null;
  void sort;                       // 目前只有一档，参数保留以免调用方全改
  return r.profit;
}

/** 排序：度量降序（null 沉底）→ 单件利润降序 → 物品名 → 中文国名（稳定可测） */
export function sortRecycleRows(rows: readonly RecycleRow[], sort: RecycleSort = 'profit'): RecycleRow[] {
  const metric = (r: RecycleRow): number => {
    const v = sortMetric(r, sort);
    return v == null ? Number.NEGATIVE_INFINITY : v;
  };
  const profit = (r: RecycleRow): number => (r.profit == null ? Number.NEGATIVE_INFINITY : r.profit);
  return [...rows].sort((a, b) => {
    const m = metric(b) - metric(a);
    if (m !== 0) return m;
    const p = profit(b) - profit(a);
    if (p !== 0) return p;
    const n = a.name.localeCompare(b.name);
    if (n !== 0) return n;
    return a.countryZh.localeCompare(b.countryZh);
  });
}
