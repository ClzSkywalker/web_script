// 固定信息查询模块 · 加载层（唯一碰网络/存储的地方）
// 四个 JSON 在扩展包内（public/data/catalog/*.json），运行时从扩展根读取：
//   - 扩展环境：browser.runtime.getURL('data/catalog/x.json')
//   - localhost 预览：相对路径 data/catalog/x.json
// 只在启动时读一次并常驻内存；再次调用复用同一个 Promise。
import { buildCatalog, tornSellCoverage, type CatalogSource } from './build';
import { getCatalog, setCatalog } from './store';
import { logger } from '../core/log';
import type { Catalog, ItemsFile } from './types';

const log = logger('catalog');
const DIR = 'data/catalog';

let pending: Promise<Catalog | null> | null = null;

// 取 chrome.runtime.getURL 而不 import #imports：另一条路径（localhost 预览）没有扩展 API，
// 且测试环境无 #imports 别名（单元测试不需要加载真实 JSON 请求层）。
function fileUrl(name: string): string {
  const runtime = (globalThis as { chrome?: { runtime?: { getURL(path: string): string } } }).chrome?.runtime;
  if (runtime?.getURL) return runtime.getURL(`${DIR}/${name}`);
  return `/${DIR}/${name}`;
}

async function readJson<T>(name: string): Promise<T> {
  const url = fileUrl(name);
  const res = await fetch(url);
  if (!res.ok) throw new Error(`${url} → HTTP ${res.status}`);
  return (await res.json()) as T;
}

/**
 * 原始物品静态快照（含每家店的 shops[] 明细）——无 key / 价格池不可用时的兜底数据源。
 * 只读扩展包内 JSON（本地资源），失败返回 null；调用方自己标注「静态快照（旧）」。
 */
let rawItems: Promise<ItemsFile | null> | null = null;
export function loadRawCatalogItems(): Promise<ItemsFile | null> {
  rawItems ??= readJson<ItemsFile>('items.json').catch((e) => {
    log.warn('物品静态快照读取失败', e);
    return null;
  });
  return rawItems;
}

/**
 * 加载固定信息表（幂等）。失败不抛：记一条日志后返回 null，调用方退化为 #id 显示。
 * 想确认是否可用，用 isCatalogReady()。
 */
export function loadCatalog(): Promise<Catalog | null> {
  const loaded = getCatalog();
  if (loaded) return Promise.resolve(loaded);
  pending ??= (async () => {
    try {
      const [items, stocks, shops, meta] = await Promise.all([
        readJson(`items.json`),
        readJson(`stocks.json`),
        readJson(`cityshops.json`),
        readJson(`meta.json`),
      ]);
      const catalog = buildCatalog({ items, stocks, shops, meta } as CatalogSource);
      setCatalog(catalog);
      // 快照健康度（迁移提醒）：旧版扁平快照缺 shops → 全表回收价 null，扫货配置 A 会整体失效；
      // 上游改版把 shops 回成空数组时同样会撞上这条——放生产加载层，别只留在测试 setup。
      const cov = tornSellCoverage(catalog);
      if (cov.items > 0 && cov.sellable === 0) {
        log.warn('物品表疑似旧版快照（缺 shops），官方回收价不可用；请执行 TORN_API_KEY=xxx node scripts/gen-catalog.mjs --only items 重新生成');
      } else if (cov.items > 0 && cov.sellable < 300) {
        log.warn(`主城可回收物品数异常（${cov.sellable}/${cov.items}），疑似上游接口改版；请核对 /v2/torn/items value.shops`);
      }
      log.info(
        `固定信息表已加载：物品 ${catalog.meta.counts.items} / 股票 ${catalog.meta.counts.stocks} / `
        + `商店 ${catalog.meta.counts.shops}（生成于 ${catalog.meta.generatedAt}）`,
      );
      return catalog;
    } catch (e) {
      log.error('固定信息表加载失败，名称将退化为 #id', e);
      pending = null;
      return null;
    }
  })();
  return pending;
}
