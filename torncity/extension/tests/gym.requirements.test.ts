// 健身房解锁条件与会费（gyms.ts）—— 口径：官方 wiki /wiki/Gym（2026-12-03 核对）
import { describe, it, expect } from 'vitest';
import { GYM_TABLE, evaluateGymReq, gymById, gymConditionText, gymRequirementText } from '../lib/training';
import { must } from './must';

const stats = (strength: number, defense: number, speed: number, dexterity: number) =>
  ({ strength, defense, speed, dexterity });

describe('健身房静态表：解锁条件与会费', () => {
  it('33 家馆全部带门槛与会费，标准馆 EXP 门槛单调递增', () => {
    expect(GYM_TABLE.length).toBe(33);
    expect(GYM_TABLE.every((g) => !!g.req && Number.isFinite(g.cost))).toBe(true);
    const exps = GYM_TABLE.filter((g) => g.req.kind === 'exp').map((g) => (g.req as { exp: number }).exp);
    expect(exps.length).toBe(23);                       // #2–#24 靠 Gym EXP；#1 自动加入
    expect([...exps].sort((a, b) => a - b)).toEqual(exps);
    expect(must(gymById(24)).req).toEqual({ kind: 'exp', exp: 106305 });   // George's
    expect(must(gymById(24)).cost).toBe(1e8);
  });

  it('专业馆前置馆都在表里，且条件与官方 wiki 一致', () => {
    const specials = GYM_TABLE.filter((g) => g.special);
    expect(specials.map((g) => g.id)).toEqual([25, 26, 27, 28, 29, 30, 31, 32]);
    for (const g of specials) {
      const req = g.req;
      if (req.kind !== 'ratio' && req.kind !== 'peak' && req.kind !== 'drugs') continue;
      expect(gymById(req.prereq)).not.toBeNull();     // 前置馆必须在表里（否则文案会退化成 #id）
    }
    expect(must(gymById(25)).req).toMatchObject({ kind: 'ratio', prereq: 20 });   // Balboas：Cha Cha's
    expect(must(gymById(31)).req).toMatchObject({ kind: 'drugs', prereq: 22, cap: 150 }); // SSL：Last Round + 药物上限
  });

  it('条件文案写清前置馆与具体比例', () => {
    expect(gymRequirementText(must(gymById(2)))).toContain('Gym EXP 达到 200');
    expect(gymRequirementText(must(gymById(25)))).toContain("Cha Cha's");
    expect(gymRequirementText(must(gymById(25)))).toContain('防御+敏捷 比 力量+速度 高 25% 以上');
    expect(gymRequirementText(must(gymById(27)))).toContain('力量 比第二高属性高 25% 以上');
    expect(gymRequirementText(must(gymById(31)))).toContain('Xanax + Ecstasy 合计不超过 150');
    expect(gymRequirementText(must(gymById(32)))).toContain('仅限邀请');
    // 条件句（不含前置馆）单独给「门槛：…」一栏用，避免与前置馆状态重复
    expect(gymConditionText(must(gymById(25)))).toBe('防御+敏捷 比 力量+速度 高 25% 以上');
    expect(gymConditionText(must(gymById(31)))).not.toContain('Last Round');
    expect(gymConditionText(must(gymById(24)))).toContain('Gym EXP 达到 106,305');
  });
});

describe('专业馆门槛实时判定（evaluateGymReq）', () => {
  // 1–24 全解锁（含 Cha Cha's #20 / Last Round #22 / George's #24 三个前置馆）
  const unlocked20 = [...Array(24).keys()].map((i) => i + 1);

  it('标准馆：已解锁 → 满足；未解锁 → 不满足并给出 EXP 门槛；列表缺失 → 判不了', () => {
    const gym = must(gymById(24));                            // George's
    expect(evaluateGymReq(gym, { stats: null, drugs: null, unlockedIds: unlocked20 }).met).toBe(true);
    const locked = evaluateGymReq(gym, { stats: null, drugs: null, unlockedIds: [1] });
    expect(locked.met).toBe(false);
    expect(locked.detail).toContain('106,305');
    expect(evaluateGymReq(gym, { stats: null, drugs: null, unlockedIds: null }).met).toBeNull();
  });

  it('ratio：力量+速度 达标 → 满足，差多少说清楚（Frontline）', () => {
    const gym = must(gymById(26));                            // 需 力量+速度 比 防御+敏捷 高 25%
    const ok = evaluateGymReq(gym, { stats: stats(300, 100, 300, 100), drugs: null, unlockedIds: unlocked20 });
    expect(ok.met).toBe(true);
    expect(ok.detail).toContain('已解锁');
    const bad = evaluateGymReq(gym, { stats: stats(300, 300, 300, 300), drugs: null, unlockedIds: unlocked20 });
    expect(bad.met).toBe(false);
    expect(bad.detail).toContain('差');
  });

  it('ratio：前置馆未解锁 → 直接不满足，先说前置馆', () => {
    const gym = must(gymById(25));                            // Balboas 需要 Cha Cha's
    const r = evaluateGymReq(gym, { stats: stats(1e9, 1e9, 1e9, 1e9), drugs: null, unlockedIds: [1, 2] });
    expect(r.met).toBe(false);
    expect(r.detail).toContain("Cha Cha's");
    expect(r.detail).toContain('未解锁');
  });

  it('peak：该属性要比第二高属性高 25%（Gym 3000）', () => {
    const gym = must(gymById(27));
    const ok = evaluateGymReq(gym, { stats: stats(2e9, 1e9, 5e8, 5e8), drugs: null, unlockedIds: unlocked20 });
    expect(ok.met).toBe(true);
    const bad = evaluateGymReq(gym, { stats: stats(1e9, 1e9, 5e8, 5e8), drugs: null, unlockedIds: unlocked20 });
    expect(bad.met).toBe(false);
    expect(bad.detail).toContain('第二高');
  });

  it('drugs：Xanax+Ecstasy 终身累计超 150 → 不满足且说明已超（SSL）', () => {
    const gym = must(gymById(31));
    const ok = evaluateGymReq(gym, { stats: null, drugs: { xan: 140, ext: 9 }, unlockedIds: unlocked20 });
    expect(ok.met).toBe(true);
    expect(ok.detail).toContain('还剩 1 颗');
    const bad = evaluateGymReq(gym, { stats: null, drugs: { xan: 1011, ext: 29 }, unlockedIds: unlocked20 });
    expect(bad.met).toBe(false);
    expect(bad.detail).toContain('已超 890 颗');
    expect(evaluateGymReq(gym, { stats: null, drugs: null, unlockedIds: unlocked20 }).met).toBeNull();
  });

  it('四维全 0 / 无数据 → 判不了就返回 null，不误判「不满足」', () => {
    const gym = must(gymById(26));
    expect(evaluateGymReq(gym, { stats: stats(0, 0, 0, 0), drugs: null, unlockedIds: unlocked20 }).met).toBeNull();
    expect(evaluateGymReq(gym, { stats: null, drugs: null, unlockedIds: unlocked20 }).met).toBeNull();
  });

  it('自动加入与邀请制：一个恒满足，一个恒判不了', () => {
    expect(evaluateGymReq(must(gymById(1)), { stats: null, drugs: null, unlockedIds: null }).met).toBe(true);
    expect(evaluateGymReq(must(gymById(33)), { stats: null, drugs: null, unlockedIds: null }).met).toBe(true);
    expect(evaluateGymReq(must(gymById(32)), { stats: null, drugs: null, unlockedIds: null }).met).toBeNull();
  });
});
