// 飞花域 · 单趟推荐规划器（纯函数，Node 可单测）
//
// 口径来源：
//   · 候选池与单件利润 —— 参考脚本 Torn Oracle: Travel v2.6.17 的 prepare()
//     （候选 = 每国 /shop 在售物品；利润 = max(商店收价, 玩家价 × (1−haircut)) − 商店买价）
//   · 补货窗口与落地概率 —— 服务端 /forecasts 的 upcoming[].anchors（线性插值，不外推）
//   · 排序 —— 自己实现：每种口径都用「利润 → 把握」兜底（D28/D30）
// 需求见 docs/飞花/需求文档.md §5 B 档（B2.5 单趟推荐）。
//
// v0.20.0 起**只有单趟推荐**：全日行程 DP（planDay / cashFor / 候选对照）随「行程」模块一起删除，
// 本模块不再有「一天怎么飞」的概念，只回答「现在这一趟飞哪」。
import { marginPerItem, type ForecastBatch, type SellCfg, type Shop, type ShopItem } from './model';

/** 药品冷却超时容差默认值：回城晚于冷却结束 30 分钟内仍算赶上吃药 */
export const DEFAULT_DOSE_GRACE_MS = 30 * 60_000;
export const MIN_HIT = 0.05;
/** 「单趟推荐」列几条：不按国家收敛，够买不起时往下挑就行 */
export const MAX_TRIP_OPTIONS = 10;
/** 排序切换要真的换前十（不是把同一批 10 条换个顺序）：存一份更大的合格池，前端按当前排序再切 */
export const MAX_TRIP_POOL = 96;
/** 每个（物品, 窗口）最多保留几个落地点：早落地把握低、晚落地时间短，利润不是单调的 */
export const MAX_LANDINGS_PER_WINDOW = 5;
/** 一步里最多比多少条候选（按利润取前 N）：只防组合爆炸，不影响排序口径 */
const MAX_CANDIDATES_PER_STEP = 96;

export interface RestockWindow {
  start: number;
  end: number;
  wait: boolean;
  anchors: Array<{ at: number; hit: number; shelf: number | null }>;
}

/** 候选池里的一件货：某国商店的一件在售物品 + 它的补货窗口 */
export interface PoolItem {
  country: string;
  itemId: number;
  name: string;
  type: string;
  cost: number;
  /** 官方回收：城市商店收价；该店不收这件时 null */
  cityPrice: number | null;
  /** 市场价（玩家挂单，滞后、不保证成交） */
  marketPrice: number;
  /** 每件利润（调用方按卖价口径算好） */
  margin: number;
  stockQty: number;
  inStockNow: boolean;
  flightMs: number;
  windows: RestockWindow[];
  selloutAt: number | null;
}

/** 单趟推荐的配置：只保留真正影响「这一趟」的参数 */
export interface TripCfg {
  now: number;
  capacity: number;
  extraSlots: number;
  extraType: string;
  /** 出发窗：最多等多久再飞（ms）；0 = 立即出发 */
  maxWaitMs: number;
  /** 只看这么多小时以内能回城的趟（ms，绝对时刻）：`now + endHours` */
  deadlineMs: number;
  /** 判决门槛：落地时还有货的概率，默认 MIN_HIT（调用方通常传 landing_target） */
  minHit?: number;
  /** 药品冷却结束时刻（ms）；null = 不按冷却排 */
  doseClearAt: number | null;
  /** 最多为冷却等多久再出发（ms） */
  maxDrugWaitMs: number;
  /** 回城比冷却结束晚多少还认（ms）：超时容差，省略时用 DEFAULT_DOSE_GRACE_MS */
  doseGraceMs?: number;
  /** 钱包余额（ms 之外的单位是钱）：null = 未知，不做「买不起」这道上限。
   *  目前调用方恒传 null（没有读 user/money）；接上官方余额后这里就能自动降级推荐更便宜的货。 */
  cash?: number | null;
}

/** 已被前面几趟买走多少（country|itemId → 件数），用于避免同一批货被重复计算 */
export type Taken = Map<string, number>;

const EMPTY_TAKEN: Taken = new Map();

const keyOf = (country: string, itemId: number): string => country + '|' + itemId;

// 下面三个小工具只按口径自己实现（行李上限、三道上限取最小、锚点插值、窗口定位），
// 不照参考脚本的表达式写——参考脚本是 GPL-3.0-only，本模块只借它的数据契约与算法口径（需求 §13）。

/** 行李能装几件：容量，物品类型正好对口公司额外格时再加上额外格；负数与小数一律抹平 */
export function bagFor(prep: PoolItem, cfg: TripCfg): number {
  const sameType = (prep.type || '') === cfg.extraType;
  const slots = cfg.capacity + (sameType && cfg.extraSlots > 0 ? cfg.extraSlots : 0);
  return Math.max(0, Math.trunc(slots));
}

/** 能买几件 = 行李、货架现货、现金付得起的件数三者取最小（后两者未知就不设这道上限），至少 0 */
export function unitsFor(prep: PoolItem, cfg: TripCfg, cash: number | null, stockCap: number | null): number {
  const caps: number[] = [bagFor(prep, cfg)];
  if (stockCap != null && stockCap >= 0) caps.push(stockCap);
  const affordable = cash != null && prep.cost > 0 ? Math.floor(cash / prep.cost) : null;
  if (affordable != null) caps.push(affordable);
  return Math.max(0, Math.trunc(Math.min(...caps)));
}

/**
 * 某一刻的落地概率与剩余库存：夹在前后两个锚点之间，按时间比例线性插值。
 * 两端之外一律取端点（不外推，与服务端 at_landing 同口径）；任一端库存未知，结果也按未知算。
 */
export function sampleAt(win: RestockWindow, at: number): { hit: number; shelf: number | null } | null {
  const pts = win.anchors;
  if (!pts || pts.length === 0) return null;

  const first = pts[0];
  const last = pts[pts.length - 1];
  if (at <= first.at) return { hit: first.hit, shelf: first.shelf };
  if (at >= last.at) return { hit: last.hit, shelf: last.shelf };

  // 锚点按时间升序：找到第一个不早于 at 的锚点，它与前一个就是夹住 at 的一对
  let right = 1;
  while (right < pts.length - 1 && pts[right].at < at) right += 1;
  const before = pts[right - 1];
  const after = pts[right];
  const duration = after.at - before.at;
  if (duration <= 0) return { hit: before.hit, shelf: before.shelf };
  const progress = (at - before.at) / duration;
  const blend = (from: number, to: number): number => from + (to - from) * progress;
  return {
    hit: blend(before.hit, after.hit),
    shelf: before.shelf == null || after.shelf == null ? null : blend(before.shelf, after.shelf),
  };
}

/** 这一刻落在哪个补货窗口里（左闭右开）；哪个都不在就返回 null */
export function windowAt(prep: PoolItem, at: number): RestockWindow | null {
  return prep.windows.find((w) => w.start <= at && at < w.end) ?? null;
}

interface Cand {
  prep: PoolItem;
  win: RestockWindow;
  kind: TripOption['kind'];
  depart: number;
  land: number;
  homeAgain: number;
  units: number;
  /** 这一趟的本金 = 件数 × 商店买价（要带的现金） */
  cost: number;
  /** 单价三档：买入 / 官方回收 / 市场价 */
  buyPrice: number;
  cityPrice: number | null;
  marketPrice: number;
  profit: number;
  hit: number;
  wait: boolean;
  restockAt: number | null;
}

/** 某个落地点能不能成一趟；一切不合法的原因都在这里落成 null */
function candFromLanding(
  prep: PoolItem, kind: TripOption['kind'], win: RestockWindow, t: number, land: number,
  cfg: TripCfg, taken: Taken, floor: number,
): Cand | null {
  const depart = land - prep.flightMs;
  if (depart < t) return null;
  if (land < win.start || land >= win.end) return null;

  const homeAgain = (win.wait ? win.end : land) + prep.flightMs;
  if (homeAgain > cfg.deadlineMs) return null;

  // 药品冷却：出发早于冷却结束、回城又晚于「冷却结束 + 容差」→ 这趟会误掉吃药；
  // 容差内（默认 30 分钟）的迟到认，否则冷却只剩十几分钟时所有趟都会被排掉
  if (cfg.doseClearAt !== null && depart < cfg.doseClearAt
      && homeAgain > cfg.doseClearAt + (cfg.doseGraceMs ?? DEFAULT_DOSE_GRACE_MS)) return null;

  const s = sampleAt(win, land);
  if (!s || s.hit < floor) return null;            // 判决门槛：落地时还有货的概率
  if (prep.selloutAt !== null && prep.selloutAt <= land) return null;

  let stock = s.shelf === null ? null : Math.max(1, Math.round(s.shelf));
  let hit = s.hit;
  const already = taken.get(keyOf(prep.country, prep.itemId)) || 0;
  if (already > 0 && stock !== null) {
    const remaining = stock - already;
    if (remaining < 1) return null;                // 这批货已经被前面的趟买走了
    hit *= remaining / stock;                      // 剩得越少，还赶上的概率越低（脚本同口径）
    stock = remaining;
  }

  const units = unitsFor(prep, cfg, cfg.cash ?? null, stock);
  if (units <= 0) return null;
  return {
    prep, win, kind, depart, land, homeAgain, units, hit,
    cost: units * prep.cost,
    buyPrice: prep.cost, cityPrice: prep.cityPrice, marketPrice: prep.marketPrice,
    profit: hit * units * prep.margin,
    wait: win.wait, restockAt: win.wait ? win.start : null,
  };
}

/**
 * 从时刻 t 出发的所有合法趟。
 *
 * 补货窗口的**每个锚点**都是候选落地点：早落地把握低、晚落地占用时间短，
 * 「等它 30 分钟把把握熬上来」就是在这里变成一个真选项的（D20）。
 *
 * `keep`：按利润只留前 keep 条。单趟推荐是按 $/分 等口径排名的，必须传 Infinity——
 * 按利润预截断会把「利润垫底但 $/分 最高」的趟在排序之前就扔掉（D30）。
 */
function candidatesFrom(
  t: number, preps: PoolItem[], cfg: TripCfg, taken: Taken, floor: number,
  keep: number = MAX_CANDIDATES_PER_STEP,
): Cand[] {
  const cap = Math.max(0, cfg.maxWaitMs);
  const out: Cand[] = [];

  for (const prep of preps) {
    const earliest = t + prep.flightMs;
    if (prep.inStockNow && prep.stockQty > 0) {
      const win: RestockWindow = {
        start: t, end: earliest + 1, wait: false,
        anchors: [{ at: t, hit: 1, shelf: prep.stockQty }],
      };
      const c = candFromLanding(prep, 'in-stock', win, t, earliest, cfg, taken, floor);
      if (c) out.push(c);
    }

    for (const win of prep.windows) {
      if (win.end <= earliest) continue;
      const open = Math.max(win.start, earliest);
      const landings = new Set<number>([open]);
      for (const a of win.anchors) if (a.at >= open && a.at < win.end) landings.add(a.at);

      const here: Cand[] = [];
      for (const land of landings) {
        const c = candFromLanding(prep, 'restock', win, t, land, cfg, taken, floor);
        if (c) here.push(c);
      }
      here.sort((a, b) => b.profit - a.profit);
      out.push(...here.slice(0, MAX_LANDINGS_PER_WINDOW));
    }

    // 药品冷却点起飞：冷却一结束就动身
    if (cfg.doseClearAt !== null && cfg.doseClearAt > t && cfg.doseClearAt - t <= cfg.maxDrugWaitMs) {
      const land = cfg.doseClearAt + prep.flightMs;
      if (prep.inStockNow && prep.stockQty > 0) {
        const win: RestockWindow = {
          start: cfg.doseClearAt, end: land + 1, wait: false,
          anchors: [{ at: cfg.doseClearAt, hit: 1, shelf: prep.stockQty }],
        };
        const c = candFromLanding(prep, 'in-stock', win, t, land, cfg, taken, floor);
        if (c) out.push(c);
      }
      for (const win of prep.windows) {
        const c = candFromLanding(prep, 'restock', win, t, land, cfg, taken, floor);
        if (c) out.push(c);
      }
    }
  }

  const seen = new Set<string>();
  const kept: Cand[] = [];
  for (const c of out) {
    if (c.depart - t > cap + 1) continue;          // 「最多等 N 分钟」硬上限
    const key = keyOf(c.prep.country, c.prep.itemId) + '@' + c.land;
    if (seen.has(key)) continue;
    seen.add(key);
    kept.push(c);
  }
  kept.sort((a, b) => b.profit - a.profit);
  return kept.slice(0, keep);
}

function ppmOf(c: Cand): number {
  return c.profit / Math.max(1, (c.homeAgain - c.depart) / 60_000);
}

/**
 * 「单趟推荐」的排序口径（D28）：默认按每分钟收益，用户可改。
 * 每种口径都用「利润 → 把握」兜底（下面的 tie）。
 */
export type TripSort = 'ppm' | 'profit' | 'hit' | 'soon' | 'short';

export const TRIP_SORTS: { id: TripSort; label: string }[] = [
  { id: 'ppm', label: '每分钟收益' },
  { id: 'profit', label: '单趟利润' },
  { id: 'hit', label: '把握' },
  { id: 'soon', label: '最早起飞' },
  { id: 'short', label: '往返最短' },
];

/** 往返时长（ms）：从起飞到回城，含落地后的买货/等待 */
export const roundTripMs = (c: { depart: number; homeAgain: number }): number =>
  Math.max(0, c.homeAgain - c.depart);

interface Rankable { profit: number; hit: number; depart: number; homeAgain: number; ppm: number }

/** 任一排序的兜底：同一把尺子先比利润、利润持平比把握 */
function tie(a: Rankable, b: Rankable): number {
  if (Math.abs(b.profit - a.profit) > 1e-9) return b.profit - a.profit;
  return b.hit - a.hit;
}

function compareRank(a: Rankable, b: Rankable, sort: TripSort): number {
  switch (sort) {
    case 'profit': return tie(a, b);
    case 'hit': return Math.abs(b.hit - a.hit) > 1e-9 ? b.hit - a.hit : tie(a, b);
    case 'soon': return a.depart !== b.depart ? a.depart - b.depart : tie(a, b);
    case 'short': {
      const d = roundTripMs(a) - roundTripMs(b);
      return d !== 0 ? d : tie(a, b);
    }
    default: {
      const d = b.ppm - a.ppm;
      return Math.abs(d) > 1e-9 ? d : tie(a, b);
    }
  }
}

/** 按当前排序口径排序（不改原数组）：列表与前端切换排序共用这一份 */
export function rankCandidates<T extends Rankable>(list: T[], sort: TripSort = 'ppm'): T[] {
  return [...list].sort((a, b) => compareRank(a, b, sort));
}

/** 一条「这一趟」的推荐：国家 + 物品 + 时间轴 + 三档价 + 利润 */
export interface TripOption {
  country: string;
  itemId: number;
  name: string;
  type: string;
  kind: 'in-stock' | 'restock';
  depart: number;
  land: number;
  units: number;
  /** 这一趟的本金 = 件数 × 商店买价 */
  cost: number;
  /** 单价三档：买入 / 官方回收 / 市场价 */
  buyPrice: number;
  cityPrice: number | null;
  marketPrice: number;
  profit: number;
  ppm: number;
  hit: number;
  /** 起飞前要等多久（ms） */
  idleMs: number;
  /** 回城时刻：往返时长 = homeAgain − depart */
  homeAgain: number;
}

/**
 * 「单趟推荐」的**全部合格选项**，按上面那套口径降序（D25）。
 *
 * 只算这一趟：从 now 起、最多等 `maxWaitMs`，不看后续连锁——用户要的是"现在走这一趟去哪"（D22）。
 * 页面上方的大卡片就是这份里排第 1 的那条，和下面的列表同源；
 * 这里**没有**第二个"挑出推荐趟"的算法，有就有了两把尺子（D30）。
 *
 * 不按国家收敛：同一国的不同物品各算一条，因为买不起最贵那件时，用户要的是
 * 「下一件我买得起的」——所以每条都带要带现金。同一个（国家, 物品）只在
 * 落地时刻里留排最前的一次，免得同一批货在列表里重复出现。
 *
 * 药品冷却：出发早于冷却结束且回城超容差的趟直接不要；严格口径一条都排不出时整轮放宽一次。
 */
export function tripOptions(
  preps: PoolItem[], cfg: TripCfg,
  opts: { limit?: number; sort?: TripSort } = {},
): TripOption[] {
  const sort = opts.sort ?? 'ppm';
  const limit = opts.limit ?? MAX_TRIP_OPTIONS;
  const row = (c: Cand): TripOption => ({
    country: c.prep.country, itemId: c.prep.itemId, name: c.prep.name, type: c.prep.type, kind: c.kind,
    depart: c.depart, land: c.land, units: c.units, cost: c.cost,
    buyPrice: c.buyPrice, cityPrice: c.cityPrice, marketPrice: c.marketPrice,
    profit: c.profit, ppm: ppmOf(c), hit: c.hit, idleMs: Math.max(0, c.depart - cfg.now),
    homeAgain: c.homeAgain,
  });
  const rank = (withDose: boolean): TripOption[] => {
    const c = withDose ? cfg : { ...cfg, doseClearAt: null };
    const floor = c.minHit ?? MIN_HIT;
    // 同一（国家, 物品）只留一次落地：按当前排序口径挑最好的那一次
    const best = new Map<string, TripOption>();
    for (const x of candidatesFrom(c.now, preps, c, EMPTY_TAKEN, floor, Number.POSITIVE_INFINITY)) {
      const r = row(x);
      const k = keyOf(r.country, r.itemId);
      const cur = best.get(k);
      if (!cur || compareRank(r, cur, sort) < 0) best.set(k, r);
    }
    return rankCandidates([...best.values()], sort);
  };
  const strict = rank(true);
  const list = strict.length ? strict : (cfg.doseClearAt !== null ? rank(false) : []);
  return list.slice(0, Math.max(1, Math.trunc(limit)));
}

export interface PoolOpts extends SellCfg {
  itemTypes?: string[];
  minMargin?: number;
  maxCost?: number;
}

/**
 * 候选池 = 每国 `/shop` 的在售物品 × 该国 `/forecasts` 的补货窗口，每件按卖价口径算好单件利润。
 *
 * 卖价口径（`marginPerItem`：`sell_to` 取高 = 商店收价 vs 玩家价 × (1−haircut)），
 * 再由调用方用同一份池子排「这一趟」。**不要**退回 `/exports`：那张表是出口合同（59 行、
 * 11 国分布不均），会整批漏掉市场价远高于商店价的货（如英国 Heather 每件 $28.5k），
 * 推荐利润会被压低一个数量级（docs/飞花/需求文档.md §5 B0）。
 */
export function poolFromShops(
  shops: Shop[], batches: ForecastBatch[], opts: PoolOpts,
): PoolItem[] {
  const byCountry = new Map<string, Map<number, ShopItem>>();
  for (const shop of shops) {
    byCountry.set(shop.country, new Map(shop.items.map((it) => [it.item_id, it])));
  }

  const out: PoolItem[] = [];
  for (const batch of batches) {
    const shelf = byCountry.get(batch.country);
    if (!shelf) continue;                        // 这国商店没读到
    for (const [key, f] of Object.entries(batch.forecasts || {})) {
      if (!f) continue;                          // 该国这件没有预测（服务端给 null）
      const itemId = Number(key);
      const row = shelf.get(itemId);
      if (!row) continue;                        // 商店不卖这件
      const margin = marginPerItem(opts, row);
      if (margin === null || margin <= 0) continue;
      if (opts.itemTypes && opts.itemTypes.length && !opts.itemTypes.includes(row.type)) continue;
      if (opts.minMargin && margin < opts.minMargin) continue;
      if (opts.maxCost && row.cost > opts.maxCost) continue;

      const windows: RestockWindow[] = [];
      for (const w of f.upcoming || []) {
        const start = Date.parse(w.land_at);
        const end = Date.parse(w.land_by);
        const anchors = (w.anchors || [])
          .map((a) => ({ at: Date.parse(a.at), hit: a.hit, shelf: a.shelf }))
          .filter((a) => Number.isFinite(a.at));
        if (!Number.isFinite(start) || !Number.isFinite(end) || !anchors.length) continue;
        windows.push({ start, end, wait: w.wait === true, anchors });
      }
      if (!windows.length) continue;

      out.push({
        country: batch.country,
        itemId,
        name: row.name,
        type: row.type,
        cost: row.cost,
        cityPrice: row.sell_price !== null && row.sell_price > 0 ? row.sell_price : null,
        marketPrice: row.market_value || 0,
        margin,
        stockQty: row.quantity || 0,
        inStockNow: (row.quantity || 0) > 0,
        flightMs: (f.flight_minutes || 0) * 60_000,
        windows,
        selloutAt: f.sellout_at ? Date.parse(f.sellout_at) : null,
      });
    }
  }
  return out;
}
