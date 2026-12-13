// 经常性覆盖（lib/economy/recurring.ts）的回归测试。
// 口径依据 docs/经济收益/经常性覆盖-方案.md：31 天窗口、分红按天摊、房产三态、折算分母是覆盖天数。
import { describe, expect, it } from 'vitest';
import { buildRecurring, coverageLevel, fmtMul, DEFAULT_DONATOR_PER_MONTH, RECURRING_DAYS } from '../lib/economy/recurring';
import type { RecurringInput, RecurringItem } from '../lib/economy/recurring';
import { must } from './must';

const base = (over: Partial<RecurringInput> = {}): RecurringInput => ({
  coverDays: 31,
  cashRows: [],
  xanaxUsed: 0,
  donatorUsed: 0,
  properties: null,
  stocks: null,
  cityBank: null,
  xanaxPrice: null,
  donatorPrice: null,
  pointsPrice: null,
  manual: [],
  overrides: {},
  ...over,
});

const find = (list: RecurringItem[], id: string) => list.find((i) => i.id === id);

describe('经常性覆盖 · 工资停发', () => {
  const pay = [{ category: 'job_pay' as const, amount: 60_600 }];

  it('在职（没有离职记录）：窗口合计就是月额', () => {
    const r = buildRecurring(base({ cashRows: pay, wage: { jobPayAt: 1000, leftAt: null } }));
    expect(find(r.income, 'job_pay')?.amount).toBe(60_600);
    expect(find(r.income, 'job_pay')?.on).toBe(true);
  });

  it('离职晚于最后一次发薪：那几笔是历史工资，按 0 计且不进覆盖率', () => {
    const r = buildRecurring(base({ cashRows: pay, wage: { jobPayAt: 1000, leftAt: 2000 } }));
    const item = must(find(r.income, 'job_pay'));
    expect(item.amount).toBe(0);
    expect(item.on).toBe(false);
    expect(item.detail).toContain('当前没有岗位');
    expect(item.detail).toContain('60.6k');
    expect(r.sumIn).toBe(0);
  });

  it('当前岗位是公司 Director（不领工资）时，说明里点名岗位', () => {
    const r = buildRecurring(base({
      cashRows: pay,
      wage: { jobPayAt: 1000, leftAt: 2000 },
      job: { name: 'Pierce Heavens Drill', position: 'Director' },
    }));
    const item = must(find(r.income, 'job_pay'));
    expect(item.amount).toBe(0);
    expect(item.detail).toContain('Pierce Heavens Drill · Director');
    expect(item.detail).toContain('不领工资');
  });

  it('离职后重新入职发薪（发薪晚于离职）：照常计入', () => {
    const r = buildRecurring(base({ cashRows: pay, wage: { jobPayAt: 3000, leftAt: 2000 } }));
    expect(find(r.income, 'job_pay')?.amount).toBe(60_600);
    expect(r.sumIn).toBe(60_600);
  });

  it('公司工资用同一条离职线判定，互不影响', () => {
    const r = buildRecurring(base({
      cashRows: [{ category: 'company_pay', amount: 12_000 }, ...pay],
      wage: { jobPayAt: 1000, companyPayAt: 1500, leftAt: 2000 },
    }));
    expect(find(r.income, 'job_pay')?.amount).toBe(0);
    expect(find(r.income, 'company_pay')?.amount).toBe(0);
    expect(r.sumIn).toBe(0);
  });
});

describe('经常性覆盖 · 折算', () => {
  it('覆盖满 31 天时日志项不放大：窗口合计就是月额', () => {
    const r = buildRecurring(base({ cashRows: [{ category: 'job_pay', amount: 9_600_000 }] }));
    expect(find(r.income, 'job_pay')?.amount).toBe(9_600_000);
  });

  it('覆盖不满时按「合计 × 31 ÷ 覆盖天数」折算，而不是按该项出现几天', () => {
    const r = buildRecurring(base({
      coverDays: 12,
      cashRows: [{ category: 'offshore_interest', amount: 1_200_000 }],
    }));
    expect(find(r.income, 'offshore_interest')?.amount).toBe(3_100_000);
  });

  it('银行利息优先取定存（利息 ÷ 存期 × 31），定存缺失才退回日志', () => {
    const withBank = buildRecurring(base({ cityBank: { profit: 356_200_000, duration: 90 } }));
    expect(Math.round(must(find(withBank.income, 'bank_interest')).amount)).toBe(122_691_111);
    const noBank = buildRecurring(base({ cashRows: [{ category: 'bank_interest', amount: 8_400_000 }] }));
    expect(find(noBank.income, 'bank_interest')?.amount).toBe(8_400_000);
  });
});

describe('经常性覆盖 · 股票分红按天摊', () => {
  it('每只达标股 = 现金奖励 ÷ 分红周期 × 31（7 天周期摊 4.43 次）', () => {
    const r = buildRecurring(base({
      stocks: [
        { id: 5, sym: 'IOU', shares: 3_000_000, need: 3_000_000, freq: 31, perValue: 12_000_000, kind: 'cash', note: '现金' },
        { id: 0, sym: 'FAST', shares: 1_000, need: 1_000, freq: 7, perValue: 7_000_000, kind: 'cash', note: '现金' },
      ],
    }));
    // 12m/31*31 + 7m/7*31
    expect(Math.round(must(find(r.income, 'stock_dividend')).amount)).toBe(43_000_000);
  });

  it('物品类分红按当前估值折成钱（`1x Drug Pack` 这类）', () => {
    const r = buildRecurring(base({
      stocks: [
        { id: 16, sym: 'SYM', shares: 500_000, need: 500_000, freq: 7, perValue: 2_450_000, kind: 'item', note: '1x Drug Pack' },
        { id: 0, sym: 'PTS', shares: 10_000_000, need: 10_000_000, freq: 7, perValue: 335_000, kind: 'points', note: '100 点' },
      ],
    }));
    const it = must(find(r.income, 'stock_dividend'));
    expect(it.name).toContain('物品');
    expect(Math.round(it.amount)).toBe(Math.round((2_450_000 / 7 + 335_000 / 7) * RECURRING_DAYS));
    expect(it.breakdown?.map((b) => b.name)).toEqual(['SYM', 'PTS']);
  });

  it('持股不达标的股不计；加成类只进建议区', () => {
    const r = buildRecurring(base({
      stocks: [
        { id: 5, sym: 'IOU', shares: 100, need: 3_000_000, freq: 31, perValue: 12_000_000, kind: 'cash', note: '现金' },
        { id: 2, sym: 'TCI', shares: 2_000_000, need: 1_500_000, freq: 7, perValue: 0, kind: 'bonus', note: '10% bank interest bonus' },
      ],
    }));
    expect(find(r.income, 'stock_dividend')).toBeUndefined();
    expect(r.suggestions.map((s) => s.id)).toContain('stock_non_cash');
    expect(r.sumIn).toBe(0);
  });
});

describe('经常性覆盖 · 房产三态', () => {
  it('我出租的房算收入，按租约剩余天数截断', () => {
    const r = buildRecurring(base({
      properties: [
        { name: 'Island', mine: true, rented: true, forRent: false, costPerDay: 500_000, daysLeft: 10, upkeepPerDay: 0, users: 0, occupied: true },
      ],
    }));
    expect(find(r.income, 'property_rent_out')?.amount).toBe(5_000_000);
  });

  it('我租住的房算支出，合租默认按 used_by 人数平分', () => {
    const r = buildRecurring(base({
      properties: [
        { name: 'Private Island', mine: false, rented: true, forRent: false, costPerDay: 750_000, daysLeft: 83, upkeepPerDay: 352_500, users: 2, occupied: true },
      ],
    }));
    expect(must(find(r.cost, 'rent_in')).amount).toBe(750_000 * 0.5 * RECURRING_DAYS);
    // 租住房的设施 / 员工维护由租客承担，且合租同样按分摊（v0.8.4）
    expect(must(find(r.cost, 'property_upkeep')).amount).toBe(352_500 * 0.5 * RECURRING_DAYS);
  });

  it('手改分摊比例同时作用于租金与维护', () => {
    const r = buildRecurring(base({
      properties: [
        { name: 'Private Island', mine: false, rented: true, forRent: false, costPerDay: 750_000, daysLeft: 31, upkeepPerDay: 352_500, users: 2, occupied: true },
      ],
      overrides: { rentShare: 0.25 },
    }));
    expect(must(find(r.cost, 'rent_in')).amount).toBe(750_000 * 0.25 * RECURRING_DAYS);
    expect(must(find(r.cost, 'property_upkeep')).amount).toBe(352_500 * 0.25 * RECURRING_DAYS);
    expect(must(find(r.cost, 'property_upkeep')).detail).toContain('已按分摊系数');
    // 分摊系数是数字，不是「一半」这种文字：改 0.7 时显示也得跟着变
    expect(must(find(r.cost, 'property_upkeep')).qty).toBe(0.25);
    expect(must(find(r.cost, 'rent_in')).qty).toBe(0.25);
    expect(must(find(r.cost, 'rent_in')).detail).toContain('分摊系数 0.25');
  });

  it('分摊比例可以手改（人工值优先）', () => {
    const r = buildRecurring(base({
      properties: [
        { name: 'Villa', mine: false, rented: true, forRent: false, costPerDay: 100_000, daysLeft: 31, upkeepPerDay: 0, users: 2, occupied: true },
      ],
      overrides: { rentShare: 0.25 },
    }));
    expect(must(find(r.cost, 'rent_in')).amount).toBe(100_000 * 0.25 * RECURRING_DAYS);
    expect(must(find(r.cost, 'rent_in')).manual).toBe(true);
  });

  it('维护费用带明细（自有 / 租住 各一套）', () => {
    const r = buildRecurring(base({
      properties: [
        { name: 'Villa', mine: true, rented: false, forRent: false, costPerDay: 0, daysLeft: 0, upkeepPerDay: 350, users: 0, occupied: true },
        { name: 'Private Island', mine: false, rented: true, forRent: false, costPerDay: 750_000, daysLeft: 83, upkeepPerDay: 352_500, users: 2, occupied: true },
      ],
    }));
    const up = must(find(r.cost, 'property_upkeep'));
    expect(up.breakdown?.map((b) => b.name)).toEqual(['Villa', 'Private Island（租住）']);
    expect(up.breakdown?.reduce((s, b) => s + b.amount, 0)).toBe(up.amount);
  });

  it('股票分红带每只股的明细与持仓成本', () => {
    const r = buildRecurring(base({
      stocks: [
        { id: 5, sym: 'IOU', shares: 3_000_000, need: 3_000_000, freq: 31, perValue: 12_000_000, kind: 'cash', note: '现金', invested: 534_000_000 },
        { id: 6, sym: 'GRN', shares: 500_000, need: 500_000, freq: 31, perValue: 4_000_000, kind: 'cash', note: '现金', invested: 155_000_000 },
      ],
    }));
    const it = must(find(r.income, 'stock_dividend'));
    expect(it.amount).toBe(16_000_000);
    expect(it.invested).toBe(689_000_000);
    expect(it.detail).toContain('月回报');
    expect(it.breakdown?.map((b) => b.name)).toEqual(['IOU', 'GRN']);
    expect(it.breakdown?.reduce((s, b) => s + b.amount, 0)).toBe(it.amount);
  });

  it('自己房子的 upkeep 算维持消耗；空置在挂的进建议区', () => {
    const r = buildRecurring(base({
      properties: [
        { name: 'Villa', mine: true, rented: false, forRent: true, costPerDay: 71, daysLeft: 0, upkeepPerDay: 350, users: 0, occupied: true },
      ],
    }));
    expect(must(find(r.cost, 'property_upkeep')).amount).toBe(350 * RECURRING_DAYS);
    const sugg = r.suggestions.find((s) => s.id === 'property_for_rent');
    expect(sugg?.kind).toBe('in');
    expect(Math.round(must(sugg).amount)).toBe(71 * RECURRING_DAYS);
  });
});

describe('经常性覆盖 · 用量与消耗', () => {
  it('Xanax 用量优先用实测日耗，手改后以手改为准', () => {
    const measured = buildRecurring(base({ xanaxUsed: 93, xanaxPrice: 1_000_000 }));
    expect(must(find(measured.cost, 'xanax')).amount).toBe(3 * 1_000_000 * RECURRING_DAYS);
    const manual = buildRecurring(base({ xanaxUsed: 93, xanaxPrice: 1_000_000, overrides: { xanaxPerDay: 5 } }));
    expect(must(find(manual.cost, 'xanax')).amount).toBe(5 * 1_000_000 * RECURRING_DAYS);
    expect(must(find(manual.cost, 'xanax')).manual).toBe(true);
  });

  it('没有实测用量时按默认 3 支/日；缺估值则金额为 0 但不隐藏该项', () => {
    const r = buildRecurring(base());
    const xan = must(find(r.cost, 'xanax'));
    expect(xan.qty).toBe(3);
    expect(xan.amount).toBe(0);
    expect(xan.detail).toContain('缺少 Xanax 估值');
  });

  it('捐赠礼包：每 31 天几个 × 当前估值（一个礼包正好管满整个窗口）', () => {
    const measured = buildRecurring(base({ donatorUsed: 2, donatorPrice: 25_000_000 }));
    const row = must(find(measured.cost, 'donator_pack'));
    expect(row.qty).toBe(2);
    expect(row.amount).toBe(2 * 25_000_000);
    expect(row.source).toBe('用量 × 单价');
    expect(row.detail).toContain('窗口实测');
    expect(measured.sumOut).toBe(2 * 25_000_000);
  });

  it('捐赠礼包：窗口内没开过就按默认 1 个/31 天，并在行内写明是默认', () => {
    const r = buildRecurring(base({ donatorPrice: 25_000_000 }));
    const row = must(find(r.cost, 'donator_pack'));
    expect(row.qty).toBe(DEFAULT_DONATOR_PER_MONTH);
    expect(row.amount).toBe(DEFAULT_DONATOR_PER_MONTH * 25_000_000);
    expect(row.source).toBe('默认');
    expect(row.detail).toContain('窗口内没开过礼包');
  });

  it('捐赠礼包：用量按覆盖天数折算（样本 15 天开了 1 个 → 每月约 2.07 个），手改后以手改为准', () => {
    const half = buildRecurring(base({ coverDays: 15, donatorUsed: 1, donatorPrice: 25_000_000 }));
    expect(must(find(half.cost, 'donator_pack')).amount).toBeCloseTo((31 / 15) * 25_000_000, 0);
    const manual = buildRecurring(base({ donatorUsed: 1, donatorPrice: 25_000_000, overrides: { donatorPerMonth: 3 } }));
    const row = must(find(manual.cost, 'donator_pack'));
    expect(row.amount).toBe(3 * 25_000_000);
    expect(row.manual).toBe(true);
  });

  it('捐赠礼包缺估值时金额 0 但不隐藏该项；关掉后退出分母', () => {
    const noPrice = buildRecurring(base());
    const row = must(find(noPrice.cost, 'donator_pack'));
    expect(row.amount).toBe(0);
    expect(row.detail).toContain('缺少礼包估值');
    const off = buildRecurring(base({ donatorUsed: 1, donatorPrice: 25_000_000, overrides: { off: ['donator_pack'] } }));
    expect(must(find(off.cost, 'donator_pack')).on).toBe(false);
    expect(off.sumOut).toBe(0);
  });

  it('Energy / Nerve refill 固定 30 点/日 × 点数单价（官方规则：一天一次、每次 30 点，不读实测）', () => {
    const r = buildRecurring(base({ pointsPrice: 3_100 }));
    for (const id of ['energy_refill', 'nerve_refill'] as const) {
      const row = must(find(r.cost, id));
      expect(row.qty).toBe(30);
      expect(row.amount).toBe(30 * 3_100 * RECURRING_DAYS);
      expect(row.source).toBe('官方规则');
      expect(row.detail).toContain('一天一次、每次 30 点');
    }
  });

  it('refill 缺点数单价时金额 0 但不隐藏该项；关掉后退出分母', () => {
    const noPrice = buildRecurring(base());
    expect(must(find(noPrice.cost, 'energy_refill')).amount).toBe(0);
    expect(must(find(noPrice.cost, 'energy_refill')).detail).toContain('缺少点数单价');
    const off = buildRecurring(base({ pointsPrice: 3_100, overrides: { off: ['energy_refill', 'nerve_refill'] } }));
    expect(must(find(off.cost, 'energy_refill')).on).toBe(false);
    expect(must(find(off.cost, 'nerve_refill')).on).toBe(false);
    expect(off.sumOut).toBe(0);
  });

  it('手动月薪 / 分成作为「手工录入收入」进被动收入（日志账本里没有它）', () => {
    const r = buildRecurring(base({
      manual: [
        { id: 's1', type: 'salary', label: '打工月薪', monthlyAmount: 5_000_000 },
        { id: 's2', type: 'share', label: '代持分成', monthlyAmount: 9_000_000 },
      ],
    }));
    const it = must(find(r.income, 'manual_income'));
    expect(it.amount).toBe(14_000_000);
    expect(it.detail).toContain('打工月薪');
    expect(it.source).toBe('手动');
  });

  it('贷款利息按手动月额进，不随窗口折算', () => {
    const r = buildRecurring(base({
      coverDays: 12,
      manual: [{ id: 'l1', type: 'loan', label: '贷款', principal: 100_000_000, rate: 0.03 }],
    }));
    expect(must(find(r.cost, 'loan_interest')).amount).toBe(3_000_000);
  });
});

describe('经常性覆盖 · 汇总与开关', () => {
  const sample = () => base({
    cashRows: [{ category: 'job_pay', amount: 10_000_000 }],
    xanaxUsed: 93,
    xanaxPrice: 1_000_000,
    properties: [
      { name: 'Island', mine: true, rented: true, forRent: false, costPerDay: 500_000, daysLeft: 31, upkeepPerDay: 100_000, users: 0, occupied: true },
    ],
    stocks: [{ id: 5, sym: 'IOU', shares: 3_000_000, need: 3_000_000, freq: 31, perValue: 12_000_000, kind: 'cash', note: '现金' }],
  });

  it('覆盖率 / 净覆盖 / 缺口', () => {
    const r = buildRecurring(sample());
    expect(r.sumIn).toBe(10_000_000 + 15_500_000 + 12_000_000);
    expect(r.sumOut).toBe(3_000_000 * RECURRING_DAYS + 100_000 * RECURRING_DAYS);
    expect(r.pct).toBeCloseTo(37_500_000 / 96_100_000, 5);
    expect(r.net).toBe(-58_600_000);
    expect(r.gap).toBe(58_600_000);
  });

  it('关掉的项立刻退出分子/分母', () => {
    const r = buildRecurring({ ...sample(), overrides: { off: ['stock_dividend', 'xanax'] } });
    expect(must(find(r.income, 'stock_dividend')).on).toBe(false);
    expect(must(find(r.cost, 'xanax')).on).toBe(false);
    expect(r.sumIn).toBe(25_500_000);
    expect(r.sumOut).toBe(3_100_000);
  });

  it('三档判定与分摊文案', () => {
    expect(coverageLevel({ pct: 1.5, sumIn: 1 })).toBe('rich');
    expect(coverageLevel({ pct: 1.0, sumIn: 1 })).toBe('even');
    expect(coverageLevel({ pct: 0.5, sumIn: 1 })).toBe('short');
    expect(coverageLevel({ pct: null, sumIn: 0 })).toBe('none');
    // 分摊一律显示系数本身：文字写「一半」的话，用户改成 0.7 就会对不上
    expect(fmtMul(1)).toBe('1');
    expect(fmtMul(0.5)).toBe('0.5');
    expect(fmtMul(0.7)).toBe('0.7');
    expect(fmtMul(1 / 3)).toBe('0.33');
  });
});
