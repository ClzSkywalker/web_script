// 训练规划 · 实际锻炼日志聚合单测：Torn 日切分、字段求和、字符串容错、零填充、窗口边界。
import { describe, it, expect } from 'vitest';
import { aggregateGymDays, dayKeysOf, gymLogWindowOf, gymStatOf, tornDayKeyOf, type GymLogLike } from '../lib/training';

const NOW = Date.parse('2026-12-07T12:00:00Z');

function gymLog(ts: string, title: string, data: Record<string, unknown>): GymLogLike {
  return { timestamp: Date.parse(ts) / 1000, details: { title, category: 'Gym', id: 5300 }, data };
}

describe('训练日志 · 标题与日界', () => {
  it('只识别四种产出属性的 Gym train 标题', () => {
    expect(gymStatOf('Gym train strength')).toBe('strength');
    expect(gymStatOf('Gym train defense')).toBe('defense');
    expect(gymStatOf('Gym train speed')).toBe('speed');
    expect(gymStatOf('Gym train dexterity')).toBe('dexterity');
    expect(gymStatOf('Gym train addict')).toBeNull();
    expect(gymStatOf('Gym purchase')).toBeNull();
    expect(gymStatOf(undefined)).toBeNull();
  });

  it('Torn 日：UTC 00:00 切（与 todayKey / 快照同口径）', () => {
    expect(tornDayKeyOf(Date.parse('2026-12-06T23:59:59Z') / 1000)).toBe('2026-12-06');
    expect(tornDayKeyOf(Date.parse('2026-12-07T00:00:00Z') / 1000)).toBe('2026-12-07');
    expect(dayKeysOf(7, NOW)).toEqual(['2026-12-01', '2026-12-02', '2026-12-03', '2026-12-04', '2026-12-05', '2026-12-06', '2026-12-07']);
    expect(dayKeysOf(7, NOW)).toHaveLength(7);
    expect(dayKeysOf(0, NOW)).toHaveLength(7);
  });

  it('读取窗口从最早 Torn 日的 00:00 UTC 起，到当前时刻', () => {
    const w = gymLogWindowOf(7, NOW);
    expect(w.from).toBe(Date.parse('2026-12-01T00:00:00Z') / 1000);
    expect(w.to).toBe(NOW / 1000);
  });
});

describe('训练日志 · 按天聚合', () => {
  it('跨日界分组，trains/能量/Happy/属性求和，健身房去重，字符串数值容错', () => {
    const logs = [
      // 12-06 17:59 UTC → Torn 日 12-06
      gymLog('2026-12-06T17:59:00Z', 'Gym train strength', {
        trains: 3, energy_used: 75, happy_used: 38, strength_increased: 206667.31, gym: 26,
      }),
      // 12-07 00:00 UTC → Torn 日 12-07
      gymLog('2026-12-07T00:00:00Z', 'Gym train speed', {
        trains: 4, energy_used: 100, happy_used: 60, speed_increased: 294626.72, gym: 26,
      }),
      // 同日第二枪，数字以字符串下发，且换了一家中校验 gyms 去重
      gymLog('2026-12-07T02:00:00Z', 'Gym train speed', {
        trains: '2', energy_used: '50', happy_used: '30', speed_increased: '1000.5', gym: 27,
      }),
      // 不出属性 / 无标题 / 窗口外：一律忽略
      gymLog('2026-12-07T03:00:00Z', 'Gym train addict', { trains: 1, energy_used: 5 }),
      gymLog('2026-11-01T00:00:00Z', 'Gym train strength', { trains: 99, strength_increased: 999 }),
    ];
    const v = aggregateGymDays(logs, 7, NOW);
    expect(v.rows).toHaveLength(7);
    expect(v.rows[0].date).toBe('2026-12-01');
    expect(v.rows[5]).toMatchObject({ date: '2026-12-06', trains: 3, energy: 75, happy: 38, strength: 206667.31, logCount: 1 });
    expect(v.rows[6]).toMatchObject({ date: '2026-12-07', trains: 6, energy: 150, happy: 90, logCount: 2 });
    expect(v.rows[6].speed).toBeCloseTo(295627.22, 2);
    expect(v.rows[6].gyms).toEqual([26, 27]);
    expect(v.total.trains).toBe(9);
    expect(v.total.energy).toBe(225);
    expect(v.total.happy).toBe(128);
    expect(v.total.strength).toBeCloseTo(206667.31, 2);
    expect(v.total.speed).toBeCloseTo(295627.22, 2);
    expect(v.total.logCount).toBe(3);
  });

  it('无日志时补齐 7 个零行，合计全 0', () => {
    const v = aggregateGymDays([], 7, NOW);
    expect(v.rows.map((r) => r.date)).toEqual(v.keys);
    expect(v.rows.every((r) => r.logCount === 0 && r.energy === 0 && r.gyms.length === 0)).toBe(true);
    expect(v.total.energy).toBe(0);
    expect(v.total.defense).toBe(0);
  });
});
