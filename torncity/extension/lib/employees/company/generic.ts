// 通用公司适配器（由 catalog 39 类生成）—— 纯数据/纯函数，Node 可测
// 背景（需求 §12.9）：v1.0 只注册了矿业（typeId 38），换行业后员工页只有「编制功能仅支持矿业公司」。
// 这里把 catalog 的静态资料翻译成 CompanyAdapter，让 39 个行业共用同一套编制/重排/同行基准链路。
// 岗位一律平等：不生成 hardPositions（需求 §12.5 第 2 步——名额只按头部共识分，不给任何岗位特权）。
import type { CapacityTier, CompanyAdapter, PositionDef, Stat } from './adapter';
import { matchSpecial } from './registry';

/** catalog 的属性三元组（与官方 /torn/companies 同键名：snake_case） */
export interface CatalogStatsLike {
  manual_labor?: number;
  intelligence?: number;
  endurance?: number;
}

/** catalog 岗位的极简投影（本域不 import industry 域，跨域数据由 lib/app 传入） */
export interface CatalogPositionLike {
  name: string;
  description?: string;
  descriptionCN?: string;
  ability?: string;
  required?: CatalogStatsLike;
  dailyGains?: CatalogStatsLike;
}

const STAT_KEY: Record<Stat, keyof CatalogStatsLike> = { MAN: 'manual_labor', INT: 'intelligence', END: 'endurance' };

/** catalog 一类公司的极简投影（IndustryType 结构上可直接传进来） */
export interface CatalogTypeLike {
  id: number;
  name: string;
  nameCN?: string;
  cost: number;
  employees: number;
  positions: CatalogPositionLike[];
}

/** 规模档比例（官方全局机制，需求 §3.7）：7 档 = 默认人数 × 以下比例，向下取整 */
export const SIZE_RATIOS = [1, 1.25, 1.5, 1.75, 2, 2.25, 2.5] as const;

/** 每档升级费 = 启动成本 × 10%（官方 Wiki 三表；矿业实测 4.5b × 10% = 450m） */
export const SIZE_COST_STEP = 0.10;

const round1 = (v: number): number => Math.round(v * 10) / 10;

/**
 * 容量阶梯：floor(默认人数 × 比例)，去重升序。
 * 实测佐证（需求 §12.2-d）：服装店默认 5 → 5/6/7/8/10/11/12（跳过 floor(8.75)=8 与 floor(10)=10 之间的 9），
 * 油井默认 12 → 12/15/18/21/24/27/30（说明容量上限不是 20）。
 */
export function capacityLadderOf(defaultEmployees: number, startupCost: number): CapacityTier[] {
  const out: CapacityTier[] = [];
  const seen = new Set<number>();
  SIZE_RATIOS.forEach((ratio, i) => {
    const employees = Math.floor(defaultEmployees * ratio);
    if (employees <= 0 || seen.has(employees)) return;
    seen.add(employees);
    out.push({ employees, cost: Math.round(startupCost * SIZE_COST_STEP * i) });
  });
  return out;
}

/** catalog 岗位 → PositionDef：主/副属性取需求最高的两维（与 torn/companies 归一化同口径） */
export function toPositionDef(p: CatalogPositionLike, order: number): PositionDef {
  const reqs = (['MAN', 'INT', 'END'] as Stat[])
    .map((stat) => ({ stat, req: Number(p.required?.[STAT_KEY[stat]]) || 0 }))
    .filter((r) => r.req > 0)
    .sort((a, b) => b.req - a.req);
  const gain: Partial<Record<Stat, number>> = {};
  for (const stat of ['MAN', 'INT', 'END'] as Stat[]) {
    const v = Number(p.dailyGains?.[STAT_KEY[stat]]) || 0;
    if (v > 0) gain[stat] = v;
  }
  return {
    name: p.name,
    primary: reqs[0]?.stat ?? null,
    req: reqs[0]?.req ?? 0,
    secondary: reqs[1]?.stat ?? null,
    req2: reqs[1]?.req ?? 0,
    gain,
    special: matchSpecial(p.ability ?? p.name),
    order,
  };
}

/** 一类公司的通用适配器（无手写预设：编制目标由同行基准或用户自定义提供） */
export function genericAdapter(t: CatalogTypeLike): CompanyAdapter {
  const positionsFallback: CompanyAdapter['positionsFallback'] = {};
  const positionNotes: Record<string, string> = {};
  [...t.positions]
    .sort((a, b) => a.name.localeCompare(b.name))
    .forEach((p, order) => {
      const def = toPositionDef(p, order);
      positionsFallback[p.name] = {
        primary: def.primary,
        req: def.req,
        secondary: def.secondary,
        req2: def.req2,
        gain: def.gain,
        special: def.special,
      };
      positionNotes[p.name] = p.descriptionCN || p.description || p.name;
    });
  return {
    typeId: t.id,
    name: t.name,
    nameCN: t.nameCN || t.name,
    capacityLadder: capacityLadderOf(t.employees, t.cost),
    positionsFallback,
    positionNotes,
    staffingDefaultCapacity: t.employees,
  };
}

/** 该类型的岗位名（catalog 顺序） */
export function adapterPositionNames(adapter: CompanyAdapter | null | undefined): string[] {
  return Object.entries(adapter?.positionsFallback ?? {})
    .map(([name, p]) => ({ name, order: p.order ?? 999 }))
    .sort((a, b) => (a.order - b.order) || a.name.localeCompare(b.name))
    .map((p) => p.name);
}

export { round1 };
