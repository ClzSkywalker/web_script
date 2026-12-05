// 分配建议 · 优先岗（需求 §13.6）：两级字典序——优先岗的座位先坐到达标的人，再让 Σ 官方总效能最大
// 夹具约定：total = 裸公式预测、management = 0 ⇒ 跟人走的常数 Kb = 0、残差 d = 0、补效 κ = 0，
//          于是「换岗后的 total」就是裸公式预测值，测试可以用 effStat / fitRatio 另算一遍来对账。
import { describe, it, expect } from 'vitest';
import * as A from '../lib/employees';
import { effStat, fitRatio, mergePositions, mining, type PositionDef, type Stats } from '../lib/employees';
import { must } from './must';

type Row = { id: number; name: string; position: string; stats: Stats; comp: Record<string, unknown> };

/** 裸公式预测（主 + 副），对账用 */
const bare = (stats: Stats, pos: PositionDef | undefined): number | null => (pos
  ? effStat(pos.primary ? stats[pos.primary] : 0, pos.req) + effStat(pos.secondary ? stats[pos.secondary] : 0, pos.req2)
  : null);

const row = (posMap: Record<string, PositionDef>, id: number, name: string, position: string, stats: Stats): Row => {
  const ws = must(bare(stats, posMap[position]));
  return { id, name, position, stats, comp: { working_stats: ws, total: ws, management: 0 } };
};
const byId = (plan: A.PlanResult) => Object.fromEntries(plan.moves.map((m) => [m.id, m]));
const impactText = (plan: A.PlanResult, id: number, flag: string) => byId(plan)[id]?.impacts.find((i) => i.flag === flag)?.text;
const qualified = (r: Row, posMap: Record<string, PositionDef>, pos: string) => (fitRatio(r.stats, posMap[pos]) ?? 0) >= 1;

function permutations<T>(arr: T[]): T[][] {
  if (arr.length <= 1) return [arr];
  return arr.flatMap((x, i) => permutations([...arr.slice(0, i), ...arr.slice(i + 1)]).map((rest) => [x, ...rest]));
}

const miningMap = mergePositions(mining, {});

describe('矿业缩影：管理座（Site Manager）上坐着属性 1% 的人', () => {
  const boss = row(miningMap, 1, 'Boss', 'Sales Executive', { MAN: 0, INT: 97_000, END: 48_750 });   // Sales 92 / Site 90，都达标
  const weak = row(miningMap, 2, 'Weak', 'Site Manager', { MAN: 0, INT: 1_000, END: 48_750 });      // Site 不达标（INT 1%）却值 45 分
  const mill1 = row(miningMap, 3, 'Mill1', 'Mill Operator', { MAN: 75_000, INT: 0, END: 37_500 });  // 90
  const mill2 = row(miningMap, 4, 'Mill2', 'Mill Operator', { MAN: 60_000, INT: 0, END: 30_000 });  // 72
  const rows = [boss, weak, mill1, mill2];
  const staffing = { 'Site Manager': 1, 'Sales Executive': 1, 'Mill Operator': 2 };
  const site = { name: 'Site Manager', tier: 1, rate: 1 };

  it('没有优先岗：只看总效能，弱者留在管理座（1 条都不动），与原口径一致', () => {
    const plain = A.planAllocation({ rows, posMap: miningMap, staffing });
    // 299 = 92 + 45 + 90 + 72；对调是 90 + 46 + … = 298，所以纯总效能不动
    expect(plain.moves).toEqual([]);
    expect(plain.beforeTotal).toBe(299);
    expect(plain.gainTotal).toBe(0);
    expect(plain.priority).toEqual([]);
    expect(plain.priorityCost).toBeNull();
  });

  it('有优先岗：达标的人去坐管理座；弱者让出；代价（−1 点）摆到台面上', () => {
    const plan = A.planAllocation({ rows, posMap: miningMap, staffing, priority: [site] });
    expect(byId(plan)[1].to).toBe('Site Manager');          // Boss：Sales → Site
    expect(byId(plan)[2].to).toBe('Sales Executive');       // Weak：Site → Sales
    expect(byId(plan)[1].priority).toBe(true);
    expect(byId(plan)[2].priority).toBe(true);
    expect(byId(plan)[1].gain).toBe(-2);
    expect(byId(plan)[2].gain).toBe(1);
    expect(impactText(plan, 1, '★')).toContain('优先安排达标者');
    expect(impactText(plan, 1, '↓')).toContain('优先岗保底');        // 个人增益为负也照列，并写明原因
    expect(impactText(plan, 2, '★')).toContain('腾出优先岗');
    expect(byId(plan)[2].impacts.some((i) => i.flag === '↓')).toBe(false);   // 这一条增益为正，不挂 ↓
    expect(plan.priority).toEqual([{ ...site, seats: 1, before: 0, after: 1 }]);
    expect(plan.beforeTotal).toBe(299);
    expect(plan.afterTotal).toBe(298);
    expect(plan.gainTotal).toBe(-1);
    expect(plan.gainTotal).toBe(plan.moves.reduce((s, x) => s + x.gain, 0));   // 表头 = 逐条之和
    expect(plan.priorityCost).toBe(1);
  });

  it('穷举对账：优先岗全部达标，且总效能不低于任何同样达标的排法', () => {
    const plan = A.planAllocation({ rows, posMap: miningMap, staffing, priority: [site] });
    const slots = ['Site Manager', 'Sales Executive', 'Mill Operator', 'Mill Operator'];
    let bestQ = -1;
    let bestTotal = -Infinity;
    for (const perm of permutations(rows)) {
      const q = perm.reduce((s, r, i) => s + (slots[i] === site.name && qualified(r, miningMap, slots[i]) ? 1 : 0), 0);
      const total = perm.reduce((s, r, i) => s + must(bare(r.stats, miningMap[slots[i]])), 0);
      if (q > bestQ) { bestQ = q; bestTotal = total; } else if (q === bestQ) bestTotal = Math.max(bestTotal, total);
    }
    expect(bestQ).toBe(1);
    expect(bestTotal).toBe(298);
    expect(plan.afterTotal).toBe(bestTotal);
  });

  it('优先岗本就达标 → 不动；代价 0', () => {
    const ok = [
      row(miningMap, 1, 'Boss', 'Site Manager', { MAN: 0, INT: 97_000, END: 48_750 }),
      row(miningMap, 2, 'Sales2', 'Sales Executive', { MAN: 0, INT: 90_000, END: 46_000 }),
      mill1, mill2,
    ];
    const plan = A.planAllocation({ rows: ok, posMap: miningMap, staffing, priority: [site] });
    expect(plan.moves).toEqual([]);
    expect(plan.gainTotal).toBe(0);
    expect(plan.priority).toEqual([{ ...site, seats: 1, before: 1, after: 1 }]);
    expect(plan.priorityCost).toBe(0);
  });

  it('人比坑多：超编的人原地不动，不参与优先岗', () => {
    const five = [...rows, row(miningMap, 5, 'Mill3', 'Mill Operator', { MAN: 50_000, INT: 0, END: 25_000 })];
    const plan = A.planAllocation({ rows: five, posMap: miningMap, staffing, priority: [site] });
    expect(plan.moves.map((x) => x.id).sort()).toEqual([1, 2]);
    expect(plan.priority[0]).toMatchObject({ after: 1 });
    expect(plan.vacant).toEqual([]);
  });

  it('岗位表里没有的、编制里没有座位的岗位：优先岗条目自动失效，结果与原口径相同', () => {
    const plain = A.planAllocation({ rows, posMap: miningMap, staffing });
    const plan = A.planAllocation({
      rows, posMap: miningMap, staffing,
      priority: [{ name: 'Ghost', tier: 1, rate: 1 }, { name: 'Secretary', tier: 1, rate: 1 }],
    });
    expect(plan).toEqual(plain);
    expect(plan.priority).toEqual([]);
    expect(plan.priorityCost).toBeNull();
  });
});

describe('人不够时按岗位优先级（自定义岗位）', () => {
  /** Alpha 要 INT+END，Beta 要 MAN+END：擅长 Alpha 的人天生不擅长 Beta */
  const posMap: Record<string, PositionDef> = {
    Alpha: { name: 'Alpha', primary: 'INT', req: 100, secondary: 'END', req2: 50, gain: {}, special: null, order: 1 },
    Beta: { name: 'Beta', primary: 'MAN', req: 60, secondary: 'END', req2: 30, gain: {}, special: null, order: 2 },
    Filler: { name: 'Filler', primary: 'MAN', req: 50, secondary: null, req2: 0, gain: {}, special: null, order: 3 },
  };
  const ace = row(posMap, 1, 'Ace', 'Beta', { MAN: 100, INT: 100, END: 50 });          // 两个岗位唯一达标的人：Beta 96 / Alpha 90
  const o1 = row(posMap, 2, 'O1', 'Filler', { MAN: 0, INT: 99, END: 49 });            // Alpha 差 1%：88 分但不达标；Beta 48
  const o2 = row(posMap, 3, 'O2', 'Filler', { MAN: 0, INT: 99, END: 49 });
  const f1 = row(posMap, 4, 'F1', 'Filler', { MAN: 100, INT: 0, END: 0 });            // Filler 50 / Beta 48
  const rows = [ace, o1, o2, f1];
  const staffing = { Alpha: 1, Beta: 2, Filler: 1 };

  it('只看总效能：Ace 留在 Beta（282），Alpha 给差 1% 的人', () => {
    const plain = A.planAllocation({ rows, posMap, staffing });
    expect(byId(plain)[1]).toBeUndefined();
    expect(plain.beforeTotal).toBe(146);                 // 现岗实测：96 + 0 + 0 + 50
    expect(plain.afterTotal).toBe(282);                  // 88 + 96 + 48 + 50
  });

  it('Alpha 优先级更高：达标的人先去 Alpha（达标数并列 1:1 时按优先级），让出的 46 点如实报出', () => {
    const plan = A.planAllocation({
      rows, posMap, staffing,
      priority: [{ name: 'Alpha', tier: 1, rate: 1 }, { name: 'Beta', tier: 2, rate: 0.9 }],
    });
    expect(byId(plan)[1].to).toBe('Alpha');
    expect(byId(plan)[1].gain).toBe(-6);
    expect(plan.priority).toEqual([
      { name: 'Alpha', tier: 1, rate: 1, seats: 1, before: 0, after: 1 },
      { name: 'Beta', tier: 2, rate: 0.9, seats: 2, before: 1, after: 0 },
    ]);
    expect(plan.afterTotal).toBe(236);                   // 90 + 48 + 48 + 50
    expect(plan.gainTotal).toBe(90);                     // 相对现岗实测 146
    expect(plan.priorityCost).toBe(46);                  // 相对纯总效能最优 282
    expect(plan.priorityCost).toBe(282 - plan.afterTotal);
    expect(impactText(plan, 2, '★')).toContain('没有足够的达标者');
  });

  it('两个岗位同档：达标数并列就回到看总效能，Ace 留在 Beta，代价 0', () => {
    const plan = A.planAllocation({
      rows, posMap, staffing,
      priority: [{ name: 'Alpha', tier: 1, rate: 1 }, { name: 'Beta', tier: 1, rate: 0.9 }],
    });
    expect(byId(plan)[1]).toBeUndefined();
    expect(plan.priority.map((p) => [p.name, p.after])).toEqual([['Alpha', 0], ['Beta', 1]]);
    expect(plan.priorityCost).toBe(0);
  });

  it('同一个人在两个优先岗之间：高档优先于低档，反过来排则结论相反', () => {
    const reversed = A.planAllocation({
      rows, posMap, staffing,
      priority: [{ name: 'Beta', tier: 1, rate: 1 }, { name: 'Alpha', tier: 2, rate: 0.5 }],
    });
    expect(byId(reversed)[1]).toBeUndefined();       // Beta 先满足 → Ace 原地不动
    expect(reversed.priority.map((p) => [p.name, p.after])).toEqual([['Beta', 1], ['Alpha', 0]]);
  });
});
