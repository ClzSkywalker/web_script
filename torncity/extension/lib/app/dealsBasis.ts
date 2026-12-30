// 扫货 · 回收基准数据源（应用层 IO：只读价格池，供 deals 域消费）
//
// 为什么在应用层而不是 deals 域内：价格池 6h 实时（分店回收价会随官方调整变化），
// 但 deals 域被架构护栏禁止直接引用价格池（tests/itemprices.boundary.test.ts：
// 防止「价格池 vendor 扁平价」这种第三口径污染回收价体系）。应用层读池、算成纯数据矩阵，
// 再注入 deals 的纯函数——deals 源码零 itemprices 字样，护栏照样通过。
//
// 只取价格池的 sellShops（与 catalog 同源于官方 value.shops[]），**不取 vendor / 不分桶兜底**：
// 黑市类物品（如 Xanax，shops 全 null、只有 vendor=UK Black Market）在多国口径下无国家，
// 保持「配置 A 基准待补」，与既有行为一致（详见技术文档已知限制）。
import { getPricePool } from '../itemprices/pool';
import { isPoolCurrent, sellOptions } from '../itemprices/model';
import { buildBasis, type SellBasis } from '../deals/countryFilter';

/**
 * 从价格池构建「物品 → 各国最高回收价」矩阵；价格池不可用（无 key / 拉取失败 / 旧格式）返回 null，
 * 调用方据此回落 catalog 静态快照派生的基准（poller 内部会兜底）。
 */
export async function loadFreshSellBasis(): Promise<SellBasis | null> {
  try {
    const snap = await getPricePool({});
    if (!isPoolCurrent(snap.pool)) return null;
    const rows = snap.pool.rows;
    const ids = Object.keys(rows).map(Number).filter((n) => Number.isFinite(n) && n > 0);
    return buildBasis(ids, (id) => rows[String(id)]?.sellShops ?? []);
  } catch {
    return null;
  }
}

/** 全地点最高回收价（含 vendor 兜底，物品价格页 `bestSell` 同口径）及出处 */
export interface RecycleBest {
  value: number;
  country: string;
  shop: string | null;
}

/**
 * 特殊折价规则（discountVsBase）专用基准：全地点最高回收价（含 vendor 兜底）。
 * 与 `loadFreshSellBasis`（分店 sellShops，不含 vendor）分开：本函数**只服务特殊规则**，
 * 不改变现有配置 A/B 的基准口径（docs/weav3r/特殊价值过滤-方案.md §4）。
 * 黑市类物品（Xanax：分店全 null，仅 vendor 有价）正是靠它拿到 $825k。
 * 价格池不可用（无 key / 旧格式 / 拉取失败）→ null，调用方据此降级（折价规则暂不触发）。
 */
export async function loadRecycleBest(): Promise<Map<number, RecycleBest> | null> {
  try {
    const snap = await getPricePool({});
    if (!isPoolCurrent(snap.pool)) return null;
    const out = new Map<number, RecycleBest>();
    for (const [idStr, row] of Object.entries(snap.pool.rows)) {
      const id = Number(idStr);
      if (!Number.isFinite(id) || id <= 0) continue;
      const top = sellOptions(row)[0];           // 已含 vendor 兜底、按价降序第一名
      if (!top || !(top.sell > 0)) continue;
      out.set(id, { value: top.sell, country: top.country, shop: top.shop ?? null });
    }
    return out;
  } catch {
    return null;
  }
}
