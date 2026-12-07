// Xan 日均 + 快照对比（移植自旧 tests/run-tests.js）+ 跨天前后对比（Torn 日 UTC 00:00 切）
import { describe, it, expect } from 'vitest';
import { calcPerDay, parseXanRecord, pickYesterday, diffEmployees, COMPONENTS, settlePair, settlementsBetween, mergeSnapshotRow } from '../lib/employees';
import { todayKey } from '../lib/utils/date';
import { must } from './must';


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

describe('跨天前后对比（2026-12-07 统一）：Torn 日 = UTC 00:00 切', () => {
  const T = (s: string) => Date.parse(s);
  const emp = (id: number, position: string, comp: Record<string, number>) => (
    { id, name: `E${id}`, position, days_in_company: 10, effectiveness: comp }
  );

  it('Torn 日按 UTC 00:00 划分：日界前一秒归当天，日界点起归次日', () => {
    expect(todayKey(new Date(T('2026-12-03T23:59:59Z')))).toBe('2026-12-03');
    expect(todayKey(new Date(T('2026-12-04T00:00:00Z')))).toBe('2026-12-04');
  });

  it('diffEmployees：同人变化按九分量拆开，顺序同官方 breakdown，合计 = 同人口径', () => {
    const before = [
      emp(1, 'Mill Operator', { working_stats: 100, settled_in: 10, inactivity: -10, total: 100 }),
      emp(2, 'Mill Operator', { working_stats: 50, settled_in: 10, management: 20, inactivity: -5, total: 75 }),
    ];
    const after = [
      emp(1, 'Mill Operator', { working_stats: 100, settled_in: 10, inactivity: -20, total: 90 }),               // 不活跃再扣 10
      emp(2, 'Mill Operator', { working_stats: 50, settled_in: 10, management: 17, inactivity: -5, total: 72 }),  // 管理补效缩水 3
    ];
    const d = diffEmployees(after, before);
    expect(d.stayedDelta).toBe(-13);
    expect(d.compDelta.map((c) => c.key)).toEqual(COMPONENTS.map((c) => c.key));
    const by = Object.fromEntries(d.compDelta.map((c) => [c.key, c]));
    expect(by.inactivity).toMatchObject({ before: -15, after: -25, delta: -10 });
    expect(by.management).toMatchObject({ before: 20, after: 17, delta: -3 });
    expect(by.working_stats.delta).toBe(0);
    expect(by.book.delta).toBe(0);   // 缺失分量按 0，不产生假变化
    expect(d.compDelta.reduce((s, c) => s + c.delta, 0)).toBe(d.stayedDelta);
    // 逐人：掉在哪一项上直接可读
    expect(must(d.stayed.find((s) => s.id === 1)).compAfter.inactivity).toBe(-20);
    expect(must(d.stayed.find((s) => s.id === 2)).compBefore.management).toBe(20);
  });

  it('settlementsBetween：窗口内跨过几次 Torn 日界', () => {
    expect(settlementsBetween(T('2026-12-04T10:00:00Z'), T('2026-12-05T01:00:00Z'))).toEqual({ count: 1, last: T('2026-12-05T00:00:00Z') });
    expect(settlementsBetween(T('2026-12-03T10:00:00Z'), T('2026-12-05T01:00:00Z')).count, '中间隔了一天没开 → 2 次').toBe(2);
    expect(settlementsBetween(T('2026-12-04T02:00:00Z'), T('2026-12-04T10:00:00Z')), '同一 Torn 日内').toEqual({ count: 0, last: null });
    expect(settlementsBetween(T('2026-12-05T00:00:00Z'), T('2026-12-05T10:00:00Z')).count, '起点恰在日界上：已算次日，不重复计').toBe(0);
    expect(settlementsBetween(null, T('2026-12-04T10:00:00Z')).count).toBe(0);
  });

  it('settlePair：跨天前 = 上一天最后一次加载，跨天后 = 首次加载（冻结），之后的变化单列', () => {
    const snaps = [
      { date: '2026-12-03', ts: T('2026-12-03T15:48:00Z'), employees: [emp(1, 'Mill Operator', { working_stats: 100, total: 100 })] },
      {
        date: '2026-12-04', ts: T('2026-12-04T01:30:00Z'),
        employees: [emp(1, 'Mill Operator', { working_stats: 100, total: 95 })],
        settled: { ts: T('2026-12-04T01:30:00Z'), employees: [emp(1, 'Mill Operator', { working_stats: 100, total: 90 })] },
      },
    ];
    const live = [emp(1, 'Mill Operator', { working_stats: 105, total: 95 })];
    const p = settlePair(snaps, '2026-12-04', live, T('2026-12-04T01:30:00Z'));
    expect(must(p.before).date).toBe('2026-12-03');
    expect(p.beforeTs).toBe(T('2026-12-03T15:48:00Z'));
    expect(p.afterTs).toBe(T('2026-12-04T01:30:00Z'));
    expect(p.settleCount).toBe(1);
    expect(p.settledAt).toBe(T('2026-12-04T00:00:00Z'));
    expect(must(p.diff)).toMatchObject({ date: '2026-12-03', totalBefore: 100, totalAfter: 90, totalDelta: -10 });
    expect(must(p.diff).compDelta.find((c) => c.key === 'working_stats')?.delta, '跨天段不含跨天后的训练').toBe(0);
    expect(must(p.live)).toMatchObject({ totalBefore: 90, totalAfter: 95, totalDelta: 5 });

    // 当前数据与冻结快照一致 → 没有第二段
    const frozen = must(must(snaps[1]).settled);
    const quiet = settlePair(snaps, '2026-12-04', frozen.employees ?? [], frozen.ts ?? null);
    expect(quiet.live).toBeNull();
    expect(must(quiet.diff).totalDelta).toBe(-10);
  });

  it('settlePair：没有更早的快照 → 不出对比；旧行没有冻结快照 → 结算后退回当前数据', () => {
    const legacy = [{ date: '2026-12-04', ts: T('2026-12-04T01:00:00Z'), employees: [emp(1, 'Mill', { total: 90 })] }];
    const live = [emp(1, 'Mill', { total: 90 })];
    const none = settlePair(legacy, '2026-12-04', live, T('2026-12-04T01:00:00Z'));
    expect(none.diff).toBeNull();
    expect(none.before).toBeNull();

    const older = [{ date: '2026-12-03', ts: T('2026-12-03T15:00:00Z'), employees: [emp(1, 'Mill', { total: 100 })] }, ...legacy];
    const p = settlePair(older, '2026-12-04', live, T('2026-12-04T01:00:00Z'));
    expect(p.afterTs).toBe(T('2026-12-04T01:00:00Z'));
    expect(must(p.diff).totalDelta).toBe(-10);
    expect(p.live, '没有冻结快照就不分第二段').toBeNull();
  });

  it('settlePair：旧快照缺 ts → 按该 Torn 日结束的前一刻计，仍算跨过那次日界', () => {
    const snaps = [{ date: '2026-12-03', employees: [emp(1, 'Mill', { total: 100 })] }];
    const p = settlePair(snaps, '2026-12-04', [emp(1, 'Mill', { total: 90 })], T('2026-12-04T00:30:00Z'));
    expect(p.beforeTs).toBe(T('2026-12-04T00:00:00Z') - 1);
    expect(p.settleCount).toBe(1);
  });

  it('mergeSnapshotRow：首次加载即冻结，同日再加载只刷新最后一次；旧行以自身为准', () => {
    const load = (total: number) => ({ profile: {}, detailed: {}, employees: [emp(1, 'Mill', { total })] });
    const first = mergeSnapshotRow(null, { date: '2026-12-04', ts: T('2026-12-04T01:30:00Z'), ...load(90) });
    expect(first.settled).toEqual({ ts: T('2026-12-04T01:30:00Z'), employees: [emp(1, 'Mill', { total: 90 })] });

    const later = mergeSnapshotRow(first, { date: '2026-12-04', ts: T('2026-12-04T10:00:00Z'), ...load(95) });
    expect(later.ts).toBe(T('2026-12-04T10:00:00Z'));
    expect(must(later.employees[0]).effectiveness?.total).toBe(95);
    expect(later.settled, '冻结快照不被改写').toEqual(first.settled);

    // 升级当天：旧行没有 settled，以旧行（更早、更贴近日界）为准，而不是升级后的这次加载
    const legacy = { date: '2026-12-04', ts: T('2026-12-04T00:30:00Z'), employees: [emp(1, 'Mill', { total: 91 })] };
    const upgraded = mergeSnapshotRow(legacy, { date: '2026-12-04', ts: T('2026-12-04T02:00:00Z'), ...load(96) });
    expect(upgraded.settled.ts).toBe(T('2026-12-04T00:30:00Z'));
    expect(must(upgraded.settled.employees[0]).effectiveness?.total).toBe(91);
  });
});
