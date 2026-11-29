// 效能模型锚点（移植自旧 tests/run-tests.js，断言逐条等价）
import { describe, it, expect } from 'vitest';
import * as Eff from '../lib/modules/effectiveness';
import type { PositionDef } from '../lib/company/types/adapter';

const POS: PositionDef = {
  name: 'POS', primary: 'MAN', req: 75_000, secondary: 'END', req2: 37_500,
  gain: {}, special: null, order: 0,
};

describe('效能模型锚点', () => {
  it('effStat：恰好达标 = 45', () => {
    expect(Eff.effStat(75_000, 75_000)).toBe(45);
  });

  it('effStat：2× 需求 = 50（45 + 5·log2(2)）', () => {
    expect(Eff.effStat(150_000, 75_000)).toBe(50);
  });

  it('effStat：半需求 = 22（floor(22.5 + 0)）', () => {
    expect(Eff.effStat(37_500, 75_000)).toBe(22);
  });

  it('effStat：0 属性 = 0', () => {
    expect(Eff.effStat(0, 75_000)).toBe(0);
  });

  it('predict：恰好达标 = 92（45+1 每属性，BUS2110 1.2×）', () => {
    expect(Eff.predict({ MAN: 75_000, END: 37_500 }, POS)).toBe(92);
  });

  it('compositeFit：恰好达标 = 1', () => {
    expect(Eff.compositeFit({ MAN: 75_000, END: 37_500 }, POS)).toBe(1);
  });

  it('compositeFit：主 2× 副 1× = 1.335', () => {
    expect(Math.abs(Eff.compositeFit({ MAN: 150_000, END: 37_500 }, POS) - 1.335)).toBeLessThan(1e-9);
  });

  it('fitRatio：取主副较小者（主 2× 副 0.5× → 0.5）', () => {
    expect(Eff.fitRatio({ MAN: 150_000, END: 18_750 }, POS)).toBe(0.5);
  });

  it('grade：分档阈值', () => {
    expect(Eff.grade(0.9).label).toBe('不足');
    expect(Eff.grade(1.0).label).toBe('达标');
    expect(Eff.grade(1.25).label).toBe('良好');
    expect(Eff.grade(2.0).label).toBe('优秀');
    expect(Eff.grade(3.5).label).toBe('浪费');
  });

  it('trainGain：+50 主/+25 副的效能为正且可计算', () => {
    const gain = Eff.trainGain({ MAN: 75_000, END: 37_500 }, POS);
    expect(Number.isFinite(gain) && gain >= 0, `gain=${gain}`).toBe(true);
  });

  it('checkTotal：分量和与 total 一致 → ok', () => {
    const comp = { working_stats: 90, settled_in: 10, book: 0, merits: 0, director_education: 0, management: 0, wrong_gender: 0, addiction: -5, inactivity: 0, total: 95 };
    const r = Eff.checkTotal(comp);
    expect(r.ok).toBe(true);
    expect(r.sum).toBe(95);
  });
});
