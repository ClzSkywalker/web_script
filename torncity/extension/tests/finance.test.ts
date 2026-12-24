// 经营数据纯函数锚点（口径：docs/经营数据/需求文档.md §2；数字锚点 = F1 接口实测 2026-11-29 真实数据）
import { describe, it, expect } from 'vitest';
import { collectGate, dateKeyOfTs, prevDateKey, deriveCols, buildRows, filterRows, summarize, isReportText, type FinanceRaw, type FinanceRecord, type FinanceRow, parseBingwa, buildRaw, newsItems } from '../lib/finance';

// ── F1 实测锚点（Torn 时间 2026-11-29 01:51 UTC 抓取，归属 11-27 公司日） ──
const RAW_ANCHOR: FinanceRaw = {
  dailyIncome: 54_426_350,
  advertisingBudget: 11_000_000,
  wagesSum: 19_660_000,      // Σ 18 人 wage
  effectivenessSum: 1_553,   // Σ 18 人 effectiveness.total
  customers: 3,
  employeesHired: 18,
  stockItems: [
    { name: 'Salt (ton)', cost: 0, rrp: 7500, price: 9350, inStock: 5198, onOrder: 0, soldAmount: 5821, soldWorth: 54_426_350 },
  ],
};

const mkRaw = (over: Partial<FinanceRaw>): FinanceRaw => ({ ...RAW_ANCHOR, ...over });
const rec = (date: string, raw: FinanceRaw, source: 'collect' | 'bingwa' = 'collect'): FinanceRecord =>
  ({ date, ts: 0, source, raw });

// ── 基础工具 ──
describe('日期工具', () => {
  it('dateKeyOfTs：Unix 秒 → UTC 日期键', () => {
    expect(dateKeyOfTs(Date.UTC(2026, 10, 28, 18, 3, 58) / 1000)).toBe('2026-11-28');
    expect(dateKeyOfTs(Date.UTC(2026, 10, 29, 1, 51, 10) / 1000)).toBe('2026-11-29');
  });

  it('prevDateKey：跨月边界', () => {
    expect(prevDateKey('2026-11-27')).toBe('2026-11-26');
    expect(prevDateKey('2026-03-01')).toBe('2026-02-28');
    expect(prevDateKey('bad')).toBe('');
  });

  it('isReportText：识别日报（剥 HTML 后匹配 report:）', () => {
    expect(isReportText('Saturday report: We had a total of 3 customers and made a gross income of $54,426,350.')).toBe(true);
    expect(isReportText('Mill Operator <a href="x">A</a> has been trained by the director')).toBe(false);
    expect(isReportText('Wednesday report: We had a total of 0 customers')).toBe(true);
  });
});

// ── 采集闸门（需求 §2.2 v1.2：归属日 = 日报发布日，与冰蛙标签一致） ──
describe('采集闸门', () => {
  const reportTs = Date.UTC(2026, 10, 28, 18, 3, 58) / 1000; // 11-28 18:03 UTC 日报（周六报）
  const news = [
    { text: 'Mill Operator <a href="x">A</a> has been trained by the director', ts: reportTs - 3600 },
    { text: 'Saturday report: We had a total of 3 customers and made a gross income of $54,426,350.', ts: reportTs },
  ];

  it('窗口内 → ok，归属日 = 日报发布日（11-28）', () => {
    const g = collectGate(news, reportTs * 1000 + 3600_000, []);
    expect(g.ok).toBe(true);
    expect(g.date).toBe('2026-11-28');
  });

  it('次日白天补采（同窗口）→ 归属日不变（无早晚漂移）', () => {
    const g = collectGate(news, reportTs * 1000 + 15 * 3600_000, []);
    expect(g.ok).toBe(true);
    expect(g.date).toBe('2026-11-28');
  });

  it('目标日已有记录 → exists（先到先得，不覆盖）', () => {
    const g = collectGate(news, reportTs * 1000 + 3600_000, ['2026-11-28']);
    expect(g.ok).toBe(false);
    expect(g.reason).toBe('exists');
  });

  it('超过 26h 窗口 → stale', () => {
    const g = collectGate(news, reportTs * 1000 + 27 * 3600_000, []);
    expect(g.ok).toBe(false);
    expect(g.reason).toBe('stale');
  });

  it('无日报条目 → no-report', () => {
    const g = collectGate([{ text: 'someone trained', ts: reportTs }], reportTs * 1000 + 3600_000, []);
    expect(g.ok).toBe(false);
    expect(g.reason).toBe('no-report');
  });
});

// ── 11 列推导（冰蛙公式，需求 §2.1） ──
describe('deriveCols（F1 实测锚点）', () => {
  it('锚点记录：利润 23,766,350 / 单价 9,350 / 成本 0 / 产量=销量（无昨日兜底）', () => {
    const c = deriveCols(RAW_ANCHOR, null);
    expect(c.income).toBe(54_426_350);
    expect(c.wages).toBe(19_660_000);
    expect(c.ad).toBe(11_000_000);
    expect(c.cost).toBe(0);                      // salt 自产
    expect(c.profit).toBe(23_766_350);           // 收入−工资−广告费−成本
    expect(c.effectiveness).toBe(1_553);
    expect(c.sold).toBe(5_821);
    expect(c.stock).toBe(5_198);
    expect(c.price).toBe(9_350);                 // sold_worth ÷ sold_amount == 挂牌价（F1 实测吻合）
    expect(c.produced).toBe(5_821);              // 首日无昨日记录 → 产量=销量（冰蛙兜底）
  });

  it('有昨日库存 → 产量 = 今日库存 + 今日销量 − 昨日库存', () => {
    const c = deriveCols(RAW_ANCHOR, 4_100);
    expect(c.produced).toBe(5_198 + 5_821 - 4_100);
  });

  it('多产品求和 + 贸易型公司成本口径', () => {
    const c = deriveCols(mkRaw({
      stockItems: [
        { name: 'A', cost: 100, rrp: 0, price: 0, inStock: 10, onOrder: 0, soldAmount: 3, soldWorth: 900 },
        { name: 'B', cost: 50, rrp: 0, price: 0, inStock: 0, onOrder: 5, soldAmount: 2, soldWorth: 500 },
      ],
    }), null);
    expect(c.stock).toBe(10);
    expect(c.sold).toBe(5);
    expect(c.price).toBe(Math.round(1400 / 5));  // 280
    expect(c.cost).toBe(3 * 100 + 2 * 50);       // 400（销货成本）
  });

  it('缺省字段宽容为 0，0 销量单价记 0', () => {
    const c = deriveCols(mkRaw({ stockItems: [], dailyIncome: undefined }), null);
    expect(c.sold).toBe(0);
    expect(c.price).toBe(0);
    expect(c.profit).toBe(0 - 19_660_000 - 11_000_000);
  });
});

// ── 行构建链（产量跨日推导 + 冰蛙行直通） ──
describe('buildRows', () => {
  const r26 = mkRaw({ stockItems: [{ ...RAW_ANCHOR.stockItems[0], inStock: 4_100, soldAmount: 5_000, soldWorth: 47_000_000 }] });

  it('连续两日：产量用前一日库存链', () => {
    const rows = buildRows([rec('2026-11-27', RAW_ANCHOR), rec('2026-11-26', r26)]);
    expect(rows.map((r) => r.date)).toEqual(['2026-11-26', '2026-11-27']); // 升序
    expect(rows[0].produced).toBe(5_000);                                  // 首日兜底
    expect(rows[1].produced).toBe(5_198 + 5_821 - 4_100);                  // 链式
  });

  it('缺口日：产量回退为销量（恰好前一日缺失）', () => {
    const rows = buildRows([rec('2026-11-26', r26), rec('2026-11-28', RAW_ANCHOR)]);
    expect(rows[1].produced).toBe(5_821); // 无 11-27 记录 → 兜底
  });

  it('冰蛙导入行直通自带列，且其库存参与后日产量链', () => {
    const bingwa: FinanceRecord = {
      date: '2026-11-26', ts: 1, source: 'bingwa',
      cols: { income: 47_000_000, wages: 19_000_000, ad: 11_000_000, cost: 0, profit: 17_000_000, effectiveness: 1_500, produced: 5_000, sold: 5_000, stock: 4_100, price: 9_400 },
    };
    const rows = buildRows([rec('2026-11-27', RAW_ANCHOR), bingwa]);
    expect(rows[0].source).toBe('bingwa');
    expect(rows[0].produced).toBe(5_000);                       // 直通
    expect(rows[0].customers).toBeNull();
    expect(rows[1].produced).toBe(5_198 + 5_821 - 4_100);       // 用冰蛙行库存做基准
  });

  it('raw/cols 全缺的脏行被过滤', () => {
    const rows = buildRows([{ date: '2026-11-26', ts: 0, source: 'collect' } as never]);
    expect(rows).toEqual([]);
  });
});

// ── 范围过滤（需求 §6.1） ──
describe('filterRows', () => {
  const dates = ['2026-10-30', '2026-11-20', '2026-11-24', '2026-11-27', '2026-11-28'];
  const rows: FinanceRow[] = dates.map((d) => ({
    date: d, source: 'collect', ts: 0, customers: null, employeesHired: null,
    income: 1, wages: 0, ad: 0, cost: 0, profit: 1, effectiveness: 0, produced: 0, sold: 0, stock: 0, price: 0,
  }));

  it('最近7天：以最新记录日为终点（11-28 − 6 天起窗，命中 11-24/11-27/11-28）', () => {
    expect(filterRows(rows, '7').map((r) => r.date)).toEqual(['2026-11-24', '2026-11-27', '2026-11-28']);
  });

  it('最近30天', () => {
    expect(filterRows(rows, '30').map((r) => r.date)).toEqual(['2026-10-30', '2026-11-20', '2026-11-24', '2026-11-27', '2026-11-28']);
  });

  it('当月 = 今天所在 UTC 自然月 1 号至今（now=11-29 → 只留 11 月记录）', () => {
    const now = new Date(Date.UTC(2026, 10, 29)); // 2026-11-29
    expect(filterRows(rows, 'this_month', now).map((r) => r.date)).toEqual(['2026-11-20', '2026-11-24', '2026-11-27', '2026-11-28']);
  });

  it('上个月 = 上个 UTC 自然月（now=11 月 → 10 月）', () => {
    const now = new Date(Date.UTC(2026, 10, 29)); // 2026-11-29
    expect(filterRows(rows, 'month', now).map((r) => r.date)).toEqual(['2026-10-30']);
  });

  it('全部', () => {
    expect(filterRows(rows, 'all')).toHaveLength(5);
  });
});

// ── 汇总（需求 §7） ──
describe('summarize', () => {
  const rows: FinanceRow[] = [
    { date: '2026-11-27', source: 'collect', ts: 0, customers: 3, employeesHired: 18, income: 54_426_350, wages: 19_660_000, ad: 11_000_000, cost: 0, profit: 23_766_350, effectiveness: 1_553, produced: 5_821, sold: 5_821, stock: 5_198, price: 9_350 },
    { date: '2026-11-26', source: 'bingwa', ts: 0, customers: null, employeesHired: null, income: 47_000_000, wages: 19_000_000, ad: 11_000_000, cost: 0, profit: 17_000_000, effectiveness: 1_500, produced: 5_000, sold: 5_000, stock: 4_100, price: 9_400 },
  ];

  it('合计/日均（÷ 实际样本天数）/加权单价/利润率', () => {
    const s = summarize(rows);
    expect(s.days).toBe(2);
    expect(s.totals.income).toBe(101_426_350);
    expect(s.totals.profit).toBe(40_766_350);
    expect(s.totals.sold).toBe(10_821);
    expect(s.avgs.profit).toBe(20_383_175);
    expect(s.avgEffectiveness).toBe(1_526.5);
    expect(s.weightedPrice).toBe(Math.round((9_350 * 5_821 + 9_400 * 5_000) / 10_821));
    expect(s.profitRate).toBeCloseTo(40_766_350 / 101_426_350, 12);
    expect(s.latestStock).toBe(5_198); // 最新记录日（升序末行）
  });

  it('最高/最低利润日', () => {
    const s = summarize(rows);
    expect(s.bestDay).toEqual({ date: '2026-11-27', profit: 23_766_350 });
    expect(s.worstDay).toEqual({ date: '2026-11-26', profit: 17_000_000 });
  });

  it('空集不抛错', () => {
    const s = summarize([]);
    expect(s.days).toBe(0);
    expect(s.profitRate).toBeNull();
    expect(s.bestDay).toBeNull();
    expect(s.latestStock).toBeNull();
  });
});

// ── 冰蛙导入解析（需求 §5.1） ──
describe('parseBingwa', () => {
  it('标准导出解析：字段 1:1 映射，字符串数字宽容转换', () => {
    const p = parseBingwa(JSON.stringify({
      '2026-11-20': { Date: '2026-11-20', Income: '47000000', Wages: 19_000_000, Ad: 11_000_000, Profit: 17_000_000, Effectiveness: 1_500, Produced: 5_000, Sold: 5_000, Stock: 4_100, Price: 9_400, Cost: 0, RecordTime: '19:00:00' },
    }));
    expect(p.invalid).toBe(0);
    expect(p.ok['2026-11-20']).toEqual({
      income: 47_000_000, wages: 19_000_000, ad: 11_000_000, cost: 0, profit: 17_000_000,
      effectiveness: 1_500, produced: 5_000, sold: 5_000, stock: 4_100, price: 9_400,
    });
  });

  it('坏 JSON / 非对象 / 缺 Income / 坏日期键 → 计入 invalid', () => {
    expect(parseBingwa('not json').invalid).toBe(1);
    expect(parseBingwa('[1,2]').invalid).toBe(1);
    const p = parseBingwa(JSON.stringify({
      '2026/11/20': { Income: 1 },
      '2026-11-21': { Wages: 5 },           // 缺 Income
      '2026-11-22': { Income: 2 },
    }));
    expect(p.invalid).toBe(2);
    expect(Object.keys(p.ok)).toEqual(['2026-11-22']);
  });
});

// ── 采集响应解析（lib/finance/collect.ts 的纯函数；v1 selections 混合响应形态） ──
describe('buildRaw / newsItems（采集响应解析）', () => {
  const V1 = {
    company: { daily_income: 54_426_350, daily_customers: 3 },
    company_detailed: { advertising_budget: 11_000_000 },
    company_employees: {
      1: { wage: 1_200_000, effectiveness: { total: 90 } },
      2: { wage: '800000', effectiveness: { total: 85 } },        // 字符串数字宽容转换
      3: { wage: 0, effectiveness: null },                          // 缺效能 → 0
    },
    company_stock: {
      'Salt (ton)': { cost: 0, rrp: 7500, price: '9350', in_stock: 5198, on_order: 0, sold_amount: 5821, sold_worth: 54_426_350 },
    },
    news: {
      1: { news: '<b>日报</b> 正文', timestamp: 1_764_000_000 },
      2: { news: '', timestamp: '1764000100' },
    },
  };

  it('buildRaw：公司字段直取，员工 wage/效能求和，库存逐项归一', () => {
    const r = buildRaw(V1);
    expect(r.dailyIncome).toBe(54_426_350);
    expect(r.advertisingBudget).toBe(11_000_000);
    expect(r.customers).toBe(3);
    expect(r.wagesSum).toBe(2_000_000);
    expect(r.effectivenessSum).toBe(175);
    expect(r.employeesHired).toBe(3);
    expect(r.stockItems).toEqual([
      { name: 'Salt (ton)', cost: 0, rrp: 7500, price: 9350, inStock: 5198, onOrder: 0, soldAmount: 5821, soldWorth: 54_426_350 },
    ]);
  });

  it('buildRaw：空响应不抛错，数字全部归 0、库存为空数组', () => {
    const r = buildRaw({});
    expect(r.dailyIncome).toBe(0);
    expect(r.wagesSum).toBe(0);
    expect(r.employeesHired).toBe(0);
    expect(r.stockItems).toEqual([]);
  });

  it('newsItems：text 保留原文（标签由闸门内部剥），timestamp 数值化', () => {
    expect(newsItems(V1)).toEqual([
      { text: '<b>日报</b> 正文', ts: 1_764_000_000 },
      { text: '', ts: 1_764_000_100 },
    ]);
    expect(newsItems({})).toEqual([]);
  });
});
