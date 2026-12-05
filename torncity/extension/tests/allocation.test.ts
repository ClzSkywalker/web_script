// 匈牙利算法 + planAllocation + resolveStaffing（移植自旧 tests/run-tests.js，断言逐条等价）
import { describe, it, expect } from 'vitest';
import * as A from '../lib/employees';
import { mining as adapter, mergePositions } from '../lib/employees';
import { must } from './must';


const posMapM2 = mergePositions(adapter, {});

function mkRow(
  id: number, name: string, position: string,
  stats: Record<string, number>,
  opts: { recruit?: boolean; ws?: number | null; total?: number | null; mgmt?: number | null } = {},
) {
  return {
    id, name, position, stats,
    recruit: !!opts.recruit,
    comp: {
      working_stats: opts.ws ?? null,
      total: 'total' in opts ? opts.total : 100,
      management: opts.mgmt ?? 0,
    },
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

  it('第 1 层：入职 < 3 天的新人照常参与重排（72h 只锁训练与特效，不锁调岗）', () => {
    const rows = [
      mkRow(1, 'Boss', 'Site Manager', { MAN: 0, INT: 10_000, END: 10_000 }, { ws: 5 }),      // 属性很差，但不再被「硬编制」保住
      mkRow(2, 'Rookie', 'Mill Operator', { MAN: 0, INT: 97_000, END: 48_750 }, { ws: 45, recruit: true }),   // 新人不锁岗，可以顶上
      mkRow(3, 'Pro', 'Mill Operator', { MAN: 75_000, END: 37_500 }, { ws: 90 }),
    ];
    const staffing = { 'Site Manager': 1, 'Mill Operator': 1 };
    const plan = A.planAllocation({ rows, posMap: posMapM2, staffing });
    expect(plan.locked, '新人不在锁定层').toEqual([]);
    const rookie = plan.moves.find((m) => m.id === 2);
    expect(rookie?.to, 'Recruit 期新人也被建议换岗').toBe('Site Manager');
    expect(rookie?.gain ?? 0, '换到更配的岗位应有正增益').toBeGreaterThan(0);
  });

  it('未知岗位：进比较并点名（不再锁岗），基线取官方实测', () => {
    const plan = A.planAllocation({
      rows: [
        mkRow(1, 'Ghost', 'Janitor', { MAN: 1000, INT: 1000, END: 1000 }, { ws: 10, total: 10 }),
        mkRow(2, 'Pro', 'Mill Operator', { MAN: 75000, END: 37500 }, { ws: 90, total: 90 }),
      ],
      posMap: posMapM2,
      staffing: { 'Mill Operator': 1 },
    });
    // 决策（2026-12-04）：未知岗位不再被锁，进比较并点名
    expect(plan.locked, '未知岗位不进锁定层').toEqual([]);
    expect(plan.unmatched.map((u) => u.name)).toEqual(['Ghost']);
    expect(plan.unmatched[0].note).toMatch(/基线取官方实测/);
    // 锁定层只留给「官方 total 缺失」的人
    expect(A.lockedSummary([])).toBe('');
    const missing = [{ id: 1, name: 'A', position: 'Mill Operator', kind: 'missing_data' as const, reason: 'x' }];
    expect(A.lockedSummary(missing)).toBe('官方数据不全 1 人（A「Mill Operator」）');
    const many = ['A', 'B', 'C', 'D', 'E'].map((n, i) => ({ id: i + 1, name: n, position: 'Janitor', kind: 'missing_data' as const, reason: 'x' }));
    expect(A.lockedSummary(many)).toBe('官方数据不全 5 人（A「Janitor」、B「Janitor」、C「Janitor」、D「Janitor」…）');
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

  it('管理补效按人摊开：满额管理座 → 缺口补 25%（手册 60→70），且已含在每个人的 total 里', () => {
    // 手册口径验算：b=60 的人，一个满额管理座 → 缺口 40 补 10 → total 70。
    // 花名册里 management 分量就是这份补效：Boss 满额(100)、A 缺口 17.5 补 10、B 缺口 55 补 2.5。
    const rows = [
      mkRow(1, 'Boss', 'Site Manager', { INT: 97000, END: 48750 }, { ws: 90, total: 100, mgmt: 0 }),
      mkRow(2, 'A', 'Mill Operator', { MAN: 75000, END: 37500 }, { ws: 90, total: 92.5, mgmt: 10 }),
      mkRow(3, 'B', 'Mill Operator', { MAN: 45000, END: 22500 }, { ws: 45, total: 47.5, mgmt: 2.5 }),
    ];
    const staffing = { 'Site Manager': 1, 'Mill Operator': 2 };
    const plan = A.planAllocation({ rows, posMap: posMapM2, staffing });
    const b = plan.managerBoon;
    expect(b.seats).toEqual(['Site Manager']);
    expect(b.effBefore).toBeCloseTo(1, 5);                    // 满额管理座
    // 缺口量在「不含管理」的基数上：A 92.5−10=82.5 → 17.5；B 47.5−2.5=45 → 55
    expect(b.gapBefore).toBeCloseTo(17.5 + 55, 6);
    expect(b.kappaBefore).toBeCloseTo(12.5 / (17.5 + 55), 6);  // 从花名册量出：Σ management / Σ 缺口
    expect(b.before).toBeCloseTo(12.5, 6);                    // = Σ 官方 management 分量
    // 补效已摊进每个人的数：0 条变更时表头增益精确为 0
    expect(plan.moves).toEqual([]);
    expect(plan.gainTotal).toBe(0);
    expect(plan.afterTotal).toBe(plan.beforeTotal);
  });

  it('管理补效算进收益：把管理座换成有效度更低的人 → 全公司每个人的数都跟着降', () => {
    // 决策（2026-12-04）：管理补效必须算进换岗收益——同一个人同一岗位，管理座上是 A 还是 B，效能不同。
    const rows = [
      mkRow(1, 'GoodMgr', 'Site Manager', { INT: 97000, END: 48750 }, { ws: 90, total: 100, mgmt: 0 }),
      mkRow(2, 'WeakMgr', 'Mill Operator', { MAN: 75000, END: 37500 }, { ws: 90, total: 92.5, mgmt: 10 }),
      mkRow(3, 'Low', 'Mill Operator', { MAN: 45000, END: 22500 }, { ws: 45, total: 47.5, mgmt: 2.5 }),
    ];
    const staffing = { 'Site Manager': 1, 'Mill Operator': 2 };
    const plan = A.planAllocation({ rows, posMap: posMapM2, staffing });
    // 表头 = 逐条之和，精确相等（补效不再单独加一笔）
    expect(plan.gainTotal).toBe(plan.moves.reduce((s, m) => s + m.gain, 0));
    expect(plan.afterTotal).toBe(plan.beforeTotal + plan.gainTotal);
    // 管理座有效度下降时，补效合计必须跟着降（不是只报一行提示）
    if (plan.managerBoon.effAfter < plan.managerBoon.effBefore - 1e-9) {
      expect(plan.managerBoon.kappaAfter).toBeLessThan(plan.managerBoon.kappaBefore);
      expect(plan.managerBoon.after).toBeLessThan(plan.managerBoon.before);
    }
  });

  it('官方 total 缺失的人：不进比较、不进任何汇总数（否则表头会凭空跳动）', () => {
    const rows = [
      mkRow(1, 'Boss', 'Site Manager', { INT: 97000, END: 48750 }, { ws: 90, total: 90 }),
      mkRow(2, 'NoData', 'Mill Operator', { MAN: 75000, END: 37500 }, { ws: 90, total: null }),
      mkRow(3, 'Pro', 'Mill Operator', { MAN: 75000, END: 37500 }, { ws: 90, total: 90 }),
    ];
    const staffing = { 'Site Manager': 1, 'Mill Operator': 2 };
    const plan = A.planAllocation({ rows, posMap: posMapM2, staffing });
    expect(plan.locked.map((l) => l.kind)).toEqual(['missing_data']);
    expect(plan.locked[0].name).toBe('NoData');
    expect(plan.moves.some((m) => m.id === 2), '数据不全的人不进变更清单').toBe(false);
    // 汇总数只含两个有数据的人
    expect(plan.beforeTotal).toBe(180);
    expect(plan.afterTotal).toBe(plan.beforeTotal + plan.gainTotal);
  });

  it('回归（用户实测 2026-12-04）：管理座换人必须吃「全公司补效」这笔代价，不许为个人 +3 让全公司掉几十点', () => {
    // 截图实况：Site Manager 现任有效度 100%，DanDuLions（拟合 0%）被换进去，个人 −19；
    // 但全公司补效从 100% 座位掉到 37%，这笔损失当时**一条都没算**，表头 −47 恰好等于逐条之和，
    // 说明外部性根本没进任何一条 —— 表头少报了损失。
    // 根因：价值矩阵只给「这个人自己的 total」定价，没给「换人后全公司 κ 变化」定价。
    const rows = [
      // 管理座现任：满额（截图里是 Spider_Man 139，被调去 Secretary）
      mkRow(1, 'GoodMgr', 'Site Manager', { INT: 97000, END: 48750 }, { ws: 90, total: 139, mgmt: 0 }),
      // 被塞进管理座的人：拟合 0%，个人 total 也低
      mkRow(2, 'BadFit', 'Electrician', { MAN: 50000, INT: 1000, END: 1000 }, { ws: 56, total: 56, mgmt: 0 }),
      // 欠达标的人 → 缺口大，补效这笔钱很重（截图里 10/18 低于 100）
      mkRow(3, 'Low1', 'Mill Operator', { MAN: 45000, END: 22500 }, { ws: 45, total: 50, mgmt: 5 }),
      mkRow(4, 'Low2', 'Mill Operator', { MAN: 40000, END: 20000 }, { ws: 40, total: 45, mgmt: 5 }),
      mkRow(5, 'Low3', 'Mill Operator', { MAN: 35000, END: 17500 }, { ws: 35, total: 40, mgmt: 5 }),
      mkRow(6, 'Low4', 'Mill Operator', { MAN: 30000, END: 15000 }, { ws: 30, total: 35, mgmt: 5 }),
    ];
    // 编制结构强制：Site Manager / Secretary / Electrician / Mill ×3 —— 人少坑多，管理座只能由剩下的人填
    const staffing = { 'Site Manager': 1, 'Secretary': 1, 'Electrician': 1, 'Mill Operator': 3 };
    const plan = A.planAllocation({ rows, posMap: posMapM2, staffing });

    // ① 管理座有效度不得被换低（外部性代价远超个人收益）
    expect(plan.managerBoon.effAfter, '管理座有效度不得被换低').toBeGreaterThanOrEqual(plan.managerBoon.effBefore - 1e-9);
    // ② 不许出现「把满额管理座换给拟合 0% 的人」这条建议
    const bad = plan.moves.find((m) => m.id === 2 && m.to === 'Site Manager');
    expect(bad, `不得建议把管理座换给拟合 0% 的人：${JSON.stringify(plan.moves.map((m) => [m.name, m.from, m.to, m.gain]))}`).toBeUndefined();
    // ③ 表头仍 = 逐条之和
    expect(plan.gainTotal).toBe(plan.moves.reduce((s, m) => s + m.gain, 0));
  });

  it('管理座外部性必须进增益：换人坐管理座时，这条建议的增益含「全公司补效变化」', () => {
    // 管理座现任有效度低（40%），换一个满额的人上去 → 全公司补效上升。
    // 断言：这一条的增益 ≠ 该人自己的 total 变化（差值就是外部性），且带 ⚑ 标注。
    const rows = [
      mkRow(1, 'WeakMgr', 'Site Manager', { INT: 30000, END: 15000 }, { ws: 30, total: 40, mgmt: 0 }),
      // Strong：INT/END 满配管理座，但现坐在 Mill（MAN 很低）→ 换上去个人和管理座有效度双升
      mkRow(2, 'Strong', 'Mill Operator', { MAN: 20000, INT: 97000, END: 48750 }, { ws: 13, total: 92, mgmt: 2 }),
      mkRow(3, 'Low1', 'Mill Operator', { MAN: 40000, END: 20000 }, { ws: 40, total: 45, mgmt: 5 }),
      mkRow(4, 'Low2', 'Mill Operator', { MAN: 35000, END: 17500 }, { ws: 35, total: 40, mgmt: 5 }),
    ];
    const staffing = { 'Site Manager': 1, 'Mill Operator': 3 };
    const plan = A.planAllocation({ rows, posMap: posMapM2, staffing });
    const up = plan.moves.find((m) => m.to === 'Site Manager');
    expect(up, `应有换人坐管理座的建议：${JSON.stringify(plan.moves.map((m) => [m.name, m.to, m.gain]))}`).toBeTruthy();
    // 管理座有效度上升
    expect(plan.managerBoon.effAfter).toBeGreaterThan(plan.managerBoon.effBefore);
    // 该条增益必须带 ⚑（外部性已计入）
    expect(must(up).impacts.some((i) => i.flag === '⚑'), `应标注补效变化：${JSON.stringify(must(up).impacts)}`).toBe(true);
    // 全公司补效确实上升（这笔钱必须真的存在，否则 ⚑ 只是装饰）
    expect(plan.managerBoon.after).toBeGreaterThan(plan.managerBoon.before);
    // 表头 = 逐条之和
    expect(plan.gainTotal).toBe(plan.moves.reduce((s, m) => s + m.gain, 0));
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
