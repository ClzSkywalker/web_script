// 员工域单测：行构建（风险分/红旗/安定期）/ 过滤排序 / CSV 映射（旧版这些逻辑困在页面里无测试，Stage 3 补齐）
import { describe, it, expect } from 'vitest';
import { buildRows, parseNewsTrains, filterSortRows } from '../lib/employees/rows';
import { buildCsvRows } from '../lib/employees/csv';
import { COLS } from '../lib/employees/columns';
import adapter from '../lib/company/types/38-mining';
import { mergePositions, resolveHardPositions } from '../lib/core/registry';
import type { CellCtx, CompanyData, EmpRow, PosBundle, RawEmployee } from '../lib/employees/types';

const posBundle: PosBundle = {
  map: mergePositions(adapter, {}),
  adapter,
  hardSet: resolveHardPositions(adapter, mergePositions(adapter, {})),
};

const emptyCtx: CellCtx = { xan: new Map(), xanLoading: false, xanRed: 2, xanYellow: 1, yEmp: null, diffOn: false };

function rawEmp(over: Partial<RawEmployee> & { id: number }): RawEmployee {
  return {
    name: 'E' + over.id,
    position: 'Mill Operator',
    manual_labor: 75_000, intelligence: 0, endurance: 37_500,
    days_in_company: 30, wage: 2000,
    last_action: { timestamp: Date.now() / 1000 - 3600, relative: '1h' },
    status: { state: 'Okay', description: 'In order' },
    effectiveness: { total: 100, working_stats: 90, settled_in: 10, addiction: 0, inactivity: 0 },
    ...over,
  };
}

function company(employees: RawEmployee[]): CompanyData {
  return {
    profile: { name: 'Test Co', rating: 6, employees: { hired: employees.length, capacity: 18 } },
    detailed: {}, employees, news: {}, typeId: 38, fetchedAt: Date.now(),
  };
}

describe('parseNewsTrains', () => {
  it('解析公司新闻训练记录：取每名员工最近一次 ts', () => {
    const news = {
      a: { news: '<a>XID=1</a> trained MAN +50', timestamp: 1000 },
      b: { news: '<a>XID=1</a> trained MAN +50', timestamp: 2000 },   // 更晚 → 覆盖
      c: { news: 'company meeting (no train keyword)', timestamp: 3000 },
      d: { news: 'XID=999 trained', timestamp: 4000 },                // 非本公司员工 → 忽略
    };
    const seen = parseNewsTrains(news, [rawEmp({ id: 1 })]);
    expect(seen['1']).toBe(2000);
    expect(seen['999']).toBeUndefined();
  });
});

describe('buildRows', () => {
  it('基础字段映射：安定期 / 风险分合计 / 硬编制 / posOrder', () => {
    const rows = buildRows(company([
      rawEmp({ id: 1, days_in_company: 2 }),                                     // 安定期（days < 3）
      rawEmp({ id: 2, days_in_company: 30, last_action: { timestamp: Date.now() / 1000 - 200000 },
        effectiveness: { total: 100, working_stats: 90, inactivity: -5, addiction: 0 } }),
      rawEmp({ id: 3, position: 'Site Manager', manual_labor: 0, intelligence: 97_000, endurance: 48_750 }),
    ]), posBundle);
    const [r1, r2, r3] = rows as [EmpRow, EmpRow, EmpRow];

    expect(r1.recruit).toBe(true);   // days < 3
    expect(r2.recruit).toBe(false);
    expect(r2.riskScore).toBe(3);    // ≥2天未活跃(+2) + 不活跃惩罚(+1)
    expect(r2.riskBits).toContain('≥2 天未活跃');
    expect(r2.riskBits).toContain('不活跃惩罚');
    expect(r3.isHard).toBe(true);
    expect(r3.redFlag).toBe(false);  // 恰好双达标（ratio=1）
    expect(r3.posOrder).toBe(posBundle.map['Site Manager'].order);
  });

  it('redFlag：药瘾 ≤-10 / 拟合 <100% / 风险=高 任一即触发', () => {
    const rows = buildRows(company([
      rawEmp({ id: 1, effectiveness: { total: 90, working_stats: 90, addiction: -10 } }),          // 药瘾
      rawEmp({ id: 2, manual_labor: 1000, intelligence: 0, endurance: 500, days_in_company: 30 }), // 拟合 <100%
      rawEmp({ id: 3, days_in_company: 30, last_action: { timestamp: Date.now() / 1000 - 300000 },
        effectiveness: { total: 100, working_stats: 90, inactivity: -1 } }),                        // ≥2天未活跃(+2)+不活跃(+1)=高
    ]), posBundle);
    expect(rows[0].redFlag).toBe(true);
    expect(rows[1].redFlag).toBe(true);
    expect(rows[2].redFlag).toBe(true);
  });

  it('未知岗位：p=null、posOrder 兜底 998、不误标红旗（ratio=null 不参与判定）', () => {
    const rows = buildRows(company([rawEmp({ id: 1, position: '???', manual_labor: 0 })]), posBundle);
    expect(rows[0].p).toBe(null);
    expect(rows[0].posOrder).toBe(998);
    expect(rows[0].redFlag).toBe(false);
  });
});

describe('filterSortRows', () => {
  const rows = buildRows(company([
    rawEmp({ id: 1, name: 'Alice', position: 'Mill Operator', manual_labor: 75_000, days_in_company: 30 }),
    rawEmp({ id: 2, name: 'Bob', position: 'Sales Executive', manual_labor: 0, intelligence: 83_000, endurance: 41_500, days_in_company: 20 }),
    rawEmp({ id: 3, name: 'Cindy', position: 'Site Manager', manual_labor: 0, intelligence: 97_000, endurance: 48_750, days_in_company: 40 }),
    rawEmp({ id: 4, name: 'Dan', position: 'Mill Operator', manual_labor: 1_000, intelligence: 0, endurance: 500, days_in_company: 10 }),   // 拟合 <100% → 红旗
  ]), posBundle);

  it('搜索：名字/岗位（大小写不敏感）', () => {
    expect(filterSortRows(rows, { q: 'ali', pos: 'all', red: false }, { key: null, dir: 0 }, COLS, emptyCtx).map((r) => r.id)).toEqual([1]);
    expect(filterSortRows(rows, { q: 'mill', pos: 'all', red: false }, { key: null, dir: 0 }, COLS, emptyCtx).length).toBe(2);
  });

  it('岗位过滤：__hard__ / __prod__ / 精确', () => {
    expect(filterSortRows(rows, { q: '', pos: '__hard__', red: false }, { key: null, dir: 0 }, COLS, emptyCtx).map((r) => r.id)).toEqual([3]);
    expect(filterSortRows(rows, { q: '', pos: '__prod__', red: false }, { key: null, dir: 0 }, COLS, emptyCtx).map((r) => r.id).sort()).toEqual([1, 2, 4]);
    expect(filterSortRows(rows, { q: '', pos: 'Mill Operator', red: false }, { key: null, dir: 0 }, COLS, emptyCtx).length).toBe(2);
  });

  it('红旗过滤', () => {
    expect(filterSortRows(rows, { q: '', pos: 'all', red: true }, { key: null, dir: 0 }, COLS, emptyCtx).map((r) => r.id)).toEqual([4]);
  });

  it('排序：days 三态（升 → 降）与默认（编制岗优先）', () => {
    const daysOf = (dir: 0 | 1 | 2) => filterSortRows(rows, { q: '', pos: 'all', red: false }, { key: 'days', dir }, COLS, emptyCtx).map((r) => r.days);
    const asc = daysOf(1);
    expect(asc).toEqual([10, 20, 30, 40]);
    expect(daysOf(2)).toEqual([40, 30, 20, 10]);
    // dir=0（或 key 不匹配）→ 默认排序：Site Manager（硬编制）第一
    expect(daysOf(0)[0]).toBe(40);
    expect(filterSortRows(rows, { q: '', pos: 'all', red: false }, { key: 'days', dir: 0 }, COLS, emptyCtx).map((r) => r.id)[0]).toBe(3);
  });
});

describe('buildCsvRows', () => {
  it('按列序映射 26 列（拟合百分比 / Xan 空值 / 风险格式）', () => {
    const rows = buildRows(company([
      rawEmp({ id: 1, name: 'Alice', manual_labor: 75_000, days_in_company: 30, wage: 2500, effectiveness: { total: 100, working_stats: 90, settled_in: 10 } }),
    ]), posBundle);
    const { headers, data } = buildCsvRows(rows, emptyCtx);
    expect(headers).toEqual(COLS.map((c) => c.label));
    expect(headers.length).toBe(26);
    const row = data[0];
    const byKey = Object.fromEntries(COLS.map((c, i) => [c.key, row[i]]));
    expect(byKey['position']).toBe('Mill Operator');
    expect(byKey['name']).toBe('Alice');
    expect(byKey['fit']).toBe('100.0%');   // 恰好双达标 → cf=1
    expect(byKey['xan']).toBe('');         // 无 Xan 记录
    expect(byKey['risk']).toBe('低(0)');   // days=30 ≥10、1h 前活跃、无不活跃惩罚
    expect(byKey['wage']).toBe(2500);
  });
});
