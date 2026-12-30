// 扫货域 · bazaar 侧栏判定（纯函数，Node 可测）
// 数据来源：Torn bazaar 页自身 dispatch 的 window 'tt-fetch' CustomEvent——被动只读监听，
//   零请求、零注入、不模拟操作（红线评估见 docs/weav3r/需求文档-bazaar侧栏.md）。
// 事件 detail 实测形态（2026-12-08 探针，预设 torn）：
//   { page:'bazaar', json:{ totalQuantity, name, owner:{userId,playername}, infobox, state } }  // getBazaarContent
//   { page:'bazaar', json:{ start:0, ID, list:[{ bazaarID, itemID, name, price, amount, sell, cost, timestamp }] } } // getBazaarItems
// 注意：sell 是页面给出的官方 NPC 回收价（单件），比 catalog 快照新鲜；0 / 缺失一律归一化成 null（游戏内 Sell: N/A）。
import { legacyBaseToBook, recycleQuote, type PriceBook } from './prices';
import { aggregateRows, effectiveThresholds, evaluateGroup, pickBase, type GroupMetrics, type ResolvedThresholds } from './threshold';
import type { DealsItem, DealsSettings, SubBase } from './types';

/** 一条 bazaar 挂单（从 tt-fetch JSON 归一化） */
export interface BazaarRow {
  /** 挂单 ID：跨分页去重用 */
  bazaarId: number;
  itemId: number;
  name: string;
  /** 单件挂单价 */
  price: number;
  /** 该挂单数量 */
  qty: number;
  /** 挂单行自带的 sell 字段——⚠️ 不是 NPC 回收价（如 Box of Medical Supplies 给 300000 但详情 Sell:N/A）。仅诊断导出用，禁止参与判定 */
  sell: number | null;
  /** 官方 NPC 回收价权威值：后台从 catalog（官方 shops 派生）注入；null = 不可回收，不产机会 */
  catalogSell: number | null;
  /**
   * 官方回收价最优卖点（后台按回收国家白名单注入，与扫货配置 A 同口径）：
   * value = 白名单内最高回收价，country / shop = 胜出国家与给最高价的店。
   * null / 缺省 = 无数据（回落到 catalogSell，地点显示 Torn 且无店名）。
   */
  bestRecycle?: { value: number; country: string; shop: string | null } | null;
  /** 特殊折价（discountVsBase）专用基准 = 全地点最高回收价（含 vendor），后台注入；其余 null */
  specialBase?: number | null;
  /** 上架 Unix 秒 */
  timestamp: number;
  /** Torn 字段 isBlockedForBuying：true = 带锁的 $1 抽奖商品，当前无法直接购买，不算机会 */
  blocked: boolean;
}

export interface BazaarInfo {
  ownerId: number | null;
  ownerName: string;
  totalQuantity: number;
}

/** 一次 tt-fetch 事件的解析结果 */
export interface BazaarFeed {
  info?: BazaarInfo;
  rows: BazaarRow[];
  /** 该批 start（诊断用；null = getBazaarContent 而非分页列表）。start=0 只是「一次新查询批次」
   *  （进店/翻页/搜索都可能触发），不区分场景，也不据此清空累积——换店清空由 ownerId 判定 */
  start: number | null;
  /** 原始挂单 JSON（诊断导出用；业务判定不读它） */
  rawRows?: unknown[];
}

/** 内容脚本 → SW 的评定消息类型（内容脚本与后台共用，避免各写一份字符串） */
export const MSG_BAZAAR_EVAL = 'deals:bazaar-eval';

const num = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) ? v : null);

/** 从 tt-fetch 的 detail 解析 bazaar 数据；非 bazaar 页 / 畸形事件返回 null */
export function parseBazaarDetail(detail: unknown): BazaarFeed | null {
  let d: unknown = detail;
  // 探针里 detail 会被 safe() 序列化成字符串；生产事件通常是对象，两种都认。
  if (typeof d === 'string') {
    try { d = JSON.parse(d); } catch { return null; }
  }
  if (!d || typeof d !== 'object') return null;
  const outer = d as Record<string, unknown>;
  if (outer.page !== 'bazaar') return null;
  const json = outer.json;
  if (!json || typeof json !== 'object') return null;
  const j = json as Record<string, unknown>;

  const feed: BazaarFeed = { rows: [], start: null };

  // getBazaarContent：bazaar 元信息（主人 / 总件数）
  const owner = j.owner && typeof j.owner === 'object' ? (j.owner as Record<string, unknown>) : null;
  if (owner || num(j.totalQuantity) != null) {
    feed.info = {
      ownerId: num(owner?.userId),
      ownerName: typeof owner?.playername === 'string' ? owner.playername : '',
      totalQuantity: num(j.totalQuantity) ?? 0,
    };
  }

  // getBazaarItems：分页列表
  const rawList = Array.isArray(j.list) ? j.list : [];
  const start = num(j.start);
  if (rawList.length > 0 || start != null) {
    feed.rawRows = rawList;
    feed.start = start;
    feed.rows = rawList.map((raw) => {
      const r = (raw ?? {}) as Record<string, unknown>;
      const sell = num(r.sell);
      return {
        bazaarId: num(r.bazaarID) ?? 0,
        itemId: num(r.itemID) ?? num(r.ID) ?? 0,
        name: typeof r.name === 'string' ? r.name : '',
        price: num(r.price) ?? 0,
        qty: num(r.amount) ?? 0,
        sell: sell != null && sell > 0 ? sell : null,
        catalogSell: null,   // 由后台从 catalog 注入；内容脚本只读页面数据，不猜回收价
        timestamp: num(r.timestamp) ?? 0,
        blocked: r.isBlockedForBuying === true,
      };
    }).filter((r) => r.itemId > 0 && r.price > 0 && r.qty > 0);
  }
  return feed.info || feed.rows.length || feed.start != null ? feed : null;
}

/**
 * 合并累积：把新批次并进已知挂单全集——同 bazaarID 以**新数据覆盖旧数据**（后者优先），
 * 其余旧行原样保留。搜索 / 翻页 / 进店首屏都只是全集的子集视图，start=0 不清空旧累积
 * （2026-12-09 用户实机反馈：搜完买完一个便宜货后，其他便宜货不能从列表里消失）。
 * 换店清空由内容脚本按 `storeSwitched`（ownerId 变化）判定，本函数只管合并。
 */
export function accumulateRows(prev: readonly BazaarRow[], feed: BazaarFeed): BazaarRow[] {
  return dedupe([...prev, ...feed.rows]);
}

function dedupe(rows: readonly BazaarRow[]): BazaarRow[] {
  const map = new Map<number, BazaarRow>();
  const anon: BazaarRow[] = [];
  for (const r of rows) {
    if (!r.bazaarId) { anon.push(r); continue; } // 无 bazaarID 的畸形行不参与去重、各自保留
    map.set(r.bazaarId, r); // 后到覆盖：同挂单以最新返回的状态为准（卖家改价 / 重上）
  }
  return [...map.values(), ...anon];
}

/** 换店判定：ownerId 从一个已知值变成另一个不同的非空值 → 需清空旧店累积。ownerId 未知
 *  （getBazaarContent 缺 owner / 还没收到元信息）时不动，避免误清全店数据 */
export function storeSwitched(prevOwnerId: number | null, ownerId: number | null): boolean {
  return prevOwnerId !== null && ownerId !== null && prevOwnerId !== ownerId;
}

export type BazaarReason =
  /** 命中物品池配置（全买总利润过展示门槛） */
  | 'pool'
  /** 池外但挂单价低于页面给出的 NPC 回收价 */
  | 'npc';

/** 同一物品的全部挂单合成一个判定单元（不可堆叠物品一件一条，逐条判定会漏掉合计机会） */
export interface BazaarGroup {
  itemId: number;
  name: string;
  /** 组内全部挂单（明细 / 最低单价溯源） */
  rows: BazaarRow[];
  metrics: GroupMetrics;
  /** 官方回收价权威值（后台从 catalog 注入；不是挂单行的 sell 字段） */
  catalogSell: number | null;
  /** 组内首个非空的官方回收最优卖点（后台注入；null = 无） */
  bestRecycle: { value: number; country: string; shop: string | null } | null;
  /** 组内首个非空的特殊折价基准（后台注入；null = 无） */
  specialBase: number | null;
  /** 组内最新上架时刻 */
  timestamp: number;
}

/** 按 itemId 分组（bazaar 页只有一个卖家，等于扫货主模块的「物品 × 卖家」判定单位） */
export function groupBazaarRows(rows: readonly BazaarRow[]): BazaarGroup[] {
  const byItem = new Map<number, BazaarRow[]>();
  for (const r of rows) {
    const list = byItem.get(r.itemId);
    if (list) list.push(r);
    else byItem.set(r.itemId, [r]);
  }
  const out: BazaarGroup[] = [];
  for (const [itemId, list] of byItem) {
    let catalogSell: number | null = null;
    let bestRecycle: BazaarGroup['bestRecycle'] = null;
    let specialBase: number | null = null;
    let timestamp = 0;
    for (const r of list) {
      if (catalogSell == null && r.catalogSell != null) catalogSell = r.catalogSell;
      if (bestRecycle == null && r.bestRecycle != null) bestRecycle = r.bestRecycle;
      if (specialBase == null && r.specialBase != null) specialBase = r.specialBase;
      if (r.timestamp > timestamp) timestamp = r.timestamp;
    }
    out.push({
      itemId, name: list[0].name, rows: list,
      metrics: aggregateRows(list), catalogSell, bestRecycle, specialBase, timestamp,
    });
  }
  return out;
}

export interface BazaarDeal {
  itemId: number;
  name: string;
  /** 组内最低单价（组内可能有多个价格档） */
  price: number;
  /** 合计数量 */
  qty: number;
  /** 挂单条数（不可堆叠物品 = 件数） */
  rows: number;
  /** 卖出基准价；null = 基准待补（特殊命中但配置基准缺失，不拿 0 冒充价格） */
  base: number | null;
  /** 基准来源；base 为 null 时为 null（UI 显示「基准待补」） */
  baseSource: SubBase | null;
  /** 官方回收口径的卖点：胜出国家与店名（配置 B 市场价 / 未知 → null） */
  baseCountry: string | null;
  baseShop: string | null;
  /** 全买总利润 = base × 合计数量 − Σ(挂单价 × 数量) */
  profit: number;
  pct: number;
  reason: BazaarReason;
  inPool: boolean;
  /** 归属配置（池外 NPC 判定固定 A） */
  profileId: 'A' | 'B';
  /** 特殊价值过滤命中（价格/折价，独立于利润门槛） */
  specialHit?: boolean;
  specialMode?: 'priceBelow' | 'discountVsBase';
  specialValue?: number;
}

/** 锁定（$1 抽奖）商品件数：侧栏提示「已跳过 N 件不可买」用 */
export function countBlocked(rows: readonly BazaarRow[]): number {
  return rows.reduce((n, r) => n + (r.blocked ? 1 : 0), 0);
}

/**
 * 池内物品的基准：把后台注入的 catalog 官方回收价与池内缓存的市场价**各自归位**成 PriceBook，
 * 再由业务层按配置显式选体系。两套互不填充——回收价 N/A 不会被市场价补。
 * ⚠️ 绝不能用挂单行的 sell 字段：它不是 NPC 回收价（Box of Medical Supplies 实测给 300000 但详情 Sell:N/A）。
 */
export function poolBase(
  recycleValue: number | null,
  t: ResolvedThresholds,
  item: DealsItem,
): { value: number; source: SubBase } | null {
  const cached = item.priceBook ?? legacyBaseToBook(item.lastKnownBase);
  const book: PriceBook = {
    recycle: recycleQuote(recycleValue, 'catalog', 0),
    market: cached.market,
  };
  return pickBase(t.subBase, book);
}

/** 池外 NPC 比价专用：只认 catalog 官方回收价，不接触市场价体系、不认挂单行 sell */
export function officialRecycleValue(catalogSell: number | null): number | null {
  return recycleQuote(catalogSell, 'catalog', 0)?.value ?? null;
}

/**
 * 判定侧栏条目：先按物品合计全部挂单，池内走配置展示门槛（与扫货页 D21 同口径），
 * 池外走「合计利润低于 NPC 回收价的差额」。不可堆叠物品一件一条时，合计才反映真实收益。
 * @param minNpcProfit 池外判定的绝对利润下限（后台传配置 A 的 minProfit）
 */
export function evaluateBazaarRows(
  rows: readonly BazaarRow[],
  pool: ReadonlyMap<number, DealsItem>,
  settings: DealsSettings,
  minNpcProfit = 1_000,
): BazaarDeal[] {
  const out: BazaarDeal[] = [];
  // 锁定商品（isBlockedForBuying）花 $1 买的是抽奖资格而非实货，利润虚高——先剔除再合计
  for (const g of groupBazaarRows(rows.filter((r) => !r.blocked))) {
    const m = g.metrics;
    // 官方回收口径的基准与卖点：优先用后台注入的白名单最高价（含国家/店名）；
    // 没注入时退回 catalogSell（Torn 主城价，地点只能标 Torn 无店名）。
    const recycleVal = g.bestRecycle?.value ?? g.catalogSell;
    const place: { country: string; shop: string | null } | null = g.bestRecycle
      ? { country: g.bestRecycle.country, shop: g.bestRecycle.shop }
      : (g.catalogSell != null ? { country: 'Torn', shop: null } : null);
    const item = pool.get(g.itemId);
    if (item && !item.invalid) {
      const t = effectiveThresholds(item, settings);
      const base = poolBase(recycleVal, t, item);
      const special = t.special ?? null;
      const specialBase = special?.mode === 'discountVsBase' ? (g.specialBase ?? null) : null;
      const canSpecial = !!special && (special.mode === 'priceBelow' || specialBase != null);
      const baseVal = base?.value ?? null;
      if (base || canSpecial) {
        const r = evaluateGroup(m, baseVal, t, specialBase);
        if (r.shown) {
          const official = base?.source === 'sellPrice' && place;
          out.push({
            itemId: g.itemId, name: g.name,
            price: m.minPrice, qty: m.qty, rows: m.rows,
            base: baseVal ?? specialBase ?? null,
            baseSource: base?.source ?? null,
            baseCountry: official ? place.country : null,
            baseShop: official ? place.shop : null,
            profit: r.profit, pct: r.pct, reason: 'pool', inPool: true, profileId: t.profileId,
            specialHit: r.specialHit, specialMode: special?.mode, specialValue: special?.value,
          });
        }
      }
      continue; // 池内物品只走配置口径，不再叠加 NPC 判定（避免同一物品出现两次）
    }
    // 池外：只走官方回收价体系（不碰市场价、不认挂单行 sell）。
    // 合计利润 = 官方回收价（白名单最高价） × 合计数量 − Σ(挂单价 × 数量)
    const recycle = g.bestRecycle?.value ?? officialRecycleValue(g.catalogSell);
    if (recycle == null) continue;
    const profit = recycle * m.qty - m.cost;
    if (profit < minNpcProfit) continue;
    const revenue = recycle * m.qty;
    out.push({
      itemId: g.itemId, name: g.name,
      price: m.minPrice, qty: m.qty, rows: m.rows,
      base: recycle, baseSource: 'sellPrice',
      baseCountry: place?.country ?? null,
      baseShop: place?.shop ?? null,
      profit, pct: (profit / revenue) * 100,
      reason: 'npc', inPool: false, profileId: 'A',
    });
  }
  return out.sort((a, b) => b.profit - a.profit);
}
