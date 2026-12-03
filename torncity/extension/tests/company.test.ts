// 矿业适配器完整性 + registry 归一化/合并（移植自旧 tests/run-tests.js）
import { describe, it, expect } from 'vitest';
import { mining as adapter, Registry, normalizePositions, mergePositions, resolveHardPositions, matchSpecial } from '../lib/employees';import { must } from './must';


describe('矿业适配器完整性', () => {
  it('38 岗位兜底表共 8 个岗位', () => {
    expect(Object.keys(adapter.positionsFallback).length).toBe(8);
  });

  it('岗位需求与官方 Wiki 一致', () => {
    const expectMap: Record<string, { primary: string; req: number; secondary: string; req2: number }> = {
      'Sales Executive':    { primary: 'INT', req: 83_000, secondary: 'END', req2: 41_500 },
      'Mill Operator':      { primary: 'MAN', req: 75_000, secondary: 'END', req2: 37_500 },
      'Production Foreman': { primary: 'END', req: 79_000, secondary: 'MAN', req2: 39_500 },
      'Mine Engineer':      { primary: 'INT', req: 81_000, secondary: 'END', req2: 40_500 },
      'Electrician':        { primary: 'END', req: 78_000, secondary: 'MAN', req2: 39_000 },
      'Safety Inspector':   { primary: 'INT', req: 95_000, secondary: 'MAN', req2: 47_500 },
      'Site Manager':       { primary: 'INT', req: 97_000, secondary: 'END', req2: 48_750 },
      'Secretary':          { primary: 'END', req: 78_000, secondary: 'INT', req2: 39_000 },
    };
    for (const [name, e] of Object.entries(expectMap)) {
      const p = adapter.positionsFallback[name];
      expect(p, `缺少岗位 ${name}`).toBeTruthy();
      expect({ primary: p.primary, req: p.req, secondary: p.secondary, req2: p.req2 }, name).toEqual(e);
    }
  });

  it('特效岗位映射：Safety Inspector=Cleaner, Site Manager=Manager, Secretary=Secretary', () => {
    expect(adapter.positionsFallback['Safety Inspector'].special).toBe('Cleaner');
    expect(adapter.positionsFallback['Site Manager'].special).toBe('Manager');
    expect(adapter.positionsFallback['Secretary'].special).toBe('Secretary');
  });

  it('硬编制 ⊆ 带特效岗位', () => {
    for (const name of must(adapter.hardPositions)) {
      expect(adapter.positionsFallback[name]?.special, `${name} 应有特效`).toBeTruthy();
    }
  });

  it('各容量档编制合计 = 容量', () => {
    for (const [cap, preset] of Object.entries(must(adapter.staffingPresets))) {
      const sum = Object.values(preset).reduce((s, n) => s + n, 0);
      expect(sum, `容量 ${cap} 的编制合计 ${sum} ≠ ${cap}`).toBe(Number(cap));
    }
  });

  it('18 人档与实测编制一致（截图）', () => {
    expect(must(adapter.staffingPresets)[18]).toEqual({
      'Site Manager': 1, 'Safety Inspector': 1, 'Secretary': 2, 'Sales Executive': 3,
      'Mine Engineer': 1, 'Production Foreman': 1, 'Electrician': 1, 'Mill Operator': 8,
    });
    expect(must(adapter.presetVerified).includes(18)).toBe(true);
  });
});

describe('registry 归一化/合并', () => {
  it('normalizePositions：识别主/副属性与特效', () => {
    const norm = normalizePositions({
      'Safety Inspector': { man_required: 47_500, int_required: 95_000, end_required: 0, man_gain: 34, int_gain: 67, end_gain: 0, special_ability: 'Cleaner: keeps the environment up' },
      'Mill Operator': { man_required: 75_000, int_required: 0, end_required: 37_500, man_gain: 65, end_gain: 33, special_ability: '' },
    });
    expect(norm['Safety Inspector'].primary).toBe('INT');
    expect(norm['Safety Inspector'].req).toBe(95_000);
    expect(norm['Safety Inspector'].secondary).toBe('MAN');
    expect(norm['Safety Inspector'].special).toBe('Cleaner');
    expect(norm['Mill Operator'].primary).toBe('MAN');
    expect(norm['Mill Operator'].special).toBe(null);
  });

  it('mergePositions：API 优先、兜底补缺', () => {
    const apiMap = normalizePositions({
      'Site Manager': { man_required: 0, int_required: 97_500, end_required: 48_750, special_ability: 'Manager effect' },
    });
    const merged = mergePositions(adapter, apiMap);
    expect(merged['Site Manager'].req).toBe(97_500);          // API 值覆盖兜底（97,000）
    expect(merged['Mill Operator'].req).toBe(75_000);         // 兜底补缺
    expect(merged['Site Manager'].special).toBe('Manager');
  });

  it('resolveHardPositions：适配器硬编制生效', () => {
    const merged = mergePositions(adapter, {});
    const hard = resolveHardPositions(adapter, merged);
    expect([...hard].sort()).toEqual(['Safety Inspector', 'Site Manager']);
  });

  it('matchSpecial 关键词归类', () => {
    expect(matchSpecial('Provides detailed earnings reports')).toBe(null);
    expect(matchSpecial('Acts as a Cleaner, boosting environment')).toBe('Cleaner');
  });

  it('Registry：typeId 注册与查询', () => {
    expect(Registry.has(38)).toBe(true);
    expect(Registry.get(38)?.nameCN).toBe('矿业公司');
    expect(Registry.get('38')?.typeId).toBe(38);
    expect(Registry.get(99)).toBe(null);
  });
});
