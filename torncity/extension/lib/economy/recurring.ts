// 经济收益模块 · 经常性覆盖（纯函数，Node 可测，禁 DOM/chrome）
// 口径见 docs/经济收益/经常性覆盖-方案.md（v0.4 定稿）：
//   被动收入 ÷ 维持型消耗 = 覆盖率；窗口固定 31 天（最长股票分红周期）。
// 三条铁律：① 周期实测，不写死游戏数值；② 人工值（用量 / 单价 / 分摊 / 开关）优先；
//          ③ 只收周期性的钱——赌场、赛车、扫货这类波动支出不进本表。
import type { CashCategory, ManualEntry, RecurringOverrides } from './types';

export type { RecurringOverrides } from './types';

/** 窗口天数：31 天，覆盖最长那档股票分红周期（7 天一次的股摊 4.43 次，余下的滚下月） */
export const RECURRING_DAYS = 31;
/** 没有实测用量时的 Xanax 默认日耗（用户口径：3 支/日） */
export const DEFAULT_XANAX_PER_DAY = 3;
/** 没有实测用量时的捐赠礼包默认：1 个 / 31 天（一个礼包正好管满整个窗口） */
export const DEFAULT_DONATOR_PER_MONTH = 1;
/** Energy / Nerve refill 固定日耗：官方规则 refill 一天一次（TCT 00:00 重置）、每次 30 点。
 *  用户口径：两条都是固定 30 点/日，不按日志实测折算（实测会被样本天数抖成 29 / 30.97）。 */
export const REFILL_PER_DAY = 30;

/** 一套房产在「经常性覆盖」里的样子（由 /user/properties 归一而来） */
export interface PropertyView {
  name: string;
  /** owner.id === 我 */
  mine: boolean;
  /** status === 'rented'：有人租（我是房东时才是收入；不是房东时是我在租住） */
  rented: boolean;
  /** status === 'for_rent'：空置在挂 */
  forRent: boolean;
  /** 日租金 */
  costPerDay: number;
  /** 租约剩余天数（没有则无上限） */
  daysLeft: number;
  /** 每天维护成本 = upkeep.property + upkeep.staff */
  upkeepPerDay: number;
  /** used_by 的人数（合租分摊的默认分母） */
  users: number;
  /** used_by 里有我（租住中） */
  occupied: boolean;
}

/** 一只现金分红股（由 /user/stocks + 官方股票目录归一而来） */
export interface StockDividendView {
  /** 股票 id（官方 `/v2/torn/stocks` 的键）；用来找本地 logo */
  id: number;
  sym: string;
  shares: number;
  /** 达标持股数 */
  need: number;
  /** 分红周期（天）：7 / 31… */
  freq: number;
  /** 每次分红的**价值**：现金直接用，物品 / 点数按当前估值折算；加成类填 0 */
  perValue: number;
  /** 分红类型：现金 / 物品 / 点数 / 加成（不计金额） */
  kind: 'cash' | 'item' | 'points' | 'bonus';
  /** 人话说明，如 `1x Drug Pack`、`100 points`、`10% bank interest bonus` */
  note: string;
  /** 累计买入额（/user/stocks 的 transactions：Σ 股数 × 成交价），用来算月回报率 */
  invested?: number;
}

export interface RecurringInput {
  /** 日志覆盖到的天数（≤ RECURRING_DAYS） */
  coverDays: number;
  /** 窗口内现金科目合计（未折算） */
  cashRows: { category: CashCategory | null; amount: number }[];
  // refill 不再吃实测点数：固定 30 点/日（REFILL_PER_DAY），官方规则一天一次、每次 30 点。
  /** 窗口内 Xanax 消耗支数 */
  xanaxUsed: number;
  /** 窗口内捐赠礼包（Donator Pack）开掉的个数 */
  donatorUsed: number;
  properties: PropertyView[] | null;
  stocks: StockDividendView[] | null;
  /** /user/money 的定存（利息与存期，用来把利息摊成月额） */
  cityBank: { profit: number; duration: number } | null;
  /** Xanax 估值单价（当前市场估值）；为空则该项显示「无价」 */
  xanaxPrice: number | null;
  /** 捐赠礼包估值单价（当前官方估值 Value）；为空则该项显示「缺少礼包估值」 */
  donatorPrice: number | null;
  /** 点数单价（refill 折钱用） */
  pointsPrice: number | null;
  /** 手动项（贷款利息按月额计入） */
  manual?: ManualEntry[];
  overrides?: RecurringOverrides;
  /**
   * 工资项还能不能算「经常性收入」：最近一次发薪与最近一次离职的时刻（epoch 秒）。
   * 离职晚于最后一次发薪 = 人已经不在这儿干了，窗口里那几笔是历史工资，不能按 31 天放大成月收入。
   */
  wage?: { jobPayAt?: number | null; companyPayAt?: number | null; leftAt?: number | null };
  /** 当前岗位（`/v2/user/job`：官方只有岗位名 / 职位，没有日薪字段），用来把「工资为什么是 0」说清楚 */
  job?: { name: string; position: string } | null;
}

export interface RecurringItem {
  id: string;
  name: string;
  dir: 'in' | 'out';
  /** 31 天口径的金额（已折算） */
  amount: number;
  /** 数据来源短标签：日志 / API / 用量×单价 / 手动 */
  source: string;
  /** 行内说明（窗口合计、周期、分摊…） */
  detail: string;
  on: boolean;
  /** 用量类项的当前用量与单价（UI 可就地改） */
  qty?: number;
  unit?: number;
  unitName?: string;
  /** 该项被人工改过 */
  manual?: boolean;
  /** 可展开的明细行（如每只股票各自的分红），amount 为该行对应的月额；stockId 用来挂本地股票 logo */
  breakdown?: { name: string; detail: string; amount: number; stockId?: number }[];
  /** 本金（分红类：持仓成本），用来算回报率 */
  invested?: number;
}

export interface RecurringSuggestion {
  id: string;
  kind: 'in' | 'out';
  name: string;
  amount: number;
  why: string;
}

export interface Recurring {
  days: number;
  coverDays: number;
  income: RecurringItem[];
  cost: RecurringItem[];
  sumIn: number;
  sumOut: number;
  /** 覆盖率（分母 0 时为 null） */
  pct: number | null;
  net: number;
  gap: number;
  suggestions: RecurringSuggestion[];
}

const catSum = (rows: RecurringInput['cashRows'], cat: CashCategory): number =>
  rows.filter((r) => r.category === cat).reduce((s, r) => s + r.amount, 0);

/** epoch 秒 → `MM-DD`（UTC，和账本的日期口径一致） */
const fmtDay = (ts: number): string => {
  const d = new Date(ts * 1000);
  return `${String(d.getUTCMonth() + 1).padStart(2, '0')}-${String(d.getUTCDate()).padStart(2, '0')}`;
};

/** 日志项折算：窗口合计 × 31 ÷ 日志覆盖天数（分母是覆盖天数，不是该项出现了几天） */
const scaleOf = (coverDays: number, days: number) => (coverDays > 0 ? days / coverDays : 1);

/**
 * 经常性覆盖的派生（需求见方案 §3–§6）。所有输入都是已经算好的窗口合计，本函数只做折算与归类。
 */
export function buildRecurring(input: RecurringInput): Recurring {
  const days = RECURRING_DAYS;
  const coverDays = Math.max(0, Math.min(input.coverDays, days));
  const scale = scaleOf(coverDays, days);
  const off = new Set(input.overrides?.off ?? []);
  const on = (id: string) => !off.has(id);
  const perDay = (total: number) => (coverDays > 0 ? total / coverDays : 0);

  const income: RecurringItem[] = [];
  const cost: RecurringItem[] = [];
  const suggestions: RecurringSuggestion[] = [];

  const logItem = (id: string, name: string, cat: CashCategory) => {
    const total = catSum(input.cashRows, cat);
    if (total <= 0) return;
    income.push({
      id, name, dir: 'in', amount: total * scale, source: '日志',
      detail: `窗口合计 ${total} · 覆盖 ${coverDays}/${days} 天`, on: on(id),
    });
  };

  // ── 被动收入 ────────────────────────────────────────────
  /** 离职后的历史工资：留在列表里一行、金额按 0 计并说明原因（直接删掉会让人以为漏了钱） */
  const wageItem = (id: string, name: string, cat: CashCategory, paidAt?: number | null) => {
    const total = catSum(input.cashRows, cat);
    if (total <= 0) return;
    const leftAt = input.wage?.leftAt ?? null;
    if (leftAt != null && paidAt != null && leftAt > paidAt) {
      const where = input.job
        ? `当前岗位 ${input.job.name}${input.job.position ? ` · ${input.job.position}` : ''}，不领工资`
        : '当前没有岗位，不领工资';
      income.push({
        id, name, dir: 'in', amount: 0, source: '日志', on: false,
        detail: `${where}；窗口里的 ${fmtMoney(total)} 是 ${fmtDay(paidAt)} 及以前的历史工资，不算经常性收入`,
      });
      return;
    }
    logItem(id, name, cat);
  };
  wageItem('job_pay', '打工工资', 'job_pay', input.wage?.jobPayAt);
  wageItem('company_pay', '公司工资', 'company_pay', input.wage?.companyPayAt);

  // 银行利息：定存（/user/money）比日志准，不受到期日落在窗口外的影响；没有就退回日志
  if (input.cityBank && input.cityBank.duration > 0 && input.cityBank.profit > 0) {
    const monthly = (input.cityBank.profit / input.cityBank.duration) * days;
    income.push({
      id: 'bank_interest', name: '银行利息（定存）', dir: 'in', amount: monthly, source: 'API',
      detail: `利息 ${input.cityBank.profit} ÷ 存期 ${input.cityBank.duration} 天 × ${days}`, on: on('bank_interest'),
    });
  } else {
    logItem('bank_interest', '银行利息', 'bank_interest');
  }
  logItem('offshore_interest', '离岸利息', 'offshore_interest');

  // 股票分红：每只达标股 = 现金奖励 ÷ 分红周期 × 31（7 天周期的股在 31 天里摊 4.43 次）
  // 现金 / 物品 / 点数三类分红都折成钱；只有「加成」类（+能量、+神经、广告位…）没有市价，进建议区
  const paid = (input.stocks ?? []).filter((s) => s.perValue > 0 && s.shares >= s.need);
  const bonusOnly = (input.stocks ?? []).filter((s) => s.perValue <= 0 && s.shares >= s.need);
  if (paid.length) {
    const amount = paid.reduce((s, d) => s + (d.perValue / d.freq) * days, 0);
    const invested = paid.reduce((s, d) => s + (d.invested ?? 0), 0);
    const kinds = new Set(paid.map((d) => d.kind));
    const label = kinds.size > 1 ? '现金 / 物品' : kinds.has('cash') ? '现金' : kinds.has('item') ? '物品' : '点数';
    income.push({
      id: 'stock_dividend', name: `股票分红（${label} ${paid.length} 只）`, dir: 'in', amount,
      source: 'API',
      detail: invested > 0
        ? `${paid.length} 只 · 持仓 ${fmtMoney(invested)} · 月回报 ${fmtPct(amount / invested)}`
        : paid.map((d) => `${d.sym} ${fmtMoney(d.perValue)}÷${d.freq}天`).join(' · '),
      on: on('stock_dividend'),
      invested: invested > 0 ? invested : undefined,
      breakdown: paid.map((d) => ({
        name: d.sym,
        detail: `持股 ${fmtNum(d.shares)} / 达标 ${fmtNum(d.need)} · ${d.freq} 天一次 · 每次 ${d.note}`
          + (d.kind === 'item' || d.kind === 'points' ? `（按当前估值 ${fmtMoney(d.perValue)}）` : '')
          + (d.invested ? ` · 买入 ${fmtMoney(d.invested)}` : ''),
        amount: (d.perValue / d.freq) * days,
        stockId: d.id,
      })),
    });
  }
  if (bonusOnly.length) {
    suggestions.push({
      id: 'stock_non_cash', kind: 'in',
      name: `股票加成（${bonusOnly.map((s) => `${s.sym} ${s.note}`).join(' / ')}）`,
      amount: 0, why: '加成类奖励（能量 / 神经 / 广告位…）没有市价，不计入收入',
    });
  }

  // 房产出租：我是房东且已租出 → 收入 = 日租 × min(剩余天数, 31)
  const rentedOut = (input.properties ?? []).filter((p) => p.mine && p.rented && p.costPerDay > 0);
  if (rentedOut.length) {
    const amount = rentedOut.reduce((s, p) => s + p.costPerDay * Math.min(p.daysLeft || days, days), 0);
    income.push({
      id: 'property_rent_out', name: '房产出租（我当房东）', dir: 'in', amount, source: 'API',
      detail: rentedOut.map((p) => `${p.name} ${p.costPerDay}/日 × ${Math.min(p.daysLeft || days, days)} 天`).join(' · '),
      on: on('property_rent_out'),
    });
  }

  // ── 维持型消耗 ──────────────────────────────────────────
  // Xanax：用量优先用实测日耗（窗口内消耗 ÷ 覆盖天数），没数据才用默认 3 支/日
  const xanaxMeasured = perDay(input.xanaxUsed);
  const xanaxQty = input.overrides?.xanaxPerDay ?? (xanaxMeasured > 0 ? xanaxMeasured : DEFAULT_XANAX_PER_DAY);
  const xanaxPrice = input.overrides?.xanaxPrice ?? input.xanaxPrice ?? null;
  cost.push({
    id: 'xanax', name: 'Xanax', dir: 'out',
    amount: xanaxPrice != null ? xanaxQty * xanaxPrice * days : 0,
    source: '用量 × 单价',
    detail: xanaxPrice == null ? '缺少 Xanax 估值' : `${round2(xanaxQty)} 支/日 × 当前估值`,
    on: on('xanax'), qty: round2(xanaxQty), unit: xanaxPrice ?? 0, unitName: '支/日',
    manual: input.overrides?.xanaxPerDay != null || input.overrides?.xanaxPrice != null,
  });

  // Energy / Nerve refill：固定 30 点/日 × 点数单价。
  // 官方规则：refill 一天一次（TCT 00:00 重置）、每次 30 点——用户口径：两条都写死 30 点/日，
  // 不按日志实测折算（实测会被样本天数抖成 29 / 30.97）。不需要该项时用行尾开关关掉。
  const pointsPrice = input.overrides?.refillPrice ?? input.pointsPrice ?? null;
  const refillRows = [
    { id: 'energy_refill', name: 'Energy refill' },
    { id: 'nerve_refill', name: 'Nerve refill' },
  ] as const;
  for (const row of refillRows) {
    cost.push({
      id: row.id, name: row.name, dir: 'out',
      amount: pointsPrice != null ? REFILL_PER_DAY * pointsPrice * days : 0,
      source: '官方规则',
      detail: pointsPrice == null
        ? '缺少点数单价'
        : `${REFILL_PER_DAY} 点/日 × 点数均价（官方：refill 一天一次、每次 30 点）`,
      on: on(row.id), qty: REFILL_PER_DAY, unit: pointsPrice ?? 0, unitName: '点/日',
      manual: input.overrides?.refillPrice != null,
    });
  }

  // 捐赠礼包：一个管 31 天捐赠者状态，正好是整个窗口的长度（所以「每月几个」就是「每 31 天几个」）。
  // 用量优先日志实测（开礼包的件数），窗口内没开过按默认 1 个/31 天；不买礼包的直接关掉这一行。
  const donatorMeasured = coverDays > 0 ? (input.donatorUsed / coverDays) * days : 0;
  const donatorQty = input.overrides?.donatorPerMonth
    ?? (donatorMeasured > 0 ? donatorMeasured : DEFAULT_DONATOR_PER_MONTH);
  const donatorPrice = input.overrides?.donatorPrice ?? input.donatorPrice ?? null;
  cost.push({
    id: 'donator_pack', name: '捐赠者礼包', dir: 'out',
    amount: donatorPrice != null ? donatorQty * donatorPrice : 0,
    source: donatorMeasured > 0 ? '用量 × 单价' : '默认',
    detail: donatorPrice == null ? '缺少礼包估值'
      : donatorMeasured > 0
        ? `${round2(donatorQty)} 个/31 天（窗口实测）× 当前估值`
        : `${round2(donatorQty)} 个/31 天（窗口内没开过礼包，按默认）× 当前估值`,
    on: on('donator_pack'), qty: round2(donatorQty), unit: donatorPrice ?? 0, unitName: '个/31天',
    manual: input.overrides?.donatorPerMonth != null || input.overrides?.donatorPrice != null,
  });

  // 合租分摊：租金与维护共用同一个比例（默认按 used_by 人数平分，夫妻 = 1/2，可手改）
  const shareOf = (users: number) => input.overrides?.rentShare ?? (users > 0 ? 1 / users : 1);

  // 房产维护：只算「我正住在里面」的房——官方 wiki 原文 "You only pay upkeep on the property you're currently in"；
  // 自有但出租给别人的房由租客承担维护，我不付。合租的维护同样按分摊（v0.8.4）
  const upkeepProps = (input.properties ?? []).filter((p) => p.upkeepPerDay > 0 && p.occupied);
  if (upkeepProps.length) {
    const perDayUpkeep = upkeepProps.reduce((s, p) => s + p.upkeepPerDay * shareOf(p.users), 0);
    cost.push({
      id: 'property_upkeep', name: '房产维护（设施 / 员工）', dir: 'out', amount: perDayUpkeep * days,
      source: 'API',
      detail: `${fmtMoney(perDayUpkeep)}/日 × ${days}`
        + (upkeepProps.some((p) => p.users > 1) ? '（已按分摊系数）' : ''),
      on: on('property_upkeep'),
      // 分摊系数与住房租金共用同一个值，UI 直接把系数显示出来
      qty: round2(shareOf(upkeepProps[0].users)), unitName: '倍率',
      manual: input.overrides?.rentShare != null,
      breakdown: upkeepProps.map((p) => ({
        name: `${p.name}${p.mine ? '' : '（租住）'}`,
        detail: `${fmtMoney(p.upkeepPerDay)}/日 × 分摊系数 ${fmtMul(shareOf(p.users))}`
          + (p.users > 1 ? ` · ${p.users} 人同住` : ''),
        amount: p.upkeepPerDay * shareOf(p.users) * days,
      })),
    });
  }

  // 住房租金：我租住别人的房 → 日租 × 分摊（默认按 used_by 人数平分，夫妻 1/2）
  const rentedIn = (input.properties ?? []).filter((p) => !p.mine && p.occupied && p.costPerDay > 0);
  if (rentedIn.length) {
    const share = input.overrides?.rentShare ?? null;
    const amount = rentedIn.reduce((s, p) =>
      s + p.costPerDay * shareOf(p.users) * Math.min(p.daysLeft || days, days), 0);
    cost.push({
      id: 'rent_in', name: '住房租金（租别人的房）', dir: 'out', amount, source: 'API',
      detail: rentedIn.map((p) => `${p.name} ${fmtMoney(p.costPerDay)}/日 × 分摊系数 ${fmtMul(shareOf(p.users))}`).join(' · '),
      on: on('rent_in'),
      qty: round2(shareOf(rentedIn[0].users)), unitName: '倍率',
      manual: share != null,
      breakdown: rentedIn.map((p) => ({
        name: p.name,
        detail: `${fmtMoney(p.costPerDay)}/日 × 分摊系数 ${fmtMul(shareOf(p.users))}`
          + (p.users > 1 ? ` · ${p.users} 人同住` : ''),
        amount: p.costPerDay * shareOf(p.users) * Math.min(p.daysLeft || days, days),
      })),
    });
  }

  // 手动收入（固定月薪 / 代持分成）：日志里没有对应流水，只在这张卡上体现
  const manualIncome = (input.manual ?? []).reduce((s, m) => (m.type !== 'loan' && m.monthlyAmount
    ? s + m.monthlyAmount : s), 0);
  if (manualIncome > 0) {
    const names = (input.manual ?? []).filter((m) => m.type !== 'loan' && m.monthlyAmount)
      .map((m) => m.label || (m.type === 'salary' ? '月薪' : '代持分成'));
    income.push({
      id: 'manual_income', name: '手工录入收入（月薪 / 分成）', dir: 'in', amount: manualIncome,
      source: '手动', detail: names.join(' · '), on: on('manual_income'),
    });
  }

  // 贷款利息：手动项按月额进（不随窗口折算）
  const loanMonthly = (input.manual ?? []).reduce((s, m) => (m.type === 'loan' && m.principal && m.rate
    ? s + m.principal * m.rate : s), 0);
  if (loanMonthly > 0) {
    cost.push({
      id: 'loan_interest', name: '贷款利息', dir: 'out', amount: loanMonthly, source: '手动',
      detail: '手动项目月额', on: on('loan_interest'),
    });
  }

  // ── 建议区：空置在挂的房产是「差一步就到手的收入」 ──────────
  const forRent = (input.properties ?? []).filter((p) => p.mine && p.forRent && p.costPerDay > 0);
  if (forRent.length) {
    const amount = forRent.reduce((s, p) => s + p.costPerDay * days, 0);
    suggestions.push({
      id: 'property_for_rent', kind: 'in',
      name: `空置在挂的房产（${forRent.length} 套）`,
      amount, why: '已挂牌但还没租出去，租掉就是被动收入',
    });
  }

  const sumIn = income.filter((i) => i.on).reduce((s, i) => s + i.amount, 0);
  const sumOut = cost.filter((i) => i.on).reduce((s, i) => s + i.amount, 0);
  return {
    days, coverDays, income, cost, sumIn, sumOut,
    pct: sumOut > 0 ? sumIn / sumOut : null,
    net: sumIn - sumOut,
    gap: Math.max(0, sumOut - sumIn),
    suggestions,
  };
}

const round2 = (n: number) => Math.round(n * 100) / 100;

/** 三千万 → 30.0m；用于行内说明（组件里另有 fmtShort，纯函数层不引 UI 工具） */
export const fmtMoney = (n: number): string => {
  const a = Math.abs(n);
  if (a >= 1e9) return `${(n / 1e9).toFixed(2)}b`;
  if (a >= 1e6) return `${(n / 1e6).toFixed(1)}m`;
  if (a >= 1e3) return `${(n / 1e3).toFixed(1)}k`;
  return `${Math.round(n)}`;
};
const fmtNum = (n: number): string => n.toLocaleString('en-US');
const fmtPct = (v: number): string => `${(v * 100).toFixed(2)}%`;

/** 分摊系数原样显示（0.5 / 0.7 / 1）——不要写成「一半」，改了系数文字就会撒谎 */
export const fmtMul = (v: number): string => {
  const r = Math.round(v * 100) / 100;
  return Number.isInteger(r) ? String(r) : r.toFixed(2).replace(/0$/, '');
};

/** 覆盖率三档（与 UI 徽标一致）：≥120% 有余、80–120% 打平、<80% 入不敷出 */
export type CoverageLevel = 'rich' | 'even' | 'short' | 'none';

export function coverageLevel(r: Pick<Recurring, 'pct' | 'sumIn'>): CoverageLevel {
  if (r.sumIn <= 0) return 'none';
  if (r.pct == null) return 'none';
  if (r.pct >= 1.2) return 'rich';
  if (r.pct >= 0.8) return 'even';
  return 'short';
}
