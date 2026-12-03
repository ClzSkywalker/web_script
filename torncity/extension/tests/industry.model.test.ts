// 行业分析 · 纯函数契约（技术文档 §10.1）
// 全部断言只看模型层，不碰 DB/网络/DOM：算法改了这里先红，是回归的第一道闸。
import { describe, expect, it } from 'vitest';
import {
  FULL_RATIO, aggregateWeek, analyzeIndustry, computeThresholds, costBreakdown, defaultCostConfig,
  diffSnapshots, fillRate, fullCost, paybackWeeks, sortByKey, starDistribution, starOf,
  medianOfEarning, tierCost, tierEmployees, weekKeyUTC, type IndustryCompany,
} from '../lib/industry';import { must } from './must';


let seq = 0;
/** 造公司行：只关心收入与星级，其余字段给安全默认值 */
function co(incomeWeekly: number, rating: number, extra: Partial<IndustryCompany> = {}): IndustryCompany {
  seq += 1;
  return {
    key: `37:${seq}`, typeId: 37, id: 900000 + seq, name: `Co ${seq}`,
    rating, incomeDaily: Math.round(incomeWeekly / 7), incomeWeekly,
    customersDaily: 10, customersWeekly: 70, hired: 5, capacity: 10, daysOld: 100,
    directorId: 1000 + seq, directorName: `D${seq}`, applicationsAllowed: false, syncedAt: 0,
    ...extra,
  };
}

describe('周键（全 UTC）', () => {
  it('周一 00:00 UTC 与同周周日都落到同一个周一', () => {
    expect(weekKeyUTC(Date.UTC(2026, 10, 30, 0, 0, 0))).toBe('2026-11-30');   // 周一
    expect(weekKeyUTC(Date.UTC(2026, 11, 6, 23, 59, 59))).toBe('2026-11-30'); // 同周周日
  });

  it('跨年周归到上一年最后那个周一', () => {
    expect(weekKeyUTC(Date.UTC(2027, 0, 1, 12))).toBe('2026-12-28');          // 2027-01-01 是周五
  });
});

describe('星级归一', () => {
  it('负数/空值按 0，超 10 按 10，小数四舍五入', () => {
    expect(starOf(-1)).toBe(0);
    expect(starOf(null)).toBe(0);
    expect(starOf(undefined)).toBe(0);
    expect(starOf(12)).toBe(10);
    expect(starOf(5.6)).toBe(6);
  });
});

describe('星级分布', () => {
  it('空输入 → 11 档全 0，不抛错', () => {
    const d = starDistribution([]);
    expect(d).toHaveLength(11);
    expect(d.every((b) => b.count === 0 && b.share === 0)).toBe(true);
    expect(d[0].star).toBe(10);
    expect(d[10].star).toBe(0);
  });

  it('单公司 5★：只有该档有值', () => {
    const d = starDistribution([co(1000, 5)]);
    const b5 = must(d.find((b) => b.star === 5));
    expect(b5.count).toBe(1);
    expect(b5.share).toBe(1);
    expect(b5.minWeekly).toBe(1000);
    expect(b5.maxWeekly).toBe(1000);
  });

  it('越界评级被归并到 0 / 10', () => {
    const d = starDistribution([co(10, -3), co(20, 99)]);
    expect(must(d.find((b) => b.star === 0)).count).toBe(1);
    expect(must(d.find((b) => b.star === 10)).count).toBe(1);
  });
});

describe('晋升门槛', () => {
  it('空输入 → 10 行全 null，不抛错', () => {
    const rows = computeThresholds([]);
    expect(rows).toHaveLength(10);
    expect(rows.every((r) => r.thresholdWeekly === null && r.thresholdRank === null)).toBe(true);
  });

  it('样本过少（< 10 家）→ 门槛全 null 且给降级原因', () => {
    const rows = computeThresholds([co(5000, 5)]);
    expect(rows.every((r) => r.thresholdWeekly === null)).toBe(true);
    expect(rows[0].credibilityReasons[0]).toContain('样本过少');
  });

  it('全 0 收入 → 门槛全 null，不出现 0 或负数', () => {
    const cs = Array.from({ length: 20 }, () => co(0, 3));
    const rows = computeThresholds(cs);
    expect(rows.every((r) => r.thresholdWeekly === null || r.thresholdWeekly > 0)).toBe(true);
    expect(rows.every((r) => r.thresholdWeekly === null)).toBe(true);
  });

  it('占位者顺延：高收入但低星的公司占住名额区间，分界排名后移', () => {
    // cnt[10]=2 → 10★ 名额 = 排名 1..2；但第 2 名是 3★（高收入低星），本周最多涨到 4★
    const cs: IndustryCompany[] = [
      co(100, 10), co(99, 3), co(98, 10),
      ...Array.from({ length: 97 }, (_, i) => co(97 - i, 8)),
    ];
    const row910 = must(computeThresholds(cs).find((r) => r.fromStar === 9));
    expect(row910.quotaFrom).toBe(1);
    expect(row910.quotaTo).toBe(2);            // 名额区间 = 当前 ≥10★ 的公司数
    expect(row910.blockers).toBe(1);           // 区间内 1 家星级 < 9
    expect(row910.thresholdRank).toBe(3);      // 2 + 1：真实分界后移一位
    expect(row910.thresholdWeekly).toBe(98);   // 顺延后第 3 名的收入
  });

  it('某档 0 家 → 该行 null 且可信度 low', () => {
    const cs = [co(100, 10), co(90, 9), ...Array.from({ length: 30 }, (_, i) => co(80 - i, 5))];
    const row = must(computeThresholds(cs).find((r) => r.fromStar === 7));  // 8★ 名额 = 0
    expect(row.thresholdWeekly).toBeNull();
    expect(row.credibility).toBe('low');
  });

  it('不变量：名额区间合法、门槛排名不小于区间上界、门槛恒正', () => {
    const cs = buildIndustry(400);
    const rows = computeThresholds(cs);
    for (const r of rows) {
      expect(r.quotaFrom).toBeGreaterThanOrEqual(1);
      expect(r.quotaTo).toBeLessThanOrEqual(cs.length);
      if (r.thresholdRank != null) {
        expect(r.thresholdRank).toBeGreaterThanOrEqual(r.quotaTo);
        expect(r.thresholdWeekly).toBeGreaterThan(0);
      }
    }
  });

  it('门槛随星级下降单调不增（正常分布）', () => {
    const rows = computeThresholds(buildIndustry(400)).filter((r) => r.thresholdWeekly != null);
    for (let i = 1; i < rows.length; i++) {
      expect(must(rows[i].thresholdWeekly)).toBeLessThanOrEqual(must(rows[i - 1].thresholdWeekly));
    }
  });

  it('可信度三档：小样本 low、中样本 mid、大样本 high', () => {
    const small = computeThresholds(buildIndustry(40));
    const mid = computeThresholds(buildIndustry(120));
    const big = computeThresholds(buildIndustry(400));
    expect(small.every((r) => r.credibility === 'low')).toBe(true);
    expect(mid.some((r) => r.credibility === 'mid' || r.credibility === 'high')).toBe(true);
    expect(big.some((r) => r.credibility === 'high')).toBe(true);
  });

  it('降级原因非空（low 行必须能解释为什么）', () => {
    const rows = computeThresholds(buildIndustry(40));
    const withThreshold = rows.filter((r) => r.thresholdWeekly != null && r.credibility !== 'high');
    expect(withThreshold.length).toBeGreaterThan(0);
    expect(withThreshold.every((r) => r.credibilityReasons.length > 0)).toBe(true);
  });
});

/** 造一个"像样"的行业：收入长尾 + 星级大致随排名递减 */
function buildIndustry(n: number): IndustryCompany[] {
  const out: IndustryCompany[] = [];
  for (let i = 0; i < n; i++) {
    const pctRank = i / n;
    const star = pctRank < 0.12 ? 10 : pctRank < 0.25 ? 9 : pctRank < 0.45 ? 8 : pctRank < 0.65 ? 7 : pctRank < 0.8 ? 6 : 5;
    out.push(co(Math.round(1e6 * Math.pow(n - i, 1.4)), star));
  }
  return out;
}

describe('聚合与差分', () => {
  it('差分：新增 / 消失 / 换导演；空 prev 时全空', () => {
    const a = co(100, 5, { id: 1, directorId: 10 });
    const b = co(90, 5, { id: 2, directorId: 20 });
    const c = co(80, 5, { id: 3, directorId: 30 });
    const b2 = { ...b, directorId: 21 };
    const d = co(70, 5, { id: 4, directorId: 40 });

    const diff = diffSnapshots([a, b, c], [a, b2, d]);
    expect(diff.added).toEqual([4]);
    expect(diff.removed).toEqual([3]);
    expect(diff.directorChanges).toEqual([2]);

    expect(diffSnapshots([], [a])).toEqual({ added: [], removed: [], directorChanges: [] });
  });

  it('聚合：中位数取上半、质量问题计数、填充率', () => {
    const cs = [co(10, 5), co(20, 5), co(30, -1), co(40, 5, { incomeWeekly: 0 })];
    const row = aggregateWeek(cs, { typeId: 37, week: '2026-11-30', companiesTimestamp: 1, syncedAt: 2 }, diffSnapshots([], cs));
    expect(row.incomeMedian).toBe(20);        // 排序 [0,10,20,30] → 索引 2
    expect(row.active).toBe(4);
    expect(row.dataQuality).toBe(2);          // rating=-1 一条 + income=0 一条
    expect(row.added).toBe(0);
    expect(row.tenStar).toBe(0);
  });

  it('0 收入公司不参与中位（花店类行业 76% 是空壳，计入会把中位压成 $0）', () => {
    const cs = [co(0, 5), co(0, 5), co(0, 5), co(100, 5), co(300, 5)];
    const row = aggregateWeek(cs, { typeId: 3, week: '2026-11-30', companiesTimestamp: 1, syncedAt: 2 }, diffSnapshots([], cs));
    expect(row.incomeMedian).toBe(300);          // 正收入 [100,300] 的上半中位
    expect(row.zeroIncome).toBe(3);
    expect(row.incomeAvg).toBe(80);              // 平均仍按全量（含 0）口径
    expect(row.incomeTotal).toBe(400);

    const a = analyzeIndustry(cs);
    expect(a.medianIncome).toBe(300);
    expect(medianOfEarning([0, 0, 50])).toBe(50);
  });

  it('填充率：容量为 0 时 rate=null，不除零', () => {
    expect(fillRate([{ hired: 3, capacity: 0 }]).rate).toBeNull();
    expect(fillRate([]).rate).toBeNull();
    expect(fillRate([{ hired: 3, capacity: 4 }]).rate).toBeCloseTo(0.75);
  });
});

describe('成本与派生', () => {
  it('人数阶梯与实测一致（PSF 6 / Adult 4 / Fitness 8）', () => {
    const ladder = (n: number) => Array.from({ length: 7 }, (_, i) => tierEmployees(n, i));
    expect(ladder(6)).toEqual([6, 7, 9, 10, 12, 13, 15]);
    expect(ladder(4)).toEqual([4, 5, 6, 7, 8, 9, 10]);
    expect(ladder(8)).toEqual([8, 10, 12, 14, 16, 18, 20]);
  });

  it('升满倍率 = 4.675，且分项之和等于合计', () => {
    expect(FULL_RATIO).toBeCloseTo(4.675, 10);
    const cost = 950_000_000;
    expect(fullCost(cost)).toBe(Math.round(cost * 4.675));

    const cfg = { ...defaultCostConfig(), size: 6, staff: 6, wh: 6 };
    const b = costBreakdown(cfg, cost, null);
    expect(b.total).toBe(b.base + b.size + b.staff + b.wh + b.stocks);
    expect(b.base + b.size + b.staff + b.wh).toBe(fullCost(cost));
  });

  it('默认配置合计 = 启动成本', () => {
    const b = costBreakdown(defaultCostConfig(), 500_000, null);
    expect(b.total).toBe(500_000);
  });

  it('股票加成按持股数 × 现价；取不到价按 0', () => {
    const cfg = { ...defaultCostConfig(), tgp: true, tcp: true };
    const withPrices = costBreakdown(cfg, 1e6, { TGP: 100, TCP: 50, SYS: null, ts: 0 });
    expect(withPrices.stocks).toBe(2_500_000 * 100 + 1_000_000 * 50);
    expect(costBreakdown(cfg, 1e6, null).stocks).toBe(0);
  });

  it('档位价格 = 启动成本 × 比例', () => {
    expect(tierCost(1000, 'size', 1)).toBe(100);
    expect(tierCost(1000, 'staff', 6)).toBe(150);
    expect(tierCost(1000, 'wh', 6)).toBe(300);
  });

  it('回本周数为 null 而不是 Infinity', () => {
    expect(paybackWeeks(4.44e9, 149.9e6)).toBeCloseTo(29.6, 0);
    expect(paybackWeeks(4.44e9, 0)).toBeNull();
  });
});

describe('排序', () => {
  it('三态：dir=0 原序、1 升、2 降；字符串按 locale', () => {
    const rows = [{ k: 'b', n: 2 }, { k: 'a', n: 1 }, { k: 'c', n: 3 }];
    expect(sortByKey(rows, 'n', 0)).toBe(rows);
    expect(sortByKey(rows, 'n', 1).map((r) => r.n)).toEqual([1, 2, 3]);
    expect(sortByKey(rows, 'n', 2).map((r) => r.n)).toEqual([3, 2, 1]);
    expect(sortByKey(rows, 'k', 1).map((r) => r.k)).toEqual(['a', 'b', 'c']);
  });
});

describe('analyzeIndustry 汇总一致性', () => {
  it('分布公司数之和 = 活跃数；均价/中位与聚合口径一致', () => {
    const cs = buildIndustry(200);
    const a = analyzeIndustry(cs);
    expect(a.distribution.reduce((s, b) => s + b.count, 0)).toBe(cs.length);
    expect(a.tenStar).toBe(must(a.distribution.find((b) => b.star === 10)).count);
    expect(a.thresholds).toHaveLength(10);
    expect(a.avgIncome).toBeGreaterThan(0);
  });
});
