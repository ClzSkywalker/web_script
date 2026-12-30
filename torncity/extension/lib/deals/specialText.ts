// 扫货域 · 特殊价值过滤规则文案（纯函数，Node 可测）。
// 通知（poller）与扫货页 / bazaar 侧栏（stores/deals、bazaarAssist）共用单一实现，防两处文案口径漂移（2026-12-30 检视 🟡）。
import { regionZh } from '../catalog/regions';
import { fmtMoney } from './threshold';

export interface SpecialRuleLike {
  mode: 'priceBelow' | 'discountVsBase';
  value: number;
}

export interface SpecialTextCtx {
  /** 回收价基准（全地点最高回收价含 vendor）；null / undefined = 待补 */
  base?: number | null;
  /** 基准所在国家（官方国家名，如 'United Kingdom'） */
  country?: string | null;
  /** 基准所在店名 */
  shop?: string | null;
}

/** 特殊规则描述：
 *  · priceBelow → `价格 < $7,000`
 *  · discountVsBase → `比回收价基准 $825,000（英国 · Black Market）低 ≥ $40,000`（基准缺失 → `比基准低 ≥ $40,000（基准待补）`） */
export function specialRuleText(special: SpecialRuleLike | null | undefined, ctx?: SpecialTextCtx): string {
  if (!special) return '';
  if (special.mode === 'priceBelow') return `价格 < ${fmtMoney(special.value)}`;
  const b = ctx?.base;
  if (b == null) return `比基准低 ≥ ${fmtMoney(special.value)}（基准待补）`;
  const place = ctx?.country ? `${regionZh(ctx.country)}${ctx.shop ? ` · ${ctx.shop}` : ''}` : '';
  return `比回收价基准 ${fmtMoney(b)}${place ? `（${place}）` : ''} 低 ≥ ${fmtMoney(special.value)}`;
}
