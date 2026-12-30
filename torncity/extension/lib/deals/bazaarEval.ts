// 扫货域 · bazaar 侧栏后台评定（IO 层：只读扩展 IndexedDB + catalog + 价格池）
// 内容脚本在 torn.com 源，读不到扩展源的 IndexedDB——评定统一走 SW 的 runtime 消息。
// 卖家信息（evaluateBazaarOwner）是本域唯一的网络入口：1 次官方只读 v1 profile+personalstats
// + 1 次 ffscouter（需可选 host 权限，60s 内存缓存），已获用户确认并登记在需求文档 F4。
import { API } from '../core/api';
import { defineCache } from '../core/cache';
import { CACHE_POLICIES } from '../core/cachePolicies';
import { chromeApi } from '../core/chrome';
import { FF_ORIGIN_PATTERN, fetchFfStats } from '../core/ffscouter';
import { DB, getSetting } from '../core/db';
import { catalogItemSellPrice, catalogItemShopSell, loadCatalog } from '../catalog';
import { loadFreshSellBasis, loadRecycleBest } from '../app/dealsBasis';
import { DEFAULT_SETTINGS, type DealsItem, type DealsSettings } from './types';
import { basisHasData, basisIn, type SellBasis } from './countryFilter';
import { buildCatalogBasis } from './poller';
import { evaluateBazaarRows, MSG_BAZAAR_EVAL, type BazaarDeal, type BazaarRow } from './bazaarAssist';
import {
  parseOwnerProfile,
  type BazaarOwnerInfo,
  type BazaarOwnerResponse,
} from './bazaarOwner';

export interface BazaarEvalRequest {
  type: typeof MSG_BAZAAR_EVAL;
  rows: BazaarRow[];
}
export interface BazaarEvalResponse {
  deals?: BazaarDeal[];
  error?: string;
}

/** 评定当前 bazaar 页商品：池内走物品归属配置的展示门槛，池外走实时 NPC 回收价 */
export async function evaluateBazaar(rows: BazaarRow[]): Promise<BazaarDeal[]> {
  if (!Array.isArray(rows) || rows.length === 0) return [];
  await DB.init();
  const [saved, pool] = await Promise.all([
    getSetting<DealsSettings>('deals.settings'),
    DB.getAll<DealsItem>('deals_items'),
  ]);
  const settings: DealsSettings = { ...DEFAULT_SETTINGS, ...(saved ?? {}) };
  // 官方回收价的唯一权威源 = 官方 shops 派生价（O1 已剔除废弃 sell_price 字段的幽灵价）。
  // ⚠️ 绝不能用挂单行的 sell：实测 Box of Medical Supplies 挂单行给 300000，但详情 Sell:N/A、
  //    catalog sellPrice=null——挂单 sell 不是 NPC 回收价，用它就会虚报利润。
  // catalog 不可回收（null）→ catalogSell=null → 判定层直接跳过，不用任何值补。
  await loadCatalog();
  // 回收基准矩阵：价格池新鲜源优先（6h 缓存，与扫货页配置 A 同源），不可用退回 catalog 静态快照。
  // 白名单内最高回收价 + 出处（国家/店名）作为 bestRecycle 注入每行（展示「在哪个地方卖最高」）。
  const ids = [...new Set(rows.map((r) => r.itemId))];
  let basis: SellBasis | null = null;
  try { basis = await loadFreshSellBasis(); } catch { basis = null; }
  if (!basisHasData(basis)) basis = buildCatalogBasis(ids);
  // 特殊折价专用基准（全地点最高回收价含 vendor）；仅对配了 discountVsBase 的池内物品注入
  let recycleBest: Awaited<ReturnType<typeof loadRecycleBest>> = null;
  try { recycleBest = await loadRecycleBest(); } catch { recycleBest = null; }
  const poolMap = new Map(pool.map((i) => [i.itemId, i]));
  const whitelist = settings.recoveryCountries;
  const enriched = rows.map((r) => {
    const catalogSell = catalogItemSellPrice(r.itemId);
    const rowsOfItem = basis?.get(r.itemId);
    const hasItem = !!rowsOfItem && rowsOfItem.length > 0;
    const hit = hasItem ? basisIn(basis, r.itemId, whitelist) : null;
    const shopSell = catalogItemShopSell(r.itemId);
    // basis 有该物品 → 以白名单取高结果为准（准入不过 = null，不产机会，与扫货页配置 A 一致）；
    // basis 无该物品数据（如黑市类 shops 全 null）→ 回落 catalog 主城价（地点 Torn + 主城最高店名）
    const bestRecycle = hasItem
      ? (hit ? { value: hit.value, country: hit.country, shop: hit.shop } : null)
      : (catalogSell != null ? { value: catalogSell, country: 'Torn', shop: shopSell?.shop ?? null } : null);
    const item = poolMap.get(r.itemId);
    const specialBase = item?.special?.mode === 'discountVsBase' ? (recycleBest?.get(r.itemId)?.value ?? null) : null;
    return { ...r, catalogSell, bestRecycle, specialBase };
  });
  return evaluateBazaarRows(enriched, poolMap, settings, settings.profiles.A?.minProfit ?? 1_000);
}

/* ---------- bazaar 侧栏卖家信息（F4） ---------- */

const ownerCache = defineCache<BazaarOwnerInfo>('bazaar:owner', CACHE_POLICIES['bazaar:owner']);
const OWNER_FF_NO_PERM = '未授权 ffscouter.com（在扩展设置页校验 FF Key 或帮派战页授权后重开本页）';
const OWNER_FF_NOT_FOUND = 'ffscouter 未收录该玩家';

/** 可选 host 权限检查（不主动申请：SW 无用户手势，弹不了权限框；未授权直接降级为提示） */
async function ffPermissionGranted(): Promise<boolean> {
  const perms = chromeApi()?.permissions;
  if (!perms?.contains) return true;
  try { return await perms.contains({ origins: [FF_ORIGIN_PATTERN] }); } catch { return false; }
}

async function fetchOwnerFf(ownerId: number): Promise<Pick<BazaarOwnerInfo, 'ff' | 'bs' | 'bsHuman' | 'ffNote'>> {
  const empty = { ff: null, bs: null, bsHuman: null };
  if (!(await ffPermissionGranted())) return { ...empty, ffNote: OWNER_FF_NO_PERM };
  try {
    const mainKey = await API.getKey();
    const r = await fetchFfStats([ownerId], mainKey);
    if (r.error) return { ...empty, ffNote: r.error };
    const st = r.stats.get(ownerId);
    if (!st || st.noData) return { ...empty, ffNote: OWNER_FF_NOT_FOUND };
    return { ff: st.fairFight, bs: st.bsEstimate, bsHuman: st.bsHuman, ffNote: '' };
  } catch (e) {
    return { ...empty, ffNote: (e as Error)?.message ?? String(e) };
  }
}

async function loadOwner(ownerId: number): Promise<BazaarOwnerInfo> {
  const json = await API.raw('user', 'profile,personalstats', String(ownerId));
  const profile = parseOwnerProfile(json, ownerId);
  if (!profile) {
    // API.raw 遇 error 体直接抛 ApiError，正常走不到这里的 error 提取；保留作防御（非 ApiError 路径 / 响应畸形）
    const err = (json as { error?: { error?: unknown } } | null)?.error?.error;
    throw new Error(typeof err === 'string' && err ? `Torn API：${err}` : '卖家档案响应无法解析');
  }
  const ff = await fetchOwnerFf(ownerId);
  return { ...profile, ...ff };
}

/** 取卖家档案（60s 缓存，同页多次切店/多标签页复用）；FF 不可用时降级为 ffNote，不阻断档案展示 */
export async function evaluateBazaarOwner(ownerId: number): Promise<BazaarOwnerResponse> {
  if (!Number.isInteger(ownerId) || ownerId <= 0) return { error: '无效的卖家 UID' };
  try {
    const hit = await ownerCache.getOrLoad(String(ownerId), () => loadOwner(ownerId));
    return { info: hit.value };
  } catch (e) {
    return { error: (e as Error)?.message ?? String(e) };
  }
}

