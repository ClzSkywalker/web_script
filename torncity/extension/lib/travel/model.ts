// 飞花域 · 纯函数层（Node 可单测；禁 DOM / 存储 / 网络，见 eslint PURE_LAYER_FILES）
//
// 口径来源：
//   · 利润与每分钟收益 —— 参考脚本 Torn Oracle: Travel v2.6.17 的 Data.margin / Data.profitPerMinute
//     （docs/飞花/需求文档.md §4 A2；本模块额外把「每分钟」维度也用于出口排行，见 D14）
//   · 补货窗口与落地概率 —— 服务端 /forecasts 已给 at_landing[itemId] = {hit, shelf, wait}；
//     手选时刻时用 upcoming[].anchors 线性插值（D15），不外推
//   · 时间一律用 epoch 毫秒；服务端给的是秒或 ISO，转换在 lib/travel/api.ts 完成

export type SellTo = 'players' | 'city' | 'best';

/** 飞花参数（来自 Oracle /settings 默认值 + 本地覆盖，见 docs/飞花/需求文档.md D13） */
export interface TravelConfig {
  /** 行李箱格数（官方 API 不提供，手填，D8） */
  capacity: number;
  /** 公司额外格数（只放 extraType 那一类） */
  extraSlots: number;
  /** 额外格放什么：Flower / Plushie */
  extraType: string;
  sellTo: SellTo;
  /** 卖玩家时低于市价的比例（%） */
  haircutPct: number;
  /** standard / airstrip / wlt / business */
  travelType: string;
}

export interface ShopItem {
  item_id: number;
  name: string;
  type: string;
  quantity: number;
  cost: number;
  market_value: number;
  /** 城市商店收价；可能为 null（该店不收） */
  sell_price: number | null;
  observed_at: string;
  restock_at: string | null;
}

export interface Shop {
  country: string;
  observed_at: string;
  source: string | null;
  items: ShopItem[];
}

export interface ForecastAnchor {
  at: string;
  hit: number;
  shelf: number | null;
}

export interface ForecastWindow {
  land_at: string;
  land_by: string;
  hit: number;
  shelf: number | null;
  wait: boolean;
  anchors: ForecastAnchor[];
}

export interface ItemForecast {
  item_id: number;
  flight_minutes: number;
  depart_at: string;
  land_at: string;
  land_by: string;
  sellout_at: string | null;
  hit: number;
  aimed: boolean;
  shelf: number | null;
  upcoming: ForecastWindow[];
}

export interface ForecastReason {
  reason: string;
  best_hit?: number;
  best_at?: string | null;
}

export interface RestockBand {
  from: string;
  to: string;
  p10?: string;
  p50?: string;
  p90?: string;
}

export interface ForecastBatch {
  country: string;
  horizon_hours: number;
  land_at: string | null;
  forecasts: Record<string, ItemForecast>;
  reasons: Record<string, ForecastReason>;
  restocks: Record<string, RestockBand>;
  at_landing: Record<string, { hit: number; shelf: number | null; wait: boolean }>;
}

export interface ExportRow {
  country: string;
  item_id: number;
  name: string;
  type: string;
  /** 商店付多少 */
  pays: number;
  /** 买价 */
  cost: number;
  /** buy side 来源：market / bazaars */
  cost_source: string;
  /** 25 条最便宜挂单里低于商店价的件数；market 回退时为 null */
  listed: number | null;
  margin: number;
  quantity: number;
  black_market: boolean;
  observed_at: string;
}

export interface Country {
  code: string;
  name: string;
  flag: string;
  /** 按请求的 travel 参数算好的单程分钟 */
  flight_minutes: number;
}

const ms = (iso: string | null | undefined): number | null => {
  if (!iso) return null;
  const t = Date.parse(iso);
  return Number.isFinite(t) ? t : null;
};

/** 单件卖价：city = 城市商店价；players = 市价 × (1 − haircut)；best = 两者取高 */
/** 卖价口径只需要这两项，行程与看板都传同一个 cfg，避免再分叉出第二套算法（D19） */
export type SellCfg = Pick<TravelConfig, 'sellTo' | 'haircutPct'>;

export function unitSell(cfg: SellCfg, item: Pick<ShopItem, 'market_value' | 'sell_price'>): number | null {
  const city = item.sell_price !== null && item.sell_price > 0 ? item.sell_price : null;
  if (cfg.sellTo === 'city') return city;
  const players = item.market_value > 0 ? item.market_value * (1 - cfg.haircutPct / 100) : null;
  if (cfg.sellTo === 'best' && city !== null) return players === null ? city : Math.max(city, players);
  return players;
}

/** 单件利润 = 卖价 − 买价；任一端不可知返回 null（UI 显示「—」，不猜） */
export function marginPerItem(cfg: SellCfg, item: Pick<ShopItem, 'market_value' | 'sell_price' | 'cost'>): number | null {
  const sell = unitSell(cfg, item);
  if (sell === null || item.cost === null || item.cost === undefined || item.cost <= 0) return null;
  return sell - item.cost;
}

/** 这趟能带几件：容量 + （同类的公司额外格） */
export function capacityFor(cfg: TravelConfig, item: Pick<ShopItem, 'type'>): number {
  const extra = cfg.extraSlots > 0 && (item.type || '') === cfg.extraType ? cfg.extraSlots : 0;
  return Math.max(0, Math.trunc(cfg.capacity + extra));
}

/** 每分钟利润 = 每件利润 × 件数 ÷ 往返分钟（单程 × 2） */
export function profitPerMinute(perItem: number | null, units: number, flightMinutes: number | null): number | null {
  if (perItem === null || !units || !flightMinutes) return null;
  return (perItem * units) / (flightMinutes * 2);
}

export type RestockKind = 'in-stock' | 'due-now' | 'window' | 'unseen';

export interface RestockState {
  kind: RestockKind;
  from: number | null;
  to: number | null;
  /** 显示用的起点/终点（毫秒），unseen 时为 null */
  at: number | null;
}

/**
 * 补货状态：优先用 /forecasts 的 restocks 区间（from/to），退回商店行自带的 restock_at。
 * 四种口径与参考脚本一致：in stock / due now / 时间窗 / not seen yet。
 */
export function restockState(
  batch: ForecastBatch | null,
  item: Pick<ShopItem, 'item_id' | 'quantity' | 'restock_at'>,
): RestockState {
  const band = batch ? batch.restocks[String(item.item_id)] : undefined;
  const from = ms(band?.from) ?? ms(item.restock_at);
  const to = ms(band?.to);
  if (from === null) return { kind: item.quantity > 0 ? 'in-stock' : 'unseen', from: null, to: null, at: null };
  return { kind: 'window', from, to, at: from };
}

export type LandingSource = 'server' | 'interpolated' | 'none';

export interface Landing {
  hit: number;
  shelf: number | null;
  wait: boolean;
  source: LandingSource;
}

/** 服务端 at_landing 是否就覆盖这一分钟（同一分钟容忍 59 s，服务端按分钟取整） */
function sameMinute(a: number, b: number): boolean {
  return Math.floor(a / 60_000) === Math.floor(b / 60_000);
}

/**
 * 某个落地时刻的命中概率。
 * ① 服务端 at_landing 命中同一分钟 → 直接用（权威值，脚本也这么做）；
 * ② 否则在包含该时刻的窗口 anchors 之间线性插值（D15）；区间外不外推，返回 none。
 */
export function landingAt(batch: ForecastBatch | null, itemId: number, at: number): Landing {
  const none: Landing = { hit: 0, shelf: null, wait: false, source: 'none' };
  if (!batch) return none;
  const serverAt = ms(batch.land_at);
  const hit = batch.at_landing[String(itemId)];
  if (hit && serverAt !== null && sameMinute(serverAt, at)) {
    return { hit: hit.hit, shelf: hit.shelf, wait: !!hit.wait, source: 'server' };
  }
  const forecast = batch.forecasts[String(itemId)];
  if (!forecast) return none;
  for (const win of forecast.upcoming || []) {
    const a = win.anchors || [];
    if (a.length < 2) continue;
    const first = ms(a[0].at);
    const last = ms(a[a.length - 1].at);
    if (first === null || last === null || at < first || at > last) continue;
    for (let i = 0; i < a.length - 1; i += 1) {
      const lo = ms(a[i].at);
      const hi = ms(a[i + 1].at);
      if (lo === null || hi === null || at < lo || at > hi) continue;
      if (hi === lo) return { hit: a[i].hit, shelf: a[i].shelf, wait: win.wait, source: 'interpolated' };
      const w = (at - lo) / (hi - lo);
      const s0 = a[i].shelf;
      const s1 = a[i + 1].shelf;
      const shelf = s0 === null || s1 === null ? null : s0 + w * (s1 - s0);
      return { hit: a[i].hit + w * (a[i + 1].hit - a[i].hit), shelf, wait: win.wait, source: 'interpolated' };
    }
  }
  return none;
}

export interface ShopRow {
  item: ShopItem;
  units: number;
  margin: number | null;
  total: number | null;
  ppm: number | null;
  restock: RestockState;
  landing: Landing | null;
  /** 读数年龄（ms），UI 超过 4 分钟标旧 */
  age: number;
}

export type ShopSort = 'margin' | 'ppm' | 'stock' | 'restock' | 'name' | 'category';

/** 商店表行：把 /shop + /forecasts 合成一张可排序的表（A2） */
export function shopRows(
  shop: Shop,
  batch: ForecastBatch | null,
  cfg: TravelConfig,
  opts: { flightMinutes: number | null; landAt?: number | null; now: number; sort?: ShopSort },
): ShopRow[] {
  const observed = ms(shop.observed_at) ?? opts.now;
  const rows = shop.items.map((item) => {
    const margin = marginPerItem(cfg, item);
    const units = capacityFor(cfg, item);
    return {
      item,
      units,
      margin,
      total: margin === null ? null : margin * units,
      ppm: profitPerMinute(margin, units, opts.flightMinutes),
      restock: restockState(batch, item),
      landing: opts.landAt ? landingAt(batch, item.item_id, opts.landAt) : null,
      age: Math.max(0, opts.now - observed),
    };
  });

  const num = (v: number | null) => (v === null ? -Infinity : v);
  const sort = opts.sort || 'margin';
  rows.sort((x, y) => {
    if (sort === 'name') return (x.item.name || '').localeCompare(y.item.name || '');
    if (sort === 'category') {
      const c = (x.item.type || '').localeCompare(y.item.type || '');
      return c !== 0 ? c : num(y.margin) - num(x.margin);
    }
    if (sort === 'stock') return (y.item.quantity || 0) - (x.item.quantity || 0);
    if (sort === 'restock') {
      const rx = x.restock.from ?? Number.POSITIVE_INFINITY;
      const ry = y.restock.from ?? Number.POSITIVE_INFINITY;
      return rx - ry;
    }
    if (sort === 'ppm') return num(y.ppm) - num(x.ppm);
    return num(y.margin) - num(x.margin);
  });
  return rows;
}

export interface ExportComputed extends ExportRow {
  units: number;
  total: number;
  ppm: number | null;
}

/**
 * 出口排行（A4）：按容量折算满箱利润，并按 D14 补上每分钟维度。
 * 单程分钟由 /countries 提供（同一国家只有一种旅行方式下的值），缺失时该行 ppm 为 null。
 */
export function exportRows(
  rows: ExportRow[],
  cfg: TravelConfig,
  flightMinutesByCountry: Record<string, number | null>,
): ExportComputed[] {
  return rows
    .filter((r) => r.margin > 0)
    .map((r) => {
      const units = cfg.capacity;
      return {
        ...r,
        units,
        total: r.margin * units,
        ppm: profitPerMinute(r.margin, units, flightMinutesByCountry[r.country] ?? null),
      };
    })
    .sort((a, b) => {
      const pa = a.ppm === null ? -Infinity : a.ppm;
      const pb = b.ppm === null ? -Infinity : b.ppm;
      if (pb !== pa) return pb - pa;
      return b.total - a.total;
    });
}

/** 按国家分组，`pinned`（正在飞往的国家）置顶，其余按该国最好一单的每分钟利润降序 */
export function groupByCountry<T extends { country: string; ppm: number | null; total: number }>(
  rows: T[],
  pinned: string | null,
): Array<{ country: string; rows: T[] }> {
  const groups = new Map<string, T[]>();
  for (const r of rows) {
    const list = groups.get(r.country);
    if (list) list.push(r);
    else groups.set(r.country, [r]);
  }
  const score = (list: T[]) => {
    const best = list.reduce((m, r) => Math.max(m, r.ppm === null ? -Infinity : r.ppm), -Infinity);
    return Number.isFinite(best) ? best : -Infinity;
  };
  return [...groups.entries()]
    .map(([country, list]) => ({ country, rows: list }))
    .sort((a, b) => {
      const an = a.country === pinned ? 1 : 0;
      const bn = b.country === pinned ? 1 : 0;
      if (an !== bn) return bn - an;
      const d = score(b.rows) - score(a.rows);
      return d !== 0 ? d : b.rows[0].total - a.rows[0].total;
    });
}

/** 数据新鲜度：读数超过 4 分钟按脚本口径视作「旧」 */
export const STALE_SHELF_MS = 4 * 60_000;

/**
 * weav3r 物品页 · 买盘（出口排行与商店表核价用）。
 *
 * `mode=buy` = 买侧挂单（官方 wiki 口径：Buy mode answers "where is this cheapest"）；
 * `tab=all` = 全来源（bazaar + item market）；`timeframe=7d` = 价格史看 7 天。
 * 路径段就是 Torn 的 item id（2026-12-21 抽查 /item/413、/item/1042 同构）。
 *
 * **只做跳转，不代买**：这是 `<a target="_blank">` 的展示链接，不是请求面——
 * weav3r.dev 早已在 host_permissions 与 compliance 白名单里（扫货 API 用），
 * 这里不新增任何域名、权限或请求。
 */
export const w3bItemUrl = (itemId: number): string =>
  `https://weav3r.dev/item/${itemId}?mode=buy&tab=all&timeframe=7d`;

export function isStale(age: number): boolean {
  return age > STALE_SHELF_MS;
}

// ── 自我航班 ETA（提醒闹钟模块用；纯函数，Node 可单测）──
// 官方字段口径（2026-12-07 在飞抓包实测）：v1 user/travel = {destination, method, timestamp, departed, time_left}，
// 落地时刻是 `timestamp`（= server_time + time_left）；**没有 arrival_at**（v2 才有 departed_at/arrival_at）。
// 因此 arrival 取 timestamp → arrival_at → server_time+time_left 依次兜底；flying 以 time_left>0 且 arrival 在未来判定，
// 避免「已落地海外（Abroad，time_left=0）」被误判成在飞。
export interface TravelEta {
  destination: string | null;
  /** 落地时刻 ms；未知为 null */
  arrivalMs: number | null;
  timeLeftSec: number | null;
  departedSec: number | null;
  /** 是否正在飞行（time_left>0 且落地时刻在未来） */
  flying: boolean;
}

export function parseTravelEta(
  travel: Record<string, unknown> | null | undefined,
  opts: { serverTimeSec?: number; now?: number } = {},
): TravelEta {
  const t: Record<string, unknown> = travel ?? {};
  const pos = (v: unknown): number => {
    const n = Number(v);
    return Number.isFinite(n) && n > 0 ? n : 0;
  };
  const destination = t.destination ? String(t.destination) : null;
  const timeLeftSec = pos(t.time_left) || null;
  const departedSec = pos(t.departed) || pos(t.departed_at) || null;
  let arrivalSec = pos(t.timestamp) || pos(t.arrival_at);
  if (!arrivalSec && timeLeftSec && opts.serverTimeSec) arrivalSec = opts.serverTimeSec + timeLeftSec;
  const arrivalMs = arrivalSec ? arrivalSec * 1000 : null;
  const now = opts.now ?? Date.now();
  const flying = !!destination && destination.toLowerCase() !== 'torn'
    && timeLeftSec != null && arrivalMs != null && arrivalMs > now;
  return { destination, arrivalMs, timeLeftSec, departedSec, flying };
}
