// Xan 日均 + 快照对比（移植自旧 tests/run-tests.js）
import { describe, it, expect } from 'vitest';
import { calcPerDay, parseXanRecord, pickYesterday, diffEmployees } from '../lib/employees';import { must } from './must';


describe('M3：Xan 日均 + 快照对比', () => {
  it('calcPerDay：xantaken/age 基础计算', () => {
    const d = must(calcPerDay(3070, 1899));
    expect(Math.abs(d - 3070 / 1899)).toBeLessThan(1e-12);
  });

  it('calcPerDay：异常输入返回 null', () => {
    expect(calcPerDay(100, 0)).toBe(null);
    expect(calcPerDay(0, -5)).toBe(null);
    expect(calcPerDay('abc', 100)).toBe(null);
    expect(calcPerDay(100, null)).toBe(null);
  });

  it('pickYesterday：取早于今天的最近一条', () => {
    const snaps = [
      { date: '2026-11-25', employees: [] },
      { date: '2026-11-27', employees: [{ id: 1 }] },
      { date: '2026-11-28', employees: [] },   // 今天
    ];
    const y = pickYesterday(snaps, '2026-11-28');
    expect(must(y).date).toBe('2026-11-27');
    expect(pickYesterday([], '2026-11-28')).toBe(null);
    expect(pickYesterday([{ date: '2026-11-28', employees: [] }], '2026-11-28')).toBe(null);
  });

  it('diffEmployees：入职/离职/岗位变动/总效能差', () => {
    const yesterday = [
      { id: 1, name: 'A', position: 'Mill Operator', days_in_company: 10, effectiveness: { total: 100, working_stats: 90 } },
      { id: 2, name: 'B', position: 'Secretary', days_in_company: 20, effectiveness: { total: 80, working_stats: 60 } },
      { id: 3, name: 'C', position: 'Electrician', days_in_company: 30, effectiveness: { total: 70, working_stats: 50 } },
    ];
    const today = [
      { id: 1, name: 'A', position: 'Sales Executive', days_in_company: 11, effectiveness: { total: 110, working_stats: 88 } }, // 换岗
      { id: 3, name: 'C', position: 'Electrician', days_in_company: 31, effectiveness: { total: 70, working_stats: 50 } },     // 不变
      { id: 4, name: 'D', position: 'Mill Operator', days_in_company: 1, effectiveness: { total: 30, working_stats: 10 } },    // 新入职
    ];
    const d = diffEmployees(today, yesterday);
    expect(d.joined.map((e) => e.name)).toEqual(['D']);
    expect(d.departed.map((e) => e.name)).toEqual(['B']);
    expect(d.movedCount).toBe(1);
    expect(d.totalBefore).toBe(250);   // 100+80+70（全编制，含离职的 B）
    expect(d.totalAfter).toBe(210);    // 110+70+30
    expect(d.totalDelta).toBe(-40);
    expect(d.stayedDelta).toBe(10);    // 同人口径：A +10，C ±0
    const moved = must(d.stayed.find((s) => s.id === 1));
    expect(moved.posBefore).toBe('Mill Operator');
    expect(moved.posAfter).toBe('Sales Executive');
    expect(moved.totalAfter - moved.totalBefore).toBe(10);
  });

  it('diffEmployees：moved 员工排在 stayed 前列', () => {
    const yesterday = [
      { id: 1, name: 'A', position: 'Mill', days_in_company: 10, effectiveness: { total: 100 } },
      { id: 2, name: 'B', position: 'Mill', days_in_company: 10, effectiveness: { total: 90 } },
    ];
    const today = [
      { id: 2, name: 'B', position: 'Mill', days_in_company: 11, effectiveness: { total: 95 } },
      { id: 1, name: 'A', position: 'Elec', days_in_company: 11, effectiveness: { total: 100 } },
    ];
    const d = diffEmployees(today, yesterday);
    expect(d.stayed[0].id, '换岗的 A 应排第一').toBe(1);
  });
});

describe('parseXanRecord：v1 /user/{id} 响应归一', () => {
  it('嵌套 personalstats + 平铺 age → 记录（字符串数字宽容）', () => {
    const r = parseXanRecord(7, { age: 1899, personalstats: { xantaken: '3070' } });
    expect(r.player_id).toBe(7);
    expect(r.xantaken).toBe(3070);
    expect(r.age).toBe(1899);
    expect(Math.abs(must(r.perDay) - 3070 / 1899)).toBeLessThan(1e-12);
  });

  it('缺字段 → 0 / perDay null（不产生 NaN 污染）', () => {
    const r = parseXanRecord(8, {});
    expect(r).toMatchObject({ player_id: 8, xantaken: 0, age: 0, perDay: null });
  });
});
