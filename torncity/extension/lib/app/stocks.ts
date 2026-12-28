// 股票应用层 · 跨域编排（技术文档 §5）：把物品价格池（itemprices）+ 点数单价（economy）+ 固定信息表（catalog）
// 组装成股票域纯函数需要的 PriceResolver / Pricing。业务公式一律在 lib/stocks 里，这里只做 IO 取数与口径适配。
import { getCatalog } from '../catalog';
import { apiErrorText } from '../core/errors';
import { getPointsUnitPrice } from '../economy/items';
import { getPricePool } from '../itemprices/pool';
import type { PricePool } from '../itemprices/model';
import type { PriceResolver } from '../stocks';

/**
 * 物品名 → 单价（官方估值 market 优先、回收价 recycle 兜底；查不到 → null）。
 * 不做折价：itemDiscountPct 在 lib/stocks/valuation 的 perPeriodValue 里统一乘一次（避免双重折价）。
 * 目录未装载时返回的 resolver 恒为 null（catalog 装载后由调用方按 catalogVersion 重建）。
 */
export function buildResolver(pool: PricePool | null): PriceResolver {
  const index = new Map<string, number>();
  for (const it of getCatalog()?.allItems() ?? []) index.set(it.name.trim().toLowerCase(), it.id);
  const rows = pool?.rows ?? {};
  return {
    itemValue(name: string): number | null {
      if (!name) return null;
      const id = index.get(name.trim().toLowerCase());
      if (id == null) return null;
      const row = rows[String(id)];
      if (!row) return null;
      if (row.market != null && row.market > 0) return row.market;
      if (row.recycle != null && row.recycle > 0) return row.recycle;
      return null;
    },
  };
}

export interface PricingInputs {
  pool: PricePool | null;
  pointsUnit: number | null;
  poolFresh: boolean;
  /** 价格池 / 点数价读取失败原因（null = 正常）。失败原因要能传到 UI，不能被 catch(() => null) 吞掉。 */
  err: string | null;
}

/** 取物品价格池（6h 缓存）与点数单价（1h 缓存）；失败按 null 返回并在 err 里带上原因（页面降级为「需估值」） */
export async function loadPricing(): Promise<PricingInputs> {
  const [poolRes, pointsRes] = await Promise.all([
    getPricePool().then((r) => ({ ok: true as const, r })).catch((e) => ({ ok: false as const, e })),
    getPointsUnitPrice().then((v) => ({ ok: true as const, v })).catch((e) => ({ ok: false as const, e })),
  ]);
  const errs: string[] = [];
  if (!poolRes.ok) errs.push('价格池：' + apiErrorText(poolRes.e));
  if (!pointsRes.ok) errs.push('点数单价：' + apiErrorText(pointsRes.e));
  return {
    pool: poolRes.ok ? poolRes.r.pool ?? null : null,
    pointsUnit: pointsRes.ok ? pointsRes.v : null,
    poolFresh: poolRes.ok ? poolRes.r.fresh ?? false : false,
    err: errs.length ? errs.join('；') : null,
  };
}
