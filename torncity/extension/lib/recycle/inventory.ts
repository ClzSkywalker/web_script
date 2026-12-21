// 海外回收域 · 「只看我的库存」（纯函数，Node 可测；禁 DOM / 存储 / 网络，见 eslint PURE_LAYER_FILES）
//
// 这是「海外回收」浮窗按本人库存过滤的视图：把「我持有多少」挂到既有的「国家 × 物品」矩阵上，
// 再按它过滤与汇总。
// 口径见 docs/飞花/技术文档.md §9 与 docs/飞花/需求文档.md v0.6：只读展示，不代买 / 不代卖 / 不代飞。
//   · 两个独立价格：官方回收价（目的地商店收购价 sell_price）与官方市场估值（market_price）
//     各自独立展示，不互为兜底；市场估值缺失时增益列显示 —，回收价与合计回收额照常计算。
//   · 已持有 = 成本沉没；单件增益（相对市场）= 回收价 − 市场估值，衡量「比卖玩家多赚多少」；
//     合计回收额 = 回收价 × 持有量；合计增益 = 单件增益 × 持有量。
//   · 默认排除身上装备（equipped，进不了箱子）与帮派物资（faction_owned，不是我的）。
import type { RecycleRow } from './model';

export interface InvItem {
  id: number;
  name: string;
  amount: number;
  equipped: boolean;
  factionOwned: boolean;
}

/**
 * 库存响应 → 规范化条目。
 * 兼容 v2 `/user/inventory`（分页）的 `{ inventory: { items: [...] } }` 与裸 `{ items: [...] }` 两种外壳；
 * 只保留 id > 0 且 amount > 0 的行。
 */
export function parseInventory(raw: unknown): InvItem[] {
  if (!raw || typeof raw !== 'object') return [];
  const obj = raw as Record<string, unknown>;
  const inventory = obj.inventory;
  const container = (inventory && typeof inventory === 'object')
    ? (inventory as Record<string, unknown>)
    : obj;
  const list = Array.isArray(container.items) ? container.items : [];
  const out: InvItem[] = [];
  for (const it of list) {
    if (!it || typeof it !== 'object') continue;
    const o = it as Record<string, unknown>;
    const id = Number(o.id);
    const amount = Number(o.amount);
    if (!Number.isFinite(id) || id <= 0) continue;
    if (!Number.isFinite(amount) || amount <= 0) continue;
    out.push({
      id,
      name: typeof o.name === 'string' && o.name ? o.name : `#${id}`,
      amount,
      equipped: o.equipped === true,
      factionOwned: o.faction_owned === true,
    });
  }
  return out;
}

export interface InventoryRow {
  itemId: number;
  name: string;
  type: string;
  owned: number;
  country: string;
  countryCode: string;
  countryZh: string;
  flag: string;
  shop: string;
  /** 官方回收价（目的地商店收购价）——独立字段，始终有值 */
  sell: number;
  /** 官方市场估值（market_price；0 / 缺失 → null）——独立字段 */
  market: number | null;
  /** Torn 本地最高回收价（本地不收 → null） */
  tornSell: number | null;
  /** 较本地回收差价 = 回收价 − Torn 本地最高回收价 */
  deltaTorn: number | null;
  /** 单件增益（相对市场）= 回收价 − 市场估值（市场估值缺失 → null） */
  gainPerItem: number | null;
  /** 合计回收额 = 回收价 × 持有量（始终可算） */
  totalSell: number;
  /** 合计增益 = 单件增益 × 持有量（市场估值缺失 → null） */
  totalGain: number | null;
  flightMinutes: number | null;
  equipped: boolean;
}

/** 浮窗排序口径：与「海外回收」同源，目前只有「单件利润」一档（满箱/每分钟已于 2026-12-19 删除） */
export type RecycleSortKey = 'profit';

// ── 浮窗（Torn 旅行页）用：在既有的「国家 × 物品」矩阵上挂持有量 ──
//
// 浮窗的表格是 RecycleRow（一行 = 国家 × 物品，已带该国回收价与市场估值），
// 这里只把「我持有多少」挂上去并按它过滤：
// 回收价取 sellShops 该国最高、增益 = 回收价 − 市场估值，不另起一套算法。

/** itemId → 可卖件数（默认排除身上装备与帮派物资，与卡片同口径） */
export function ownedByItem(
  items: readonly InvItem[],
  opts: { includeEquipped?: boolean; includeFaction?: boolean } = {},
): Record<string, number> {
  const out: Record<string, number> = {};
  for (const it of items) {
    if (!opts.includeEquipped && it.equipped) continue;
    if (!opts.includeFaction && it.factionOwned) continue;
    out[String(it.id)] = (out[String(it.id)] || 0) + it.amount;
  }
  return out;
}

export interface OwnedRecycleRow extends RecycleRow {
  /** 我持有的件数（不在库存里 = 0） */
  owned: number;
  /** 这 N 件全卖掉的回收总额 = 回收价 × 持有量 */
  totalSell: number;
  /** 这 N 件的合计增益 = 单件增益 × 持有量（市场估值缺失 → null） */
  totalGain: number | null;
}

/** 给矩阵行挂上持有量（不改变原有字段，不排序） */
export function attachOwned(rows: readonly RecycleRow[], owned: Record<string, number>): OwnedRecycleRow[] {
  return rows.map((r) => {
    const n = owned[String(r.itemId)] || 0;
    return {
      ...r,
      owned: n,
      totalSell: r.sell * n,
      totalGain: r.profit != null ? r.profit * n : null,
    };
  });
}

/** 只留我持有的行（owned > 0） */
export function onlyOwned(rows: readonly OwnedRecycleRow[]): OwnedRecycleRow[] {
  return rows.filter((r) => r.owned > 0);
}

export interface OwnedSummary {
  /** 有货的行数（国家 × 物品） */
  count: number;
  /** 合计件数 */
  units: number;
  /** 合计回收额 */
  totalSell: number;
  /** 合计增益：全为 null 时 null（不把「未知」当 0） */
  totalGain: number | null;
}

/** 浮窗表尾汇总（与 summarizeInventory 同口径，输入是挂过持有量的矩阵行） */
export function summarizeOwned(rows: readonly OwnedRecycleRow[]): OwnedSummary {
  let units = 0;
  let totalSell = 0;
  let totalGain = 0;
  let gainKnown = false;
  for (const r of rows) {
    units += r.owned;
    totalSell += r.totalSell;
    if (r.totalGain != null) { totalGain += r.totalGain; gainKnown = true; }
  }
  return { count: rows.length, units, totalSell, totalGain: gainKnown ? totalGain : null };
}

// ── 浮窗视图模型（纯函数，Node 可测） ──
//
// 浮窗跑在 torn.com 上，界面实机核对工具按红线不打开该站点，所以这里把「列表怎么算、汇总怎么拼」
// 从 DOM 里剥出来做成纯函数（同 lib/locked/render.ts 的做法），由单测锁住。

export interface PanelFilter {
  /** 只看正利润（profit > 0；null 不算） */
  onlyProfit: boolean;
  /** 只看我的库存（owned > 0） */
  onlyMine: boolean;
  /** '' = 全部国家 */
  country: string;
}

export interface PanelView {
  /** 国家筛选条口径下的行（已叠 onlyMine / onlyProfit，未按国家过滤）——国家件数用它算 */
  base: OwnedRecycleRow[];
  /** 最终列表（再按 country 过滤 + 排序） */
  list: OwnedRecycleRow[];
  summary: OwnedSummary;
  /** 列表为空时的提示文案（这里只给 key，文案由内容脚本映射，便于以后改字不改逻辑） */
  emptyKey: 'loading' | 'no-error-data' | 'inventory-error' | 'inventory-empty' | 'not-bought-here' | 'no-positive-profit' | 'none';
}

/**
 * 浮窗列表的完整口径：库存挂载 → 只留持有 → 正利润 → 国家 → 排序。
 *
 * 顺序有讲究：`base` 必须先叠完 onlyMine/onlyProfit 再算国家件数，否则国家按钮上的数字是假的
 * （2026-12-18 的「只看正利润」就是这么定的，库存模式沿用同一规则）。
 */
export function panelView(
  rows: readonly RecycleRow[],
  items: readonly InvItem[],
  filter: PanelFilter,
  sort: RecycleSortKey,
  sortRows: (rows: readonly OwnedRecycleRow[], sort: RecycleSortKey) => OwnedRecycleRow[],
): PanelView {
  const owned = ownedByItem(items);
  const withOwned = attachOwned(rows, owned);
  const mine = filter.onlyMine ? onlyOwned(withOwned) : withOwned;
  const base = mine.filter((r) => {
    if (!filter.onlyProfit) return true;
    return r.profit != null && r.profit > 0;
  });
  const list = sortRows(
    base.filter((r) => !filter.country || r.country === filter.country),
    sort,
  );
  const summary = summarizeOwned(list);
  let emptyKey: PanelView['emptyKey'] = 'none';
  if (!list.length) {
    if (filter.onlyMine) {
      if (!items.length) emptyKey = 'inventory-empty';
      else emptyKey = 'not-bought-here';
    } else {
      emptyKey = filter.onlyProfit ? 'no-positive-profit' : 'none';
    }
  }
  return { base, list, summary, emptyKey };
}
