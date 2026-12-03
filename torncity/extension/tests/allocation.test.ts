// 匈牙利算法 + planAllocation + resolveStaffing（移植自旧 tests/run-tests.js，断言逐条等价）
import { describe, it, expect } from 'vitest';
import * as A from '../lib/employees';
import { mining as adapter, mergePositions } from '../lib/employees';
import { must } from './must';


const posMapM2 = mergePositions(adapter, {});

function mkRow(
  id: number, name: string, position: string,
  stats: Record<string, number>,
  opts: { recruit?: boolean; ws?: number | null; total?: number } = {},
) {
  return {
    id, name, position, stats,
    recruit: !!opts.recruit,
    comp: { working_stats: opts.ws ?? null, total: opts.total ?? 100 },
  };
}

describe('匈牙利算法', () => {
  it('hungarianMax：3×3 对角最优', () => {
    const v = [
      [9, 1, 0],
      [0, 9, 1],
      [1, 0, 9],
    ];
    const { assign, total } = A.hungarianMax(v);
    expect(assign).toEqual([0, 1, 2]);
    expect(total).toBe(27);
  });

  it('hungarianMax：矩形 2×3，全局最优需让行', () => {
    const v = [
      [8, 12, 0],
      [8, 2, 0],
    ];
    const { assign, total } = A.hungarianMax(v);
    expect(assign).toEqual([1, 0]);
    expect(total).toBe(20);
  });

  it('hungarianMax：虚槽（价值 0 列）让弱者让位，实槽价值不被侵蚀', () => {
    const v = [
      [90, 10, 0, 0],
      [5, 80, 0, 0],
      [1, 1, 0, 0],
      [0, 2, 0, 0],
    ];
    const { assign, total } = A.hungarianMax(v);
    expect(assign[0]).toBe(0);
    expect(assign[1]).toBe(1);
    expect(total).toBe(170);   // 90 + 80，其余两行落虚槽
  });

  it('hungarian：n > m 抛错（调用方必须补列）', () => {
    expect(() => A.hungarian([[1, 2], [3, 4], [5, 6]])).toThrow(/行数/);
  });
});

describe('planAllocation 内部重排', () => {
  it('基本换岗：两人互换岗位，总效能同增', () => {
    const rows = [
      mkRow(1, 'Boss', 'Site Manager', { MAN: 0, INT: 97000, END: 48750 }, { ws: 90 }),
      mkRow(2, 'A', 'Mill Operator', { MAN: 0, INT: 83000, END: 41500 }, { ws: 45, total: 105 }),  // 完美 SE
      mkRow(3, 'B', 'Sales Executive', { MAN: 75000, INT: 0, END: 37500 }, { ws: 45, total: 110 }), // 完美 Mill
    ];
    const staffing = { 'Site Manager': 1, 'Mill Operator': 1, 'Sales Executive': 1 };
    const plan = A.planAllocation({ rows, posMap: posMapM2, staffing });
    expect(plan.moves.length).toBe(2);
    const byId = Object.fromEntries(plan.moves.map((m) => [m.id, m]));
    expect(byId[2].to).toBe('Sales Executive');
    expect(byId[3].to).toBe('Mill Operator');
    expect(byId[2].gain).toBe(45);            // 90 − 45（官方口径：A 裸公式贴合实测，零残差）
    expect(byId[3].gain).toBe(47);            // B 官方实测 45 检出 BUS2110 1.2× 口径 → MO 预测 92（+47）
    expect(plan.gainTotal).toBe(92);
  });

  it('方案达成编制：员工数 = 编制数时方案填满所有岗位 → 无空缺、不擅自报空缺', () => {
    const rows = [
      mkRow(1, 'Boss', 'Site Manager', { INT: 97000, END: 48750 }, { ws: 90 }),
      mkRow(2, 'M1', 'Mill Operator', { MAN: 75000, END: 37500 }, { ws: 90 }),
      mkRow(3, 'M2', 'Mill Operator', { MAN: 60000, END: 30000 }, { ws: 70 }),
      mkRow(4, 'M3', 'Mill Operator', { MAN: 40000, END: 20000 }, { ws: 40 }),
      mkRow(5, 'M4', 'Mill Operator', { MAN: 20000, END: 10000 }, { ws: 15 }),
      mkRow(6, 'M5', 'Mill Operator', { MAN: 5000, END: 2500 }, { ws: 3 }),
    ];
    const staffing = { 'Site Manager': 1, 'Secretary': 2, 'Mill Operator': 2, 'Sales Executive': 1 };
    const plan = A.planAllocation({ rows, posMap: posMapM2, staffing });
    expect(plan.moves.length, '应产生向编制目标调整的建议').toBeGreaterThan(0);
    expect(plan.vacant, '员工数 = 编制数，方案执行后应无空缺').toEqual([]);
    expect(plan.warnings.some((w) => /Secretary 空缺/.test(w.text)), '不得擅自报 Secretary 空缺').toBe(false);
    // 建议执行后各岗位 = 编制目标
    const after: Record<string, number> = { 'Site Manager': 1, 'Mill Operator': 5, 'Secretary': 0, 'Sales Executive': 0 };
    for (const m of plan.moves) { after[m.from]--; after[m.to]++; }
    expect(after['Mill Operator']).toBe(2);
    expect(after['Secretary']).toBe(2);
    expect(after['Sales Executive']).toBe(1);
  });

  it('方案级过滤：不存在更优排列 → moves 为空（不做单条拆分丢弃）', () => {
    const rows = [
      mkRow(1, 'Boss', 'Site Manager', { INT: 97000, END: 48750 }, { ws: 90 }),
      mkRow(2, 'A', 'Mill Operator', { MAN: 75000, END: 37500 }, { ws: 90 }),
      mkRow(3, 'B', 'Sales Executive', { INT: 83000, END: 41500 }, { ws: 90 }),
    ];
    const staffing = { 'Site Manager': 1, 'Mill Operator': 1, 'Sales Executive': 1 };
    const plan = A.planAllocation({ rows, posMap: posMapM2, staffing });
    expect(plan.moves).toEqual([]);
  });

  it('官方总效能口径：非属性分量跟人走，totalFrom/totalTo = 官方 total 口径', () => {
    const rows = [
      mkRow(1, 'Boss', 'Site Manager', { INT: 97000, END: 48750 }, { ws: 90, total: 144 }),  // K=54
      mkRow(2, 'P', 'Mill Operator', { MAN: 0, INT: 83000, END: 41500 }, { ws: 45, total: 115 }),   // K=70，完美 SE
      mkRow(3, 'Q', 'Sales Executive', { MAN: 75000, INT: 0, END: 37500 }, { ws: 45, total: 108 }), // K=63，完美 Mill
    ];
    const staffing = { 'Site Manager': 1, 'Mill Operator': 1, 'Sales Executive': 1 };
    const plan = A.planAllocation({ rows, posMap: posMapM2, staffing });
    const m2 = plan.moves.find((m) => m.id === 2);
    expect(m2 && m2.to === 'Sales Executive').toBe(true);
    expect(must(m2).totalFrom).toBe(115);           // 官方 total 原值
    expect(must(m2).totalTo).toBe(160);             // wsTo(90) + K(70)
    expect(must(m2).gain).toBe(45);                 // = totalTo − totalFrom = ws 变化
    const m3 = plan.moves.find((m) => m.id === 3);
    expect(must(m3).totalFrom === 108 && must(m3).totalTo === 155).toBe(true);   // wsTo 92（Q 实测 45 检出 1.2× 口径）+ K(63)
    expect(plan.gainTotal).toBe(92);          // Σ 官方总效能增益
  });

  it('calibrateRow：官方 = 裸公式 → 裸口径、零残差', () => {
    const r = mkRow(1, 'A', 'Mill Operator', { MAN: 75_000, END: 37_500 }, { ws: 90 });
    expect(A.calibrateRow(r, posMapM2)).toEqual({ mult: 1, delta: 0 });
  });

  it('calibrateRow：官方 = BUS2110 1.2× 口径（属性压线）→ 1.2×、零残差', () => {
    const r = mkRow(1, 'A', 'Production Foreman', { MAN: 33_000, END: 70_000 }, { ws: 90 });
    const c = A.calibrateRow(r, posMapM2);
    expect(c).toEqual({ mult: 1.2, delta: 0 });
    expect(A.calibratedPred(r.stats, posMapM2['Production Foreman'], c)).toBe(90);
  });

  it('calibrateRow：官方与两口径都不符 → 取更近者 + 残差锚定当前岗位', () => {
    const r = mkRow(1, 'A', 'Mill Operator', { MAN: 37_500, END: 18_750 }, { ws: 13 });
    const c = A.calibrateRow(r, posMapM2);            // base 44 / 1.2× 52 → 取 base，残差 13 − 44 = −31
    expect(c.mult).toBe(1);
    expect(c.delta).toBe(-31);
    expect(A.calibratedPred(r.stats, posMapM2['Mill Operator'], c)).toBe(13);
  });

  it('calibrateRow：官方缺失 / 未知岗位 / 官方 ≤0 → 不校准', () => {
    const r1 = mkRow(1, 'A', 'Mill Operator', { MAN: 1, END: 1 }, { ws: null });
    expect(A.calibrateRow(r1, posMapM2)).toEqual({ mult: 1, delta: 0 });
    const r2 = mkRow(2, 'B', '???', { MAN: 1, END: 1 }, { ws: 50 });
    expect(A.calibrateRow(r2, posMapM2)).toEqual({ mult: 1, delta: 0 });
    const r3 = mkRow(3, 'C', 'Mill Operator', { MAN: 75_000, END: 37_500 }, { ws: 0 });
    expect(A.calibrateRow(r3, posMapM2)).toEqual({ mult: 1, delta: 0 });
  });

  it('回归（用户实测 2026-11-28）：官方口径锚定后，压线员工不再被误换岗', () => {
    const rows = [
      mkRow(1, 'xGoatyx', 'Production Foreman', { MAN: 45_000, INT: 0, END: 50_000 }, { ws: 81, total: 86 }),
      mkRow(2, 'microplastic', 'Mill Operator', { MAN: 90_000, INT: 0, END: 45_000 }, { ws: 94, total: 100 }),
    ];
    const staffing = { 'Production Foreman': 1, 'Mill Operator': 2 };
    const plan = A.planAllocation({ rows, posMap: posMapM2, staffing });
    expect(plan.moves, '两人在各自岗位已是官方口径最优，不得产生任何换岗建议').toEqual([]);
    // 锚定不变式：当前岗位预测 = 官方实测（指派决策与界面显示同一口径）
    for (const r of rows) {
      const c = A.calibrateRow(r, posMapM2);
      expect(A.calibratedPred(r.stats, posMapM2[r.position], c)).toBe(r.comp.working_stats);
    }
  });

  it('锚定后负收益换岗消失：等值平局折向留守（不产生 0 增益扰动建议）', () => {
    const rows = [
      mkRow(1, 'Boss', 'Site Manager', { INT: 97_000, END: 48_750 }, { ws: 90 }),
      mkRow(2, 'A', 'Mill Operator', { MAN: 75_000, END: 37_500 }, { ws: 90 }),
      mkRow(3, 'B', 'Mill Operator', { MAN: 1_000, INT: 1_000, END: 1_000 }, { ws: 5, total: 10 }),
    ];
    const staffing = { 'Site Manager': 1, 'Mine Engineer': 1, 'Mill Operator': 2 };
    const plan = A.planAllocation({ rows, posMap: posMapM2, staffing });
    // 没有硬编制后，现任者也可以被更优的人顶掉——这里只锁住「不许出现 0/负增益的扰动建议」
    expect(plan.moves.every((m) => m.gain > 0),
      `不得产生 0/负增益扰动建议：${JSON.stringify(plan.moves.map((m) => [m.id, m.gain]))}`).toBe(true);
  });

  it('纯效能目标：无权重假设，全局最优即 Σ 工作属性效能最大', () => {
    const rows = [
      mkRow(1, 'A', 'Mill Operator', { MAN: 78000, INT: 83000, END: 37500 }, { ws: 92 }),
      mkRow(2, 'B', 'Sales Executive', { MAN: 0, INT: 50000, END: 20000 }, { ws: 13 }),
    ];
    const staffing = { 'Mill Operator': 1, 'Sales Executive': 1 };
    const plan = A.planAllocation({ rows, posMap: posMapM2, staffing });
    expect(plan.moves).toEqual([]);
  });

  it('第 1 层：安定期新人永不移动；特效岗现任者不再被锁（可以被人顶掉）', () => {
    const rows = [
      mkRow(1, 'Boss', 'Site Manager', { MAN: 0, INT: 10_000, END: 10_000 }, { ws: 5 }),      // 属性很差，但不再被「硬编制」保住
      mkRow(2, 'Rookie', 'Mill Operator', { MAN: 0, INT: 83000, END: 41500 }, { ws: 0, recruit: true }),
      mkRow(3, 'Pro', 'Mill Operator', { MAN: 0, INT: 97_000, END: 48_750 }, { ws: 45 }),     // 更配 Site Manager
    ];
    const staffing = { 'Site Manager': 1, 'Mill Operator': 2 };
    const plan = A.planAllocation({ rows, posMap: posMapM2, staffing });
    expect(plan.moves.find((m) => m.id === 2), '安定期新人不得出现在变更中').toBeUndefined();
    expect(plan.locked.some((l) => l.id === 2 && /安定期/.test(l.reason))).toBe(true);
    expect(plan.moves.some((m) => m.id === 3 && m.to === 'Site Manager'), '特效岗名额按共识分，谁更配谁上').toBe(true);
  });

  it('影响标注 ⚠：挤出效应下换入低拟合岗位 → 全局最优换挡提示', () => {
    const rows = [
      mkRow(1, 'A', 'Mill Operator', { MAN: 5000, INT: 83000, END: 41500 }, { ws: 53, total: 110 }), // Mill 54 / SE 90×1.2=108
      mkRow(2, 'B', 'Mill Operator', { MAN: 75000, INT: 0, END: 37500 }, { ws: 90, total: 100 }),   // Mill 90（占 Mill 坑）
      mkRow(3, 'C', 'Mill Operator', { MAN: 45000, INT: 18300, END: 25000 }, { ws: 36, total: 105 }), // Mill 57 / SE 36×1.2=43.2
    ];
    const staffing = { 'Site Manager': 1, 'Mill Operator': 1, 'Sales Executive': 2 };
    const plan = A.planAllocation({ rows, posMap: posMapM2, staffing });
    const m = plan.moves.find((x) => x.id === 3);
    expect(m && m.to === 'Sales Executive', 'C 应被建议换入 SE（B 占 Mill 坑）').toBe(true);
    expect(must(m).impacts.some((i) => i.flag === '⚠' && /不满足/.test(i.text)), `impacts=${JSON.stringify(must(m).impacts)}`).toBe(true);
    const a = plan.moves.find((x) => x.id === 1);
    expect(a && a.to === 'Sales Executive', 'A 应进 SE（收益加权最优）').toBe(true);
  });

  it('招聘与重排解耦：vacant 按编制目标−现状计算，特效岗优先', () => {
    const rows = [
      mkRow(2, 'A', 'Mill Operator', { MAN: 75000, END: 37500 }, { ws: 90 }),
      mkRow(3, 'B', 'Sales Executive', { INT: 83000, END: 41500 }, { ws: 90 }),
    ];
    const staffing = { 'Site Manager': 1, 'Safety Inspector': 1, 'Secretary': 1, 'Mill Operator': 1, 'Sales Executive': 1 };
    const plan = A.planAllocation({ rows, posMap: posMapM2, staffing });
    expect(plan.vacant.slice(0, 2).every((v) => !!v.special),
      `vacant 前两应为特效岗：${JSON.stringify(plan.vacant.map((v) => v.name))}`).toBe(true);
    expect(plan.vacant.find((v) => v.name === 'Secretary'), 'Secretary 距编制目标差 1 应在招聘列表').toBeTruthy();
    expect(plan.warnings.some((w) => w.level === 'high' && /Site Manager/.test(w.text))).toBe(true);
  });

  it('编制检查与现状解耦：Mill ×3 vs 目标 ×1 → diff +2、无招聘缺口、不抛错', () => {
    const rows = [
      mkRow(1, 'Boss', 'Site Manager', { INT: 97000, END: 48750 }, { ws: 90 }),
      mkRow(2, 'A', 'Mill Operator', { MAN: 75000, END: 37500 }, { ws: 90 }),
      mkRow(3, 'B', 'Mill Operator', { MAN: 40000, INT: 0, END: 20000 }, { ws: 40 }),
      mkRow(4, 'C', 'Mill Operator', { MAN: 40000, INT: 0, END: 20000 }, { ws: 40 }),
    ];
    const plan = A.planAllocation({ rows, posMap: posMapM2, staffing: { 'Site Manager': 1, 'Mill Operator': 1 } });
    expect(must(plan.staffingCheck.find((c) => c.name === 'Mill Operator')).diff).toBe(2);
    expect(plan.vacant.some((v) => v.name === 'Mill Operator'), '超编岗位不进招聘列表').toBe(false);
    expect(plan.moves.every((m) => !(m.from === 'Mill Operator' && m.to === 'Mill Operator'))).toBe(true);
  });

  it('回归：方案只做正增益调整，招聘缺口如实 = 编制目标 − 方案执行后人数（ME + 内部候选）', () => {
    const rows = [
      mkRow(1, 'Boss', 'Site Manager', { INT: 97000, END: 48750 }, { ws: 90 }),
      mkRow(2, 'A', 'Mill Operator', { MAN: 75000, END: 37500 }, { ws: 90 }),
      mkRow(3, 'B', 'Mill Operator', { MAN: 1000, INT: 1000, END: 1000 }, { ws: 5, total: 10 }),
    ];
    const staffing = { 'Site Manager': 1, 'Mine Engineer': 1, 'Mill Operator': 2 };
    const plan = A.planAllocation({ rows, posMap: posMapM2, staffing });
    expect(plan.moves.every((m) => m.gain > 0), '只做正增益调整，不硬调').toBe(true);
    // 方案执行后的在岗人数
    const after: Record<string, number> = { 'Site Manager': 1, 'Mill Operator': 2 };
    for (const m of plan.moves) { after[m.from] = (after[m.from] || 0) - 1; after[m.to] = (after[m.to] || 0) + 1; }
    // 空缺如实 = 编制目标 − 执行后人数（4 个坑 3 个人 → 恰好 1 个空缺，且不可能是 Mill）
    for (const v of plan.vacant) {
      expect(v.count, `${v.name} 的空缺应等于目标 − 执行后人数`).toBe((staffing as Record<string, number>)[v.name] - (after[v.name] || 0));
    }
    expect(plan.vacant.reduce((s, v) => s + v.count, 0), '4 个坑 3 个人 → 恰好 1 个空缺').toBe(1);
    expect(plan.vacant.some((v) => v.name === 'Mill Operator'), 'Mill 2/2 满编不报空缺').toBe(false);
    expect(plan.vacant.every((v) => v.candidates.length > 0), '应有内部候选参考').toBe(true);
  });

  it('Manager 补偿估算：报告管理座有效度 / 缺口，不并入 Σ 预测（避免与官方 total 重复计入）', () => {
    const rows = [
      mkRow(1, 'Boss', 'Site Manager', { INT: 97000, END: 48750 }, { ws: 90, total: 60 }),   // 现任管理座有效度 60%
      mkRow(2, 'A', 'Mill Operator', { MAN: 75000, END: 37500 }, { ws: 90, total: 90 }),
    ];
    const staffing = { 'Site Manager': 1, 'Mill Operator': 1 };
    const plan = A.planAllocation({ rows, posMap: posMapM2, staffing });
    const b = plan.managerBoon;
    expect(b.seats).toEqual(['Site Manager']);
    expect(b.k).toBe(1);
    expect(b.gapBefore).toBe(40 + 10);                       // (100−60) + (100−90)
    expect(b.effBefore).toBeCloseTo(0.6, 5);                  // 60% 有效度
    expect(b.before).toBeCloseTo(b.gapBefore * 0.25 * b.effBefore, 5);   // 手册：每座补缺口 25%×有效度
    // 估算不并入方案收益：gainTotal 仍只等于逐人 Σ 预测增量
    expect(plan.gainTotal).toBeCloseTo(plan.moves.reduce((s, m) => s + m.gain, 0), 6);
    expect(plan.afterTotal).toBeCloseTo(plan.beforeTotal + plan.gainTotal, 6);
  });

  it('resolveStaffing：自定义 > 容量档预设 > 默认档', () => {
    const custom = A.resolveStaffing(adapter, { 'Mill Operator': 11 }, 18);
    expect(custom.source).toBe('custom');
    expect(custom.targets['Mill Operator']).toBe(11);
    const preset = A.resolveStaffing(adapter, null, 14);
    expect(preset.source).toBe('preset');
    expect(preset.targets['Mill Operator']).toBe(4);
    const dflt = A.resolveStaffing(adapter, null, null);
    expect(dflt.source).toBe('preset-default');
    expect(dflt.targets['Mill Operator']).toBe(8);   // 18 档
  });
});
