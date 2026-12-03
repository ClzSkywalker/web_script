// 公司仪表盘纯函数锚点（口径：docs/公司仪表盘/需求文档.md §2/§3；数字锚点 = F1 实测真实数据）
import { describe, it, expect } from 'vitest';
import { buildDashboardView } from '../lib/app/dashboard';
import { buildKpis, buildInfo, buildStats, debuffEmployees, trainsWarning, resolveStorageSpace, MAX_DAILY_TRAINS, DEBUFF_THRESHOLD, type CompanyData } from '../lib/employees';
import { allocateBySales, stockWarnings, resolveStockItems, weekProfit, weekSparkline, type StockWarnInput, buildRows, type FinanceRecord, type FinanceRaw } from '../lib/finance';
import { must } from './must';


// ── F1 实测锚点（与 finance.test.ts 同源：18 人矿业公司，2026-11-29） ──
const PROFILE = {
  name: '测试矿业', rating: 4, days_old: 120,
  daily_income: 54_426_350, weekly_income: 395_863_900,
  daily_customers: 3, weekly_customers: 21,
  employees: { hired: 18, capacity: 20 },
  funds: 100, // profile 兜底（detailed.company_funds 优先）
};
const DETAILED = {
  company_funds: 88_000_000,
  efficiency: 97, popularity: 62, environment: 100,
  trains_available: 12, advertising_budget: 11_000_000,
  storage_space: 10_000,
};

const emp = (over: Record<string, unknown> = {}) => ({
  id: 1, name: '员工A', wage: 500_000,
  last_action: { timestamp: 0 },
  effectiveness: { total: 86, addiction: 0, inactivity: 0, wrong_gender: 0 },
  ...over,
});

// ── KPI 区（需求 §3.1；D4：直接展示 API 原值，缺字段 → null 不造 0） ──
describe('buildKpis', () => {
  it('全字段映射（F1 锚点）', () => {
    const k = buildKpis(PROFILE, DETAILED, Array.from({ length: 18 }, (_, i) => ({ id: i })));
    expect(k).toEqual({
      rating: 4, dailyIncome: 54_426_350, weeklyIncome: 395_863_900,
      hired: 18, capacity: 20, funds: 88_000_000,
      efficiency: 97, popularity: 62, environment: 100,
    });
  });

  it('detailed 缺三指标字段 → null（缺省与 0 区分）', () => {
    const k = buildKpis(PROFILE, {}, []);
    expect(k.efficiency).toBeNull();
    expect(k.popularity).toBeNull();
    expect(k.environment).toBeNull();
  });

  it('空串视为缺字段', () => {
    expect(buildKpis(PROFILE, { efficiency: '' }, []).efficiency).toBeNull();
  });

  it('hired 缺省回退员工列表长度；funds 回退 profile.funds', () => {
    const p = { ...PROFILE, employees: { hired: 0, capacity: 0 }, funds: 123 };
    const k = buildKpis(p, {}, [{ id: 1 }, { id: 2 }, { id: 3 }]);
    expect(k.hired).toBe(3);
    expect(k.capacity).toBe(0);
    expect(k.funds).toBe(123);
  });

  it('daily_income 缺省回退 detailed.daily_income', () => {
    const k = buildKpis({ ...PROFILE, daily_income: 0 }, { daily_income: 42 }, []);
    expect(k.dailyIncome).toBe(42);
  });
});

// ── 公司信息卡（需求 §3.2） ──
describe('buildInfo', () => {
  it('全字段映射', () => {
    const info = buildInfo(PROFILE, DETAILED, 38);
    expect(info).toEqual({ name: '测试矿业', daysOld: 120, trains: 12, adBudget: 11_000_000, typeId: 38 });
  });

  it('trains 缺字段 → null', () => {
    expect(buildInfo(PROFILE, {}, 38).trains).toBeNull();
  });
});

// ── 统计概览卡（需求 §3.3） ──
describe('buildStats', () => {
  const now = 1_000_000;

  it('平均效能 = Σ total ÷ 人数', () => {
    const s = buildStats([
      emp({ effectiveness: { total: 90 } }),
      emp({ effectiveness: { total: 86 } }),
    ], now, PROFILE);
    expect(s.count).toBe(2);
    expect(s.avgEffectiveness).toBeCloseTo(88);
  });

  it('总工资求和（18 人 19,660,000 锚点）', () => {
    const list = Array.from({ length: 18 }, (_, i) => emp({ wage: 1_092_222 + i }));
    const s = buildStats(list, now, PROFILE);
    expect(s.totalWages).toBe(list.reduce((a, e) => a + e.wage, 0));
  });

  it('活跃/不活跃 24h 边界；无数据单独计数', () => {
    const s = buildStats([
      emp({ last_action: { timestamp: now - 86_399 } }), // 恰好 <24h → 活跃
      emp({ last_action: { timestamp: now - 86_400 } }), // 恰好 ≥24h → 不活跃
      emp({ last_action: { timestamp: 0 } }),            // 无数据 → unknown
      emp({ last_action: null }),
    ], now, PROFILE);
    expect(s.active).toBe(1);
    expect(s.inactive).toBe(1);
    expect(s.unknownActive).toBe(2);
  });

  it('客户数取自 profile', () => {
    const s = buildStats([], now, PROFILE);
    expect(s.dailyCustomers).toBe(3);
    expect(s.weeklyCustomers).toBe(21);
  });
});

// ── 库存预警（需求 §3.4 B，通用版硬约束） ──
describe('allocateBySales（最大余数法）', () => {
  it('整除：权重 6:3:1 / 容量 100 → 60/30/10', () => {
    const a = allocateBySales(['A', 'B', 'C'], 100, { A: 6, B: 3, C: 1 });
    expect(a.A).toEqual({ target: 60, sharePct: 60 });
    expect(a.B.target).toBe(30);
    expect(a.C.target).toBe(10);
  });

  it('最大余数：1:1:1 / 容量 10 → 4/3/3（平局保持输入序）', () => {
    const a = allocateBySales(['A', 'B', 'C'], 10, { A: 1, B: 1, C: 1 });
    expect(a.A.target).toBe(4);
    expect(a.B.target).toBe(3);
    expect(a.C.target).toBe(3);
  });

  it('最大余数：2:1 / 容量 7 → 5/2（合计=7）', () => {
    const a = allocateBySales(['A', 'B'], 7, { A: 2, B: 1 });
    expect(a.A.target).toBe(5);
    expect(a.B.target).toBe(2);
  });

  it('全零销量 → 均分', () => {
    const a = allocateBySales(['A', 'B', 'C'], 9, { A: 0, B: 0, C: 0 });
    expect(a.A.target).toBe(3);
    expect(a.B.target).toBe(3);
    expect(a.C.target).toBe(3);
  });

  it('容量 ≤0 或无商品 → 空（target 降级为 null 由调用方处理）', () => {
    expect(allocateBySales(['A'], 0, { A: 5 })).toEqual({});
    expect(allocateBySales([], 100, {})).toEqual({});
  });

  it('合计永不超过容量（多商品随机性核对）', () => {
    const names = ['A', 'B', 'C', 'D', 'E'];
    const w = { A: 11, B: 7, C: 3, D: 1, E: 0 };
    const a = allocateBySales(names, 123, w);
    const sum = names.reduce((s, n) => s + a[n].target, 0);
    expect(sum).toBe(123);
  });
});

describe('resolveStorageSpace', () => {
  it('detailed.storage_space 优先；缺失回退 upgrades；都没有 → 0（未知）', () => {
    expect(resolveStorageSpace({ storage_space: 10_000 })).toBe(10_000);
    expect(resolveStorageSpace({ upgrades: { storage_space: 5_000 } })).toBe(5_000);
    expect(resolveStorageSpace({})).toBe(0);
    expect(resolveStorageSpace(null)).toBe(0);
  });
});

describe('stockWarnings（F1 锚点：Salt 库存 5198 / 销量 5821 / 容量 10000）', () => {
  const salt = (over: Partial<StockWarnInput> = {}): StockWarnInput =>
    ({ name: 'Salt (ton)', inStock: 5198, onOrder: 0, soldAmount: 5821, ...over });

  it('售罄预警：<1 天仅按现货计（0.9 天）', () => {
    const r = stockWarnings([salt()], 10_000);
    expect(r.warnCount).toBe(1);
    expect(r.items[0].level).toBe('warn');
    expect(r.items[0].reason).toBe('预计 0.9 天售罄');
    expect(r.items[0].daysLeft).toBeCloseTo(0.893, 2);
    expect(r.items[0].target).toBe(10_000); // 单商品 → 全部容量
  });

  it('售罄天数 ≥1 天用总量（现货+在途）', () => {
    const r = stockWarnings([salt({ inStock: 20_000, onOrder: 5_000 })], 30_000);
    expect(r.items[0].daysLeft).toBeCloseTo(25_000 / 5821, 3);
    expect(r.items[0].level).toBe('none'); // 总量远超 2×销量
  });

  it('无货且无在途 → out；sold=0 时 daysLeft=null 不误报', () => {
    const r = stockWarnings([salt({ inStock: 0, onOrder: 0, soldAmount: 0 })], 10_000);
    expect(r.items[0].level).toBe('out');
    expect(r.items[0].reason).toBe('无货且无在途');
    expect(r.items[0].daysLeft).toBeNull();
  });

  it('缺货有在途 → out + 在途说明', () => {
    const r = stockWarnings([salt({ inStock: 0, onOrder: 50 })], 10_000);
    expect(r.items[0].level).toBe('out');
    expect(r.items[0].reason).toBe('缺货（在途 50）');
  });

  it('低于建议库存 30% → 极低（先于售罄判定）', () => {
    // 权重 1:1 → 各 500；B 现货 100（<150）触发极低
    const items: StockWarnInput[] = [
      { name: 'A', inStock: 900, onOrder: 0, soldAmount: 10 },
      { name: 'B', inStock: 100, onOrder: 0, soldAmount: 10 },
    ];
    const r = stockWarnings(items, 1_000);
    const b = must(r.items.find((i) => i.name === 'B'));
    expect(b.target).toBe(500);
    expect(b.level).toBe('warn');
    expect(b.reason).toBe('库存极低（100/500）');
  });

  it('容量未知（0）→ target=null，无货/售罄判定仍可用', () => {
    const r = stockWarnings([salt({ inStock: 0, onOrder: 0 })], 0);
    expect(r.items[0].target).toBeNull();
    expect(r.items[0].level).toBe('out');
    expect(r.warnCount).toBe(1);
  });

  it('0 商品 → 空结果；多商品排序 out → warn → none', () => {
    expect(stockWarnings([], 10_000)).toEqual({ storageSpace: 10_000, items: [], warnCount: 0 });
    const r = stockWarnings([
      salt(),                                                    // none（容量大时）
      salt({ name: 'Out', inStock: 0, onOrder: 0, soldAmount: 0 }),
      salt({ name: 'Low', inStock: 30, onOrder: 0, soldAmount: 100 }),
    ], 999_999);
    expect(r.items.map((i) => i.name)).toEqual(['Out', 'Low', 'Salt (ton)']);
  });
});

describe('resolveStockItems（D6：优先采集 raw，冰蛙行降级为汇总快照）', () => {
  const raw: FinanceRaw = {
    dailyIncome: 1, advertisingBudget: 0, wagesSum: 0, effectivenessSum: 0,
    customers: 0, employeesHired: 0,
    stockItems: [{ name: 'Salt (ton)', cost: 0, rrp: 0, price: 0, inStock: 5198, onOrder: 0, soldAmount: 5821, soldWorth: 0 }],
  };
  const COLS_ANCHOR = { stock: 5198, sold: 5821 }; // F1 锚点：冰蛙 11-28 行 Stock/Sold

  it('取最新日期的 raw（中间夹 bingwa 行不影响），kind=raw', () => {
    const recs: FinanceRecord[] = [
      { date: '2026-11-27', ts: 0, source: 'collect', raw },
      { date: '2026-11-28', ts: 0, source: 'bingwa', cols: { ...COLS_ANCHOR, income: 0, wages: 0, ad: 0, cost: 0, profit: 0, effectiveness: 0, produced: 0, price: 0 } },
      { date: '2026-11-29', ts: 0, source: 'collect', raw },
    ];
    const s = resolveStockItems(recs);
    expect(s.kind).toBe('raw');
    expect(s.date).toBe('2026-11-29');
    expect(s.items[0].inStock).toBe(5198);
  });

  it('仅冰蛙行 → 汇总合成快照（kind=aggregate，F1 锚点 5198/5821）', () => {
    const recs: FinanceRecord[] = [
      { date: '2026-11-27', ts: 0, source: 'bingwa', cols: { ...COLS_ANCHOR, income: 0, wages: 0, ad: 0, cost: 0, profit: 0, effectiveness: 0, produced: 0, price: 0 } },
      { date: '2026-11-28', ts: 0, source: 'bingwa', cols: { ...COLS_ANCHOR, income: 0, wages: 0, ad: 0, cost: 0, profit: 0, effectiveness: 0, produced: 0, price: 0 } },
    ];
    const s = resolveStockItems(recs);
    expect(s.kind).toBe('aggregate');
    expect(s.date).toBe('2026-11-28');
    expect(s.items).toEqual([{ name: '全部商品（汇总）', inStock: 5198, onOrder: 0, soldAmount: 5821 }]);
  });

  it('汇总快照可走完整预警判定（stockWarnings 链路）', () => {
    const recs: FinanceRecord[] = [
      { date: '2026-11-28', ts: 0, source: 'bingwa', cols: { ...COLS_ANCHOR, income: 0, wages: 0, ad: 0, cost: 0, profit: 0, effectiveness: 0, produced: 0, price: 0 } },
    ];
    const snap = resolveStockItems(recs);
    const r = stockWarnings(snap.items, 10_000);
    expect(r.items[0].level).toBe('warn');       // 5198 < 2×5821 → 预计 ~0.9 天售罄
    expect(r.items[0].reason).toContain('预计 0.9 天售罄');
    expect(r.items[0].target).toBe(10_000);
  });

  it('无任何记录 → kind=none', () => {
    expect(resolveStockItems([])).toEqual({ items: [], date: null, kind: 'none' });
    expect(resolveStockItems([{ date: '2026-11-28', ts: 0, source: 'bingwa' }]).kind).toBe('none');
  });
});

// ── 员工 Debuff 监控（需求 §3.4 C；阈值固定 5——决策 D7） ──
describe('debuffEmployees', () => {
  it('毒瘾+未活跃合计 ≤ −5 入选，明细拼接', () => {
    const list = debuffEmployees([
      emp({ id: 1, name: '甲', effectiveness: { addiction: -12, inactivity: -3, wrong_gender: 0 } }),
    ]);
    expect(list).toHaveLength(1);
    expect(list[0].total).toBe(-15);
    expect(list[0].details).toBe('毒瘾 -12 未活跃 -3');
  });

  it('阈值边界：恰好 −5 入选，−4 不选', () => {
    expect(debuffEmployees([emp({ effectiveness: { addiction: -5, inactivity: 0, wrong_gender: 0 } })])).toHaveLength(1);
    expect(debuffEmployees([emp({ effectiveness: { addiction: -4, inactivity: 0, wrong_gender: 0 } })])).toHaveLength(0);
  });

  it('三项合计判定（性别不符计入）；正分忽略', () => {
    const list = debuffEmployees([
      emp({ effectiveness: { addiction: -4, inactivity: 0, wrong_gender: -1 } }),
      emp({ effectiveness: { addiction: 3, inactivity: 0, wrong_gender: 0 } }), // 正分不触发
    ]);
    expect(list).toHaveLength(1);
    expect(list[0].wrongGender).toBe(-1);
  });

  it('最差在前；阈值常量 = 5', () => {
    const list = debuffEmployees([
      emp({ id: 1, effectiveness: { addiction: -6, inactivity: 0, wrong_gender: 0 } }),
      emp({ id: 2, effectiveness: { addiction: -9, inactivity: -1, wrong_gender: 0 } }),
    ]);
    expect(list.map((e) => e.id)).toEqual([2, 1]);
    expect(DEBUFF_THRESHOLD).toBe(5);
  });
});

// ── 可用训练频次预警（需求 §3.4 A） ──
describe('trainsWarning', () => {
  it('明日预测 = 当前 + 星级；未超限', () => {
    const w = trainsWarning(12, 4);
    expect(w).toEqual({ current: 12, forecast: 16, maxDaily: MAX_DAILY_TRAINS, over: false });
    expect(MAX_DAILY_TRAINS).toBe(20);
  });

  it('超限（19+4=23 > 20）', () => {
    expect(trainsWarning(19, 4).over).toBe(true);
  });

  it('trains 缺字段 → null 不误报', () => {
    expect(trainsWarning(null, 4)).toEqual({ current: null, forecast: null, maxDaily: 20, over: false });
  });
});

// ── 周收益摘要（需求 §3.5；周一起算 UTC 自然周） ──
describe('weekProfit', () => {
  // 2026-11-29 是周日 → 本周 = 11-23（周一）~ 11-29（周日）
  const now = new Date('2026-11-29T12:00:00Z');
  const row = (date: string, profit: number, income = 0) =>
    ({ date, profit, income, wages: 0, ad: 0, cost: 0, effectiveness: 0, produced: 0, sold: 0, stock: 0, price: 0, source: 'collect' as const, customers: null, employeesHired: null, ts: 0 });

  it('本周窗口 = 周一~周日（周日视角）', () => {
    const rows = [row('2026-11-24', 10_000, 40_000), row('2026-11-26', 5_000), row('2026-11-28', 2_000)];
    const w = weekProfit(rows, now);
    expect(w.start).toBe('2026-11-23');
    expect(w.end).toBe('2026-11-29');
    expect(w.days).toBe(3);
    expect(w.profit).toBe(17_000);
    expect(w.income).toBe(40_000);
    expect(w.prevProfit).toBeNull();
  });

  it('上周样本 → prevProfit；范围外行忽略', () => {
    const rows = [row('2026-11-22', 99_000), row('2026-11-24', 10_000), row('2026-11-10', 123_456)];
    const w = weekProfit(rows, now);
    expect(w.prevDays).toBe(1);
    expect(w.prevProfit).toBe(99_000);
    expect(w.days).toBe(1);
    expect(w.profit).toBe(10_000);
  });

  it('周三视角：本周从本周一开始', () => {
    const w = weekProfit([], new Date('2026-11-25T12:00:00Z'));
    expect(w.start).toBe('2026-11-23');
    expect(w.end).toBe('2026-11-29');
  });

  it('空数据 → 全零 + prevProfit=null', () => {
    const w = weekProfit([], now);
    expect(w).toEqual({ start: '2026-11-23', end: '2026-11-29', profit: 0, income: 0, days: 0, prevProfit: null, prevDays: 0 });
  });

  it('与 buildRows 链路联通（finance_daily 记录 → 周利润）', () => {
    const raw: FinanceRaw = {
      dailyIncome: 54_426_350, advertisingBudget: 11_000_000, wagesSum: 19_660_000,
      effectivenessSum: 1_553, customers: 3, employeesHired: 18,
      stockItems: [{ name: 'Salt (ton)', cost: 0, rrp: 0, price: 0, inStock: 5198, onOrder: 0, soldAmount: 5821, soldWorth: 54_426_350 }],
    };
    const rows = buildRows([{ date: '2026-11-28', ts: 0, source: 'collect', raw }]);
    const w = weekProfit(rows, new Date('2026-11-29T12:00:00Z'));
    expect(w.days).toBe(1);
    expect(w.profit).toBe(23_766_350); // F1 锚点利润
  });
});

describe('weekSparkline（hero 迷你趋势线：本周 7 天逐日利润，缺失日断点）', () => {
  const now = new Date('2026-11-29T12:00:00Z'); // 周日 → 本周 11-23 ~ 11-29
  const row = (date: string, profit: number) =>
    ({ date, profit, income: 0, wages: 0, ad: 0, cost: 0, effectiveness: 0, produced: 0, sold: 0, stock: 0, price: 0, source: 'collect' as const, customers: null, employeesHired: null, ts: 0 });

  it('7 个点对齐周一~周日；无记录日 → null 断点', () => {
    const pts = weekSparkline([row('2026-11-24', 10_000), row('2026-11-26', 5_000)], now);
    expect(pts).toHaveLength(7);
    expect(pts[0]).toEqual({ date: '2026-11-23', profit: null });
    expect(pts[1]).toEqual({ date: '2026-11-24', profit: 10_000 });
    expect(pts[6]).toEqual({ date: '2026-11-29', profit: null });
  });

  it('范围外行不混入', () => {
    const pts = weekSparkline([row('2026-11-22', 99_000)], now);
    expect(pts.every((p) => p.profit == null)).toBe(true);
  });

  it('空数据 → 全 null（视图显示占位）', () => {
    expect(weekSparkline([], now).every((p) => p.profit == null)).toBe(true);
  });
});

// ── 应用层用例（lib/app/dashboard.ts）：跨域编排口径 == 各域函数直算 ──
describe('buildDashboardView（应用层用例：员工域 + 经营域）', () => {
  const NOW = new Date('2026-11-29T12:00:00Z');
  const employees = Array.from({ length: 18 }, (_, i) => emp({ id: i + 1 }));
  const company: CompanyData = {
    profile: PROFILE, detailed: DETAILED, employees, news: {}, typeId: 38, fetchedAt: 0,
  };
  const RAW: FinanceRaw = {
    dailyIncome: 54_426_350, advertisingBudget: 11_000_000, wagesSum: 19_660_000,
    effectivenessSum: 1_553, customers: 3, employeesHired: 18,
    stockItems: [{ name: 'Salt (ton)', cost: 0, rrp: 7500, price: 9350, inStock: 5198, onOrder: 0, soldAmount: 5821, soldWorth: 54_426_350 }],
  };
  const records: FinanceRecord[] = [{ date: '2026-11-27', ts: 0, source: 'collect', raw: RAW }];

  it('各字段与对应域函数直算一致（库存预警吃公司的仓库容量）', () => {
    const v = buildDashboardView(company, records, NOW);
    expect(v.kpis).toEqual(buildKpis(PROFILE, DETAILED, employees));
    expect(v.info).toEqual(buildInfo(PROFILE, DETAILED, 38));
    expect(v.stats).toEqual(buildStats(employees, Math.floor(NOW.getTime() / 1000), PROFILE));
    expect(v.trains).toEqual(trainsWarning(12, 4));
    expect(v.debuff).toEqual(debuffEmployees(employees));
    expect(v.rows).toEqual(buildRows(records));
    expect(v.stockSnap).toEqual(resolveStockItems(records));
    expect(v.stock).toEqual(stockWarnings(resolveStockItems(records).items, resolveStorageSpace(DETAILED)));
    expect(v.week).toEqual(weekProfit(buildRows(records), NOW));
    expect(v.spark).toEqual(weekSparkline(buildRows(records), NOW));
  });

  it('company=null：不抛错，公司侧按空数据退化，经营侧照常', () => {
    const v = buildDashboardView(null, records, NOW);
    expect(v.kpis.hired).toBe(0);
    expect(v.kpis.capacity).toBe(0);
    expect(v.stats.count).toBe(0);
    expect(v.trains.current).toBeNull();
    expect(v.stock.storageSpace).toBe(0);       // 容量未知 → 预警降级
    expect(v.week.days).toBe(1);                // 经营记录不受影响
  });
});
