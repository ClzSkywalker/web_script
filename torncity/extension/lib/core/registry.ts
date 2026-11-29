// 公司类型注册表 + 岗位数据归一化/合并（纯函数，Node 可测）
import mining from '../company/types/38-mining';
import type { CompanyAdapter, PositionDef, SpecialAbility, Stat } from '../company/types/adapter';

/** 全部支持的公司适配器在此注册；新增公司 = 新增 types/NN-xxx.ts 并在此 register */
export const Registry = {
  _adapters: new Map<number, CompanyAdapter>(),

  register(adapter: CompanyAdapter) { this._adapters.set(Number(adapter.typeId), adapter); },

  get(typeId: number | string): CompanyAdapter | null {
    return this._adapters.get(Number(typeId)) || null;
  },

  has(typeId: number | string): boolean { return this._adapters.has(Number(typeId)); },

  list(): CompanyAdapter[] { return [...this._adapters.values()]; },
};

Registry.register(mining);

/** 特效岗位关键词（API special_ability 文本 → 规范名） */
export function matchSpecial(text: unknown): SpecialAbility | null {
  const t = String(text || '');
  if (/cleaner/i.test(t)) return 'Cleaner';
  if (/manager/i.test(t)) return 'Manager';
  if (/secretary/i.test(t)) return 'Secretary';
  if (/marketer|advertis/i.test(t)) return 'Marketer';
  if (/trainer|train/i.test(t)) return 'Trainer';
  return null;
}

/** torn/companies 的 positions 原始条目（v1 官方字段） */
export interface ApiPositionRaw {
  man_required?: number;
  int_required?: number;
  end_required?: number;
  man_gain?: number;
  int_gain?: number;
  end_gain?: number;
  special_ability?: string;
}

const REQ_MAP: Record<string, Stat> = { man_required: 'MAN', int_required: 'INT', end_required: 'END' };
const GAIN_MAP: Record<string, Stat> = { man_gain: 'MAN', int_gain: 'INT', end_gain: 'END' };

/** torn/companies 的 positions 对象 → 统一结构 */
export function normalizePositions(
  apiPositions: Record<string, ApiPositionRaw> | null | undefined,
  startIndex = 0,
): Record<string, PositionDef> {
  const out: Record<string, PositionDef> = {};
  let order = startIndex;
  for (const [name, p] of Object.entries(apiPositions || {})) {
    const raw = p as Record<string, unknown>;
    const reqs = Object.entries(REQ_MAP)
      .map(([k, stat]) => ({ stat, req: Number(raw[k]) || 0 }))
      .filter((r) => r.req > 0)
      .sort((a, b) => b.req - a.req);
    const gain: Partial<Record<Stat, number>> = {};
    for (const [k, stat] of Object.entries(GAIN_MAP)) {
      const v = Number(raw[k]) || 0;
      if (v > 0) gain[stat] = v;
    }
    out[name] = {
      name,
      primary: reqs[0]?.stat || null,
      req: reqs[0]?.req || 0,
      secondary: reqs[1]?.stat || null,
      req2: reqs[1]?.req || 0,
      gain,
      special: matchSpecial(p.special_ability),
      order: order++,
    };
  }
  return out;
}

/** 兜底表（适配器）与 API 归一化结果合并：API 值优先，缺失字段回退兜底表 */
export function mergePositions(
  adapter: CompanyAdapter | null | undefined,
  apiMap: Record<string, PositionDef> | null,
): Record<string, PositionDef> {
  const fb = adapter?.positionsFallback || {};
  const names = [...new Set([...Object.keys(apiMap || {}), ...Object.keys(fb)])];
  const out: Record<string, PositionDef> = {};
  for (const name of names) {
    const a = (apiMap?.[name] || {}) as Partial<PositionDef>;
    const b = (fb[name] || {}) as Partial<PositionDef>;
    out[name] = {
      name,
      primary: a.primary ?? b.primary ?? null,
      req: a.req ?? b.req ?? 0,
      secondary: a.secondary ?? b.secondary ?? null,
      req2: a.req2 ?? b.req2 ?? 0,
      gain: Object.keys(a.gain || {}).length ? a.gain! : (b.gain || {}),
      special: a.special ?? b.special ?? null,
      order: a.order ?? b.order ?? 999,
    };
  }
  return out;
}

/** 硬编制岗位集合：适配器声明 ∩ 实际存在（且带对应特效）的岗位 */
export function resolveHardPositions(
  adapter: CompanyAdapter | null | undefined,
  positions: Record<string, PositionDef>,
): Set<string> {
  const hard = new Set(adapter?.hardPositions || []);
  const set = new Set<string>();
  for (const [name, p] of Object.entries(positions)) {
    if (p.special && (hard.has(name) || hard.has(p.special))) set.add(name);
  }
  return set;
}
