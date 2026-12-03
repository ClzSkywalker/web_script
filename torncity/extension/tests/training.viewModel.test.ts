// 训练规划 · 视图模型单测（审核 R2）：天数/费用/门槛/对账全部是纯函数，Node 直测。
// 之前这些逻辑只活在 views/TrainingView.vue 的 computed 里，只有「打开页面」才验证得到。
import { describe, it, expect } from 'vitest';
import { GYM_TABLE, gymDots } from '../lib/training';
import {
  autoGymNameOf, bonusByStatOf, costPerDayOf, effectiveGymOf, etaOf, fastestOf, focusBandOf,
  focusPlanOf, gymRowsOf, happyNextOf, happyPlanOf, histRowsOf, issuesOf, latestOf, measLineOf,
  moneyShort, nextPerTrainOf, noForecastReasonOf, plansOf, reqStateText, selectedRowOf,
  selectedWarnOf, simGymOf, statsOf, validOf, xanNoteOf,
} from '../lib/training';
import type { TrainingSnapshot, TrainingViewParams } from '../lib/training';

const T = 1_700_000_000;

function snap(patch: Partial<TrainingSnapshot> = {}): TrainingSnapshot {
  return {
    date: '2026-12-03', ts: T * 1000,
    strength: 269_389_813, defense: 180_000_000, speed: 282_200_000, dexterity: 150_000_000,
    happyCur: 4606, happyMax: 5025, energyMax: 150, xantaken: 40, exttaken: 0, donator: 0, gymId: null,
    ...patch,
  };
}

function params(patch: Partial<TrainingViewParams> = {}): TrainingViewParams {
  return {
    gymId: null, dailyEnergy: 1500, xans: 3, refill: true, happyOverride: null, extraMultPct: 0,
    bonusOverrides: {}, utilizationPct: 100, customTargets: {}, xanPriceManual: null, pointPriceManual: null,
    ...patch,
  };
}

const gymInfo = (patch: Partial<Parameters<typeof autoGymNameOf>[0]> = {}) => ({
  gymId: GYM_TABLE[0].id, gymName: GYM_TABLE[0].name, unlockedIds: null,
  perkMult: null, perkHits: null, perkRaw: null, ...patch,
});

const NO_BONUS = { strength: 1, defense: 1, speed: 1, dexterity: 1 };

describe('viewModel · 基础量与健身房识别', () => {
  it('latestOf / validOf / statsOf：四维全 0 视为无效快照', () => {
    expect(latestOf([])).toBeNull();
    const zero = snap({ strength: 0, defense: 0, speed: 0, dexterity: 0 });
    expect(validOf(zero)).toBe(false);
    expect(validOf(snap())).toBe(true);
    expect(statsOf(snap()).speed).toBe(282_200_000);
  });

  it('effectiveGymOf：自动（null）跟随 /user/gym；未识别 → null', () => {
    expect(effectiveGymOf(params(), gymInfo())?.id).toBe(GYM_TABLE[0].id);
    expect(effectiveGymOf(params({ gymId: GYM_TABLE[1].id }), gymInfo())?.id).toBe(GYM_TABLE[1].id);
    expect(effectiveGymOf(params(), gymInfo({ gymId: 99999 }))).toBeNull();
  });

  it('simGymOf：点选别家馆才算「模拟中」', () => {
    expect(simGymOf(params(), gymInfo())).toBeNull();
    expect(simGymOf(params({ gymId: GYM_TABLE[0].id }), gymInfo())).toBeNull();
    expect(simGymOf(params({ gymId: GYM_TABLE[1].id }), gymInfo())?.id).toBe(GYM_TABLE[1].id);
  });

  it('autoGymNameOf：取 v2 名字，缺了退回表名，再缺「未识别」', () => {
    expect(autoGymNameOf(gymInfo({ gymName: 'Frontline Fitness' }))).toBe('Frontline Fitness');
    expect(autoGymNameOf(gymInfo({ gymName: null }))).toBe(GYM_TABLE[0].name);
    expect(autoGymNameOf(gymInfo({ gymId: 99999, gymName: null }))).toBe('未识别');
  });
});

describe('viewModel · Happy 与单枪增益', () => {
  it('happyNextOf 取当前、happyPlanOf 取满状态；手填优先', () => {
    expect(happyNextOf(snap(), params())).toBe(4606);
    expect(happyPlanOf(snap(), params())).toBe(5025);
    expect(happyNextOf(snap(), params({ happyOverride: 1234 }))).toBe(1234);
    expect(happyPlanOf(snap(), params({ happyOverride: 1234 }))).toBe(1234);
  });

  it('nextPerTrainOf：与该馆 dots / 能量一致；不可练 → 0', () => {
    const gym = GYM_TABLE[0];
    const g = nextPerTrainOf(snap(), gym, 'strength', 4606, NO_BONUS);
    expect(g).toBeGreaterThan(0);
    const band = focusBandOf(g, 'strength');
    expect(band && band.hi).toBeGreaterThan(g);
    expect(band && band.lo).toBeLessThan(g);
    expect(nextPerTrainOf(snap(), null, 'strength', 4606, NO_BONUS)).toBe(0);
  });
});

describe('viewModel · 四维计划与对账', () => {
  it('plansOf：有馆时四维各自出天数；无馆 → 全 null', () => {
    const gym = GYM_TABLE[0];
    const plans = plansOf({ snapshot: snap(), gym, happy: 4606, bonusByStat: NO_BONUS, params: params() });
    expect(plans.length).toBe(4);
    const fp = focusPlanOf(plans, 'speed');
    expect(fp?.stat).toBe('speed');
    expect(fastestOf(plans)).toBe(Math.min(...plans.filter((p) => p.days != null && p.days > 0).map((p) => p.days as number)));
    const none = plansOf({ snapshot: snap(), gym: null, happy: 4606, bonusByStat: NO_BONUS, params: params() });
    expect(none.every((p) => p.days == null)).toBe(true);
  });

  it('noForecastReasonOf：三种不可预测原因分开说', () => {
    expect(noForecastReasonOf(null, 1, 1500)).toContain('未识别');
    expect(noForecastReasonOf(GYM_TABLE[0], 0, 1500)).toContain('不能训练');
    expect(noForecastReasonOf(GYM_TABLE[0], 1, 0)).toContain('每日能量');
    expect(noForecastReasonOf(GYM_TABLE[0], 1, 1500)).toBe('数据不足');
  });

  it('measLineOf：无效快照不出对账行；有样本时带天数区间', () => {
    const gym = GYM_TABLE[0];
    const plans = plansOf({ snapshot: snap(), gym, happy: 4606, bonusByStat: NO_BONUS, params: params() });
    const fmt = (n: unknown) => String(Math.round(Number(n)));
    expect(measLineOf({ snapshots: [snap()], valid: false, focus: 'speed', plan: focusPlanOf(plans, 'speed'), params: params(), drift: null, fmtShort: fmt })).toBe('');
    const s2 = snap({ ts: (T + 86_400) * 1000, speed: 283_000_000 });
    const line = measLineOf({ snapshots: [snap(), s2], valid: true, focus: 'speed', plan: focusPlanOf(plans, 'speed'), params: params(), drift: null, fmtShort: fmt });
    expect(line).toContain('实测日均');
    expect(line).toContain('外推');
  });

  it('etaOf：0/缺省 → —；有天数 → 本地日历日期', () => {
    expect(etaOf(undefined, T * 1000)).toBe('—');
    expect(etaOf(0, T * 1000)).toBe('—');
    expect(etaOf(1, Date.UTC(2026, 11, 3, 12))).toBe('2026-12-04');
  });

  it('histRowsOf：倒序 + 相邻差值（首行无 Δ）', () => {
    const rows = histRowsOf([snap(), snap({ ts: (T + 86_400) * 1000, speed: 283_000_000 })], 'speed');
    expect(rows[0].delta).toBe(800_000);
    expect(rows[rows.length - 1].delta).toBeNull();
  });
});

describe('viewModel · 经济与 xan', () => {
  it('costPerDayOf：xan 数 × 单价 + refill 点数 × 点数单价', () => {
    const p = params({ xans: 3, refill: false });
    expect(costPerDayOf({ params: p, xanPrice: 600_000, pointPrice: 40_000, refillPoints: 30 })).toBe(1_800_000);
    expect(costPerDayOf({ params: params({ xans: 0, refill: false }), xanPrice: 600_000, pointPrice: 40_000, refillPoints: 30 })).toBe(0);
  });

  it('xanNoteOf：不耗 xan / 余额内 / 超额 / 已稳态 四种口径', () => {
    const fmtInt = (n: unknown) => String(Math.round(Number(n)));
    expect(xanNoteOf({ xans: 0, days: 10, xantaken: 0, fmtInt })).toContain('纯自然回复');
    expect(xanNoteOf({ xans: 3, days: 5, xantaken: 40, fmtInt })).toContain('安全余额内');
    expect(xanNoteOf({ xans: 3, days: 999, xantaken: 40, fmtInt })).toContain('强制过量');
    expect(xanNoteOf({ xans: 3, days: 5, xantaken: 150, fmtInt })).toContain('稳态');
  });

  it('issuesOf：只在异常时产出（全 0 快照 / 无馆 / 缺价）', () => {
    expect(issuesOf({ latest: snap(), valid: true, gym: GYM_TABLE[0], xan: 1, point: 1 })).toEqual([]);
    const out = issuesOf({ latest: snap({ strength: 0, defense: 0, speed: 0, dexterity: 0 }), valid: false, gym: null, xan: null, point: null });
    expect(out.length).toBe(4);
  });
});

describe('viewModel · 健身房选择表与文案', () => {
  it('gymRowsOf：首行「自动 · 当前」、点选行标 selected/sim、未解锁行带结论', () => {
    const rows = gymRowsOf({
      gymInfo: gymInfo({ unlockedIds: [GYM_TABLE[1].id] }),
      params: params({ gymId: GYM_TABLE[2]?.id ?? GYM_TABLE[1].id }),
      stats: statsOf(snap()), drugs: { xan: 40, ext: 0 }, autoName: GYM_TABLE[0].name,
    });
    expect(rows[0].id).toBeNull();
    expect(rows[0].name).toContain('自动 · 当前');
    expect(rows[0].isCurrent).toBe(true);
    const selected = selectedRowOf(rows);
    expect(selected).not.toBeNull();
    expect(selected?.selected).toBe(true);
    expect(rows.some((r) => r.sim)).toBe(true);
    const locked = rows.find((r) => !r.unlocked);
    expect(locked?.note).toContain('$');
  });

  it('moneyShort：0 → 免费；b/m/k 紧凑；reqStateText 两种馆分开说', () => {
    expect(moneyShort(0)).toBe('免费');
    expect(moneyShort(1_000_000_000)).toBe('$1b');
    expect(moneyShort(450_000_000)).toBe('$450m');
    expect(reqStateText(null)).toBe('门槛待判定');
    expect(reqStateText({ met: true, detail: '' }, true)).toBe('已解锁');
    expect(reqStateText({ met: false, detail: '' })).toBe('条件不达标');
  });

  it('selectedWarnOf：未解锁与「掉档会被踢」是两句不同的话', () => {
    const caveat = { met: false, detail: 'x' };
    const row = (unlocked: boolean) => ({
      key: 'k', id: 1, name: 'g', dots: null, energy: 10, special: true, unlocked,
      selected: true, isCurrent: false, sim: false, cost: 0, reqText: '', req: caveat, note: '',
    });
    expect(selectedWarnOf(row(true), GYM_TABLE[0])).toContain('会被踢出');
    expect(selectedWarnOf(row(false), GYM_TABLE[0])).toContain('还没解锁');
    expect(selectedWarnOf(row(true), null)).toBe('');
  });

  it('bonusByStatOf：勾选来源按属性连乘', () => {
    const rows = [{ id: 's', group: 'x', groupLabel: 'x', sourceName: 's', pct: 10, scope: 'speed', enabled: true, detected: false }];
    const m = bonusByStatOf(rows as never);
    expect(m.speed).toBeCloseTo(1.1, 6);
    expect(m.strength).toBe(1);
    expect(gymDots(GYM_TABLE[0], 'strength')).toBe(GYM_TABLE[0].dots.strength);
  });
});
