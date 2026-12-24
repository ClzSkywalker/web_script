// 海外回收 · 应用层取数（SW 侧）：价格池优先，不可用时退包内静态快照；另带本人库存
//
// 内容脚本在 torn.com 源读不到扩展 IndexedDB / 价格池，经 MSG_RECYCLE_DATA 交给这里：
//   · 主源：物品价格池（官方 /v2/torn/items，1 次请求 / 6h，force 才重拉）
//   · 兜底：无 key / 拉取失败且无旧池 / 旧格式缓存离线 → public/data/catalog/items.json 静态快照
//   · 库存：官方 /v2/user/inventory（分页；1–N 次 / 5min，force 才重拉）——浮窗据此只列「我持有的货」
// 红线：只读官方 API 与扩展包内静态资源，零 Torn 页请求、零游戏操作。
import { getPricePool } from '../itemprices/pool';
import { isPoolCurrent, type PricePool } from '../itemprices/model';
import { loadRawCatalogItems } from '../catalog/loader';
import { buildRecycleRows, poolFromCatalogItems } from '../recycle/model';
import { buildSellHintIndex } from '../recycle/sellHint';
import { parseInventory } from '../recycle/inventory';
import type { RecycleInventory, RecyclePayload, SellHintPayload } from '../recycle/protocol';
import { API, ApiError } from '../core/api';
import { defineCache } from '../core/cache';
import { CACHE_POLICIES } from '../core/cachePolicies';
import { logger } from '../core/log';

const log = logger('recycle');

interface InvSnapshot { items: ReturnType<typeof parseInventory>; asOf: number }
const invCache = defineCache<InvSnapshot>('inventory:me', CACHE_POLICIES['inventory:me']);

/** 单页条数（官方上限 250） */
const INV_PAGE = 250;
/** 分页硬上限：2000 行足够覆盖任何正常库存，防止服务端异常时无限翻页 */
const INV_MAX_PAGES = 8;
/** 兜底逐类取时每类最多 2 页（500 件/类，25 类足够覆盖正常库存） */
const INV_FALLBACK_PAGES = 2;
/** 兜底全局请求预算：25 类 × 2 页 = 50 次，不能让一次失败路径吃满 60 次共享窗口 */
const INV_FALLBACK_MAX_REQUESTS = 50;

interface PageBudget { used: number; max: number }

/** 官方库存类别（TornInventoryItemType，25 类）——只在「不带 cat 取全量」被拒时兜底用 */
const INV_CATEGORIES = [
  'Collectible', 'Clothing', 'Other', 'Tool', 'Melee', 'Defensive', 'Material', 'Car',
  'Primary', 'Secondary', 'Book', 'Special', 'Supply Pack', 'Temporary', 'Enhancer',
  'Artifact', 'Flower', 'Booster', 'Medical', 'Candy', 'Jewelry', 'Alcohol', 'Plushie',
  'Drug', 'Energy Drink',
] as const;

/** 翻完一个端点的所有页（url 由 offset 拼）；budget 传入时计入全局请求预算 */
async function pageAll(
  build: (offset: number) => string,
  opts: { maxPages?: number; budget?: PageBudget } = {},
): Promise<ReturnType<typeof parseInventory>> {
  const maxPages = opts.maxPages ?? INV_MAX_PAGES;
  const out: ReturnType<typeof parseInventory> = [];
  for (let page = 0; page < maxPages; page += 1) {
    if (opts.budget && opts.budget.used >= opts.budget.max) break;
    const rows = parseInventory(await API.v2(build(page * INV_PAGE)));
    if (opts.budget) opts.budget.used += 1;
    out.push(...rows);
    // 不满一页 = 到底了；返回 0 行也停（防死循环）
    if (rows.length < INV_PAGE) break;
  }
  return out;
}

/**
 * 拉全量库存。
 *
 * 用 v2 的 `/user/inventory`（官方端点，`cat` 在规范里是 required，但实际不传也会回全量，
 * 社区脚本就是 `?limit=250&offset=N` 这么翻的），**不是** `/user?selections=inventory`——
 * 后者 2026-12-19 实测被官方拒（面板上就是「库存读取失败」）。
 *
 * 万一不带 cat 也被拒，退回「逐类别取」：每类最多 2 页、全局 50 次预算，同 id 合并件数。
 * 原来 25 类 × 8 页 = 最多 200 次，会吃满 60 次共享窗口数分钟、饿死其它模块；
 * 现在兜底封顶 50 次，且整份结果进 5 min 缓存，不会常态放大请求量。
 */
async function fetchInventory(): Promise<ReturnType<typeof parseInventory>> {
  try {
    return await pageAll((offset) => `/user/inventory?limit=${INV_PAGE}&offset=${offset}`);
  } catch (e) {
    // 权限 / key 问题换类别也没用，直接抛（省掉 25 次无效请求）
    if (e instanceof ApiError && (e.kind === 'NO_KEY' || e.kind === 'BAD_KEY' || e.kind === 'NO_ACCESS')) throw e;
    log.warn('库存全量端点失败，改按类别取', (e as Error)?.message);
  }
  const merged = new Map<number, ReturnType<typeof parseInventory>[number]>();
  const budget: PageBudget = { used: 0, max: INV_FALLBACK_MAX_REQUESTS };
  for (const cat of INV_CATEGORIES) {
    if (budget.used >= budget.max) {
      log.warn('库存兜底达到请求预算，停止继续取类别', budget.used);
      break;
    }
    const c = encodeURIComponent(cat);
    const rows = await pageAll(
      (offset) => `/user/inventory?cat=${c}&limit=${INV_PAGE}&offset=${offset}`,
      { maxPages: INV_FALLBACK_PAGES, budget },
    );
    for (const it of rows) {
      const prev = merged.get(it.id);
      if (prev) prev.amount += it.amount;
      else merged.set(it.id, { ...it });
    }
  }
  const out = [...merged.values()];
  if (!out.length) throw new Error('库存为空（两种取法都没拿到条目）');
  return out;
}

/** 读本人库存；任何失败都降级成「没有库存数据 + 原因」，绝不让整个浮窗挂掉 */
async function readInventory(force: boolean): Promise<RecycleInventory> {
  try {
    const hit = await invCache.getOrLoad(undefined, async () => {
      return { items: await fetchInventory(), asOf: Date.now() };
    }, { force });
    return { items: hit.value.items, asOf: hit.value.asOf, fresh: hit.fresh, error: null };
  } catch (e) {
    log.warn('库存读取失败', (e as Error)?.message);
    return { items: [], asOf: 0, fresh: false, error: inventoryErrorText(e) };
  }
}

/** 失败原因说人话：权限/未配置单独点出来，其余把官方码原样带上（不然用户只看到「读取失败」没法自查） */
function inventoryErrorText(e: unknown): string {
  if (e instanceof ApiError) {
    if (e.kind === 'NO_KEY') return '未配置 API key';
    if (e.kind === 'BAD_KEY') return 'API key 无效';
    if (e.kind === 'NO_ACCESS') return '需要至少 Minimal 权限的 key';
    if (e.kind === 'RATE') return '限速，稍后重试';
    if (e.kind === 'API' && e.code != null) return `官方返回错误码 ${e.code}：${e.message}`;
    return e.message || '读取失败';
  }
  return (e as Error)?.message || '读取失败';
}

export async function getRecyclePayload(opts: { force?: boolean } = {}): Promise<RecyclePayload> {
  const force = opts.force === true;
  // 库存与价格池互不阻塞：库存失败不该让回收矩阵也出不来（反之亦然）
  const [inventory, matrix] = await Promise.all([readInventory(force), loadMatrix(force)]);
  return { ...matrix, inventory };
}

async function loadMatrix(force: boolean): Promise<Omit<RecyclePayload, 'inventory'>> {
  const { pool, asOf, source, fresh } = await loadPool(force);
  return { rows: buildRecycleRows(pool), asOf, source, fresh };
}

interface LoadedPool {
  pool: PricePool;
  asOf: number;
  source: 'pool' | 'catalog';
  fresh: boolean;
}

/** 取价格池：官方价格池优先（6h 缓存，force 才重拉）；不可用 / 旧结构 → 包内静态快照兜底 */
async function loadPool(force: boolean): Promise<LoadedPool> {
  let poolErr: unknown = null;
  try {
    const snap = await getPricePool({ force });
    if (isPoolCurrent(snap.pool)) {
      return { pool: snap.pool, asOf: snap.pool.asOf, source: 'pool', fresh: snap.fresh };
    }
  } catch (e) {
    poolErr = e;
  }

  // 价格池不可用 → 包内静态快照兜底（无市场估值，UI 标「静态快照（旧）」）
  const raw = await loadRawCatalogItems();
  if (raw && raw.items) {
    const generated = Date.parse(String(raw.generatedAt ?? ''));
    const asOf = Number.isFinite(generated) ? generated : Date.now();
    return { pool: poolFromCatalogItems(raw.items, asOf), asOf, source: 'catalog', fresh: false };
  }
  throw poolErr instanceof Error ? poolErr : new Error('海外回收数据不可用：价格池与静态快照都读取失败');
}

/** 卖货页「海外更贵」提示索引：与海外回收矩阵同一份价格池（不新增请求面） */
export async function getSellHintPayload(opts: { force?: boolean } = {}): Promise<SellHintPayload> {
  const { pool, asOf, source, fresh } = await loadPool(opts.force === true);
  return { index: buildSellHintIndex(pool), asOf, source, fresh };
}
