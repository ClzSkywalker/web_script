// 股票域 · 银行门槛纯函数（实测口径：需求 §5.3 / §10-3；技术文档 §4.4）
/* eslint-disable @typescript-eslint/no-non-null-assertion */
import { describe, expect, it } from 'vitest';
import {
  BANK_INTEREST_MERIT_ID, bankMeritLevel, effectiveApr, hurdleFromBank, parseBankRates, resolveHurdle,
} from '../lib/stocks';

describe('parseBankRates（/v2/torn/bank）', () => {
  it('按 days 升序、非法项过滤；实测样本', () => {
    const rates = parseBankRates({
      bank: [
        { days: 90, rate: 48.27 }, { days: 7, rate: 37.32 }, { days: 30, rate: 44.42 },
        { days: 60, rate: 42.35 }, { days: 14, rate: 37.03 }, { days: 0, rate: 1 }, { days: 5, rate: -1 },
      ],
    });
    expect(rates.map((r) => r.days)).toEqual([7, 14, 30, 60, 90]);
    expect(rates[4]).toEqual({ days: 90, rate: 48.27 });
    expect(parseBankRates(null)).toEqual([]);
    expect(parseBankRates({ bank: 'x' })).toEqual([]);
  });
});

describe('bankMeritLevel（/v2/user/merits：Bank Interest 的 merit id = 7）', () => {
  it('取 id=7 的 level 并钳制 0–10；缺失 → 0', () => {
    expect(BANK_INTEREST_MERIT_ID).toBe(7);
    expect(bankMeritLevel({ merits: { upgrades: [{ id: 1, level: 10 }, { id: 7, level: 10 }] } })).toBe(10);
    expect(bankMeritLevel({ merits: { upgrades: [{ id: 7, level: 3 }] } })).toBe(3);
    expect(bankMeritLevel({ merits: { upgrades: [{ id: 7, level: 99 }] } })).toBe(10);
    expect(bankMeritLevel({ merits: { upgrades: [{ id: 1, level: 10 }] } })).toBe(0);
    expect(bankMeritLevel(null)).toBe(0);
    expect(bankMeritLevel({ merits: {} })).toBe(0);
  });
});

describe('effectiveApr：base × (1 + 0.05 × merits) × (1 + 0.10 若 TCI)', () => {
  it('实测锚点：48.14% × 1.5 = 72.21%（10/10 merit，无 TCI）', () => {
    expect(effectiveApr(48.14, 10, false)).toBeCloseTo(72.21, 6);
    expect(effectiveApr(48.27, 0, false)).toBe(48.27);
    expect(effectiveApr(48.27, 10, true)).toBeCloseTo(48.27 * 1.5 * 1.1, 6);
    expect(effectiveApr(48.27, 0, true)).toBeCloseTo(53.097, 6);
    expect(effectiveApr(0, 10, true)).toBe(0);
    expect(effectiveApr(37.32, -3, false)).toBe(37.32); // 非法等级按 0
  });
});

describe('hurdleFromBank：取各期限有效 APR 最高', () => {
  const rates = [
    { days: 7, rate: 37.32 }, { days: 14, rate: 37.03 }, { days: 30, rate: 44.42 },
    { days: 60, rate: 42.35 }, { days: 90, rate: 48.27 },
  ];
  it('10/10 merit、无 TCI → 90 天 72.405%', () => {
    const h = hurdleFromBank(rates, 10, false)!;
    expect(h.days).toBe(90);
    expect(h.baseRatePct).toBe(48.27);
    expect(h.effectiveAprPct).toBeCloseTo(72.405, 3);
  });

  it('0 merit → 90 天 48.27%；空表 → null', () => {
    expect(hurdleFromBank(rates, 0, false)!.effectiveAprPct).toBe(48.27);
    expect(hurdleFromBank([], 10, false)).toBeNull();
    expect(hurdleFromBank([{ days: 7, rate: 0 }], 10, true)).toBeNull();
  });
});

describe('resolveHurdle：手填 / 银行 切换与回退', () => {
  it('手填用 manualThresholdPct；银行模式用银行值；银行缺失回退手填', () => {
    expect(resolveHurdle({ thresholdMode: 'manual', manualThresholdPct: 20 }, 72.41)).toBe(20);
    expect(resolveHurdle({ thresholdMode: 'bank', manualThresholdPct: 20 }, 72.41)).toBe(72.41);
    expect(resolveHurdle({ thresholdMode: 'bank', manualThresholdPct: 20 }, null)).toBe(20);
    expect(resolveHurdle({ thresholdMode: 'bank', manualThresholdPct: 20 }, 0)).toBe(20);
    expect(resolveHurdle({ thresholdMode: 'manual', manualThresholdPct: -5 }, null)).toBe(0);
  });
});
