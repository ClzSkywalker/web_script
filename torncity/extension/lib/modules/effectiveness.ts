// 效能模型（纯函数，Node 可测）—— 与旧 js/modules/effectiveness.js 逐行为等价
// 官方公式（Wiki Company，Chedburn 确认版）：
//   effStat = FLOOR( MIN(45, 45/req × stat) + MAX(0, 5 × log2(stat/req)) )
// 恰好达标 = 主 45 + 副 45 = 90
import { CONFIG } from '../core/config';
import type { PositionDef, Stat } from '../company/types/adapter';

/** 员工三维属性（允许缺维：API 偶发缺字段，按 0 计） */
export type Stats = Partial<Record<Stat, number>>;

/** 单属性效能贡献（+1e-9 抵消浮点噪声：恰好达标时 (45/req)*stat 可能算出 44.999...） */
export function effStat(stat: unknown, req: unknown): number {
  const q = Number(req) || 0;
  if (!q) return 0;
  const s = Math.max(0, Number(stat) || 0);
  const linear = Math.min(45, (45 / q) * s);
  const bonus = Math.max(0, 5 * Math.log2(s / q));
  return Math.floor(linear + bonus + 1e-9);
}

/** 拟合比：主/副 stat/req 中较小者（无副属性时仅主） */
export function fitRatio(stats: Stats, pos: PositionDef): number | null {
  const ratios: number[] = [];
  if (pos.primary && pos.req > 0) ratios.push((stats[pos.primary] || 0) / pos.req);
  if (pos.secondary && pos.req2 > 0) ratios.push((stats[pos.secondary] || 0) / pos.req2);
  return ratios.length ? Math.min(...ratios) : null;
}

export interface Grade {
  key: 'na' | 'over' | 'exc' | 'good' | 'suf' | 'bad';
  label: string;
  /** 对应 badge CSS 类（视图耦合点，规范允许） */
  cls: string;
}

/** 拟合分档 */
export function grade(ratio: number | null | undefined): Grade {
  if (ratio == null) return { key: 'na', label: '—', cls: 'b-gray' };
  if (ratio >= CONFIG.RATIO_OVERQUALIFIED) return { key: 'over', label: '浪费', cls: 'b-purple' };
  if (ratio >= CONFIG.RATIO_EXCELLENT) return { key: 'exc', label: '优秀', cls: 'b-blue' };
  if (ratio >= CONFIG.RATIO_GOOD) return { key: 'good', label: '良好', cls: 'b-green' };
  if (ratio >= CONFIG.RATIO_SUFFICIENT) return { key: 'suf', label: '达标', cls: 'b-yellow' };
  return { key: 'bad', label: '不足', cls: 'b-red' };
}

/** 冰蛙宝鉴“估”公式：主/副各 FLOOR(MIN(45, 45/req×stat×mul)) + FLOOR(MAX(0, 5×log2(mul×stat/req))) */
export function predict(stats: Stats, pos: PositionDef, mul: number = CONFIG.BUS2110_MULT): number {
  const one = (stat: unknown, req: unknown): number => {
    const q = Number(req) || 0;
    if (!q) return 0;
    const s = Math.max(0, Number(stat) || 0);
    return Math.floor(Math.min(45, (45 / q) * s * mul)) + Math.floor(Math.max(0, 5 * Math.log2((mul * s) / q)));
  };
  return one(pos.primary ? stats[pos.primary] : undefined, pos.req)
    + one(pos.secondary ? stats[pos.secondary] : undefined, pos.req2);
}

/** 冰蛙宝鉴“参”：0.67×主拟合 + 0.33×副拟合，超出需求部分按 0.5 计权；返回 0~n（1 = 恰好达标） */
export function compositeFit(stats: Stats, pos: PositionDef): number {
  const s = (stat: unknown, req: unknown): number => {
    const q = Number(req) || 0;
    if (!q) return 1;
    const r = (Number(stat) || 0) / q;
    return r <= 1 ? r : 1 + (r - 1) * 0.5;
  };
  const p = s(pos.primary ? stats[pos.primary] : undefined, pos.req);
  const sec = pos.secondary && pos.req2 ? s(stats[pos.secondary], pos.req2) : p;
  return 0.67 * p + 0.33 * sec;
}

/** 单次训练（+50 主 / +25 副）后的 working_stats 增量 */
export function trainGain(stats: Stats, pos: PositionDef, n = 1): number {
  const val = (k: Stat | null) => (k ? (stats[k] || 0) : 0);
  const cur = effStat(val(pos.primary), pos.req) + effStat(val(pos.secondary), pos.req2);
  const after = effStat(val(pos.primary) + CONFIG.TRAIN_PRIMARY_BONUS * n, pos.req)
    + effStat(val(pos.secondary) + CONFIG.TRAIN_SECONDARY_BONUS * n, pos.req2);
  return after - cur;
}

/** 效能分量合计校验：分量和 ≈ total（±1） */
export function checkTotal(comp: Record<string, unknown> | null | undefined) {
  const c = comp || {};
  const keys = ['working_stats', 'settled_in', 'book', 'merits', 'director_education', 'management', 'wrong_gender', 'addiction', 'inactivity'];
  const sum = keys.reduce((s, k) => s + (Number(c[k]) || 0), 0);
  const total = Number(c.total) || 0;
  return { sum, total, diff: total - sum, ok: Math.abs(total - sum) <= 1 };
}
