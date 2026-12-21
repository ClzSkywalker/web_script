// 扫货域 · 回收国家白名单（纯函数，Node 可测）—— 需求 D23
//
// 语义（用户 2026-12-19 拍板 · 场景 A「多国择优」）：
//   · 白名单 = 用户打算去卖的国家集合；它同时决定两件事：
//       ① 准入：只有白名单内至少一国能回收的物品才进入配置 A 的扫描（其余静默跳过，不浪费请求）；
//       ② 基准：配置 A 卖出基准 = 白名单内最高回收价；同价优先 Torn（省一趟飞行）。
//   · 白名单为空 = 不启用国家维度（退化为「只认主城 Torn 价」，与 v0.17 行为等价）。
//   · 只作用于配置 A（官方回收口径）；配置 B（市场口径）不读本模块。
//
// 数据来源：白名单只用「国家 → 该国最高回收价」的矩阵（由 app 层从价格池 sellShops 或 catalog 派生），
// 本模块不碰价格池 / catalog，纯算——守住 docs/weavr/价格体系-分层规范.md 的「回收价只认官方 shops」铁律。

/** 某物品在某一国的最高回收价（该国分店收购价的最大值） */
export interface CountrySell {
  country: string;
  sell: number;
}

/** 物品 → 各国最高回收价（含 Torn；无店收购的国家不出现）。SellBasis 是每拍算出的内存态，不落库 */
export type SellBasis = ReadonlyMap<number, readonly CountrySell[]>;

/** 默认白名单：只认主城（与 v0.17 行为完全等价） */
export const DEFAULT_RECOVERY_COUNTRIES: readonly string[] = ['Torn'];

/**
 * 基准矩阵是否含任何有效数据。用于判断数据源是否**真的可用**：
 * 空表（如裸环境里 catalog 加载成空壳）绝不能当成「所有物品都不可回收」去误杀全部 A 物品，
 * 而应退回旧口径。有任意一条国家价即视为可信。
 */
export function basisHasData(basis: SellBasis | null | undefined): boolean {
  if (!basis) return false;
  for (const rows of basis.values()) if (rows.length) return true;
  return false;
}

/** 生效白名单：空 / 未配置 → ['Torn']（绝不能把「空」解释成「什么都不扫」） */
export function effectiveCountries(whitelist: readonly string[] | undefined | null): readonly string[] {
  return whitelist && whitelist.length ? whitelist : DEFAULT_RECOVERY_COUNTRIES;
}

/** 供 buildBasis 消费的分店行最简形态（catalog RawItemShop / 价格池 PoolSellShop 都满足） */
export interface ShopSellLike {
  country: string | null;
  sell: number | null;
}

/**
 * 由「物品 ID 列表 + 取分店函数」构建基准矩阵：每物品按国家取最高收购价（只看 sell > 0）。
 * 同一个聚合给两侧共用（catalog 兜底 / 价格池新鲜源），避免两处实现口径漂移。
 */
export function buildBasis(ids: readonly number[], getShops: (id: number) => readonly ShopSellLike[]): SellBasis {
  const out = new Map<number, CountrySell[]>();
  for (const id of ids) {
    const byCountry: Record<string, number> = {};
    for (const s of getShops(id)) {
      if (!s.country || s.sell == null || !(s.sell > 0)) continue;
      const cur = byCountry[s.country] ?? 0;
      if (s.sell > cur) byCountry[s.country] = s.sell;
    }
    out.set(id, Object.entries(byCountry).map(([country, sell]) => ({ country, sell })));
  }
  return out;
}

/**
 * 基准：白名单内最高回收价，同价优先 Torn。白名单为空按 ['Torn']。
 * 返回 null = 白名单内没有任何一国回收该物品（= 配置 A 准入不通过，基准待补）。
 */
export function basisIn(
  basis: SellBasis | null | undefined,
  itemId: number,
  whitelist: readonly string[] | undefined,
): { value: number; country: string } | null {
  if (!basis) return null;
  const rows = basis.get(itemId);
  if (!rows || !rows.length) return null;
  const want = new Set(effectiveCountries(whitelist));
  let best: CountrySell | null = null;
  for (const r of rows) {
    if (!want.has(r.country) || !(r.sell > 0)) continue;
    const better = !best || r.sell > best.sell
      || (r.sell === best.sell && r.country === 'Torn' && best.country !== 'Torn');
    if (better) best = r;
  }
  return best ? { value: best.sell, country: best.country } : null;
}

/** 准入：该物品在白名单内是否至少一国可回收 */
export function sellableIn(
  basis: SellBasis | null | undefined,
  itemId: number,
  whitelist: readonly string[] | undefined,
): boolean {
  return basisIn(basis, itemId, whitelist) != null;
}
