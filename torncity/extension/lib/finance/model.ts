// 经营数据纯函数模块（Node 可测，禁 DOM/chrome）—— 域内纯函数，与 collect I/O、dashboard 推导同目录
// 口径来源：docs/经营数据/需求文档.md §2 —— 11 列公式与冰蛙宝鉴 company-history-items 完全对齐
// 归属规则（§2.2 v1.2 修订）：归属日 = 日报发布日（公司日结束日）。冰蛙实证：导入数据与官方日报
// 按发布日逐日 1:1 吻合（v1.1 误定为发布日−1，曾致同一天出现两行同值，已修）。
// 采集窗口 = 日报发布后至下一次日报前（约 24h，+2h 报告延迟宽限）；daily 字段保留至下次日报（F1 实测）。
// 宽容数值化 numOr0 已移入公共层 lib/utils/num.ts（经营域与员工域共用，避免跨域 import）。
import { numOr0 } from '../utils/num';

export interface StockItemRaw {
  name: string;
  cost: number;        // 单位成本（矿业 salt 自产为 0；贸易型公司 >0，通用版口径）
  rrp: number;
  price: number;       // 当前挂牌价
  inStock: number;
  onOrder: number;
  soldAmount: number;  // 当日售出件数（F1 实测：当日口径，每日随日报重置，非累计值）
  soldWorth: number;   // 当日销售总额
}

/** 采集时的原始字段（入库留存：展示列实时推导，公式修正不丢历史，需求 §2.3） */
export interface FinanceRaw {
  dailyIncome: number;        // profile.daily_income（当日毛收入）
  advertisingBudget: number;  // detailed.advertising_budget（广告预算设定值）
  wagesSum: number;           // Σ 全员 wage
  effectivenessSum: number;   // Σ 全员 effectiveness.total
  customers: number;          // profile.daily_customers（辅助信息，不进 11 列）
  employeesHired: number;     // 采集时员工数（辅助信息）
  stockItems: StockItemRaw[];
}

/** 11 列中的 10 个数字列（日期为记录键） */
export interface FinanceCols {
  income: number; wages: number; ad: number; cost: number; profit: number;
  effectiveness: number; produced: number; sold: number; stock: number; price: number;
}

export type FinanceSource = 'collect' | 'bingwa';

/** finance_daily 表行：collect 行存 raw（展示列实时推导）；bingwa 导入行无 raw，直接用自带 cols */
export interface FinanceRecord {
  date: string;              // 归属日 YYYY-MM-DD（UTC）
  ts: number;                // 采集/导入时间（ms）
  source: FinanceSource;
  raw?: FinanceRaw;
  cols?: FinanceCols;
}

/** 视图行（明细表/图表/汇总共用），构建后按日期升序 */
export interface FinanceRow extends FinanceCols {
  date: string;
  source: FinanceSource;
  customers: number | null;
  employeesHired: number | null;
  ts: number;
}

/** Unix 秒 → UTC 日期键（日报发布日归属用；与 todayKey 同为 UTC 00:00 自然日，2026-12-07 口径统一后一致） */
export function dateKeyOfTs(tsSec: number): string {
  return new Date(tsSec * 1000).toISOString().slice(0, 10);
}

/** YYYY-MM-DD 的前一天（UTC）；非法输入返回 '' */
export function prevDateKey(date: string): string {
  const t = Date.parse(date + 'T00:00:00Z');
  return Number.isNaN(t) ? '' : new Date(t - 86_400_000).toISOString().slice(0, 10);
}

/** 剥离 HTML 标签（news 文本可能含员工链接） */
export function stripTags(s: string): string {
  return String(s || '').replace(/<[^>]*>/g, '');
}

/** 日报条目识别：官方格式 `Weekday report: We had a total of N customers and made a gross income of $X.`（F1 实测） */
export function isReportText(text: string): boolean {
  return /report\s*:/i.test(stripTags(text));
}

export interface GateInput { text: string; ts: number }  // ts: Unix 秒
export interface GateResult {
  ok: boolean;
  date: string | null;    // 目标归属日（no-report 时为 null）
  reason: 'no-report' | 'stale' | 'exists' | 'ok';
}

/**
 * 采集闸门（需求 §2.2 v1.2）：
 * - 最新日报 → 目标归属日 = date(最新日报发布 ts)（公司日结束日；与冰蛙宝鉴标签一致，导入数据实证）
 * - 新鲜度：now − 最新日报 ≤ 26h（24h 窗口 + 2h 报告延迟宽限；daily 字段保留至下次日报，早晚采集同标签无漂移）
 * - 先到先得：目标日已有记录 → exists（不覆盖；导入弹窗提供显式覆盖选项）
 * 判定顺序：no-report → exists → stale → ok
 */
export function collectGate(news: GateInput[], nowMs: number, existingDates: Iterable<string>): GateResult {
  const dates = new Set(existingDates);
  let latest = 0;
  for (const n of news || []) {
    if (n && n.ts > latest && isReportText(n.text)) latest = n.ts;
  }
  if (!latest) return { ok: false, date: null, reason: 'no-report' };
  const target = dateKeyOfTs(latest);
  if (dates.has(target)) return { ok: false, date: target, reason: 'exists' };
  const nowSec = Math.floor(nowMs / 1000);
  if (nowSec - latest > 26 * 3600) return { ok: false, date: target, reason: 'stale' };
  return { ok: true, date: target, reason: 'ok' };
}

/**
 * 11 列推导（需求 §2.1，冰蛙宝鉴公式）：
 * 收入=daily_income · 工资=Σwage · 广告费=advertising_budget · 成本=Σ(sold×cost)
 * 利润=收入−工资−广告费−成本 · 总效率=Σeff.total · 销量=Σsold_amount · 库存=Σin_stock
 * 产量=今日库存+今日销量−昨日库存（prevStock=null 时=销量，冰蛙同款兜底）
 * 单价=Σsold_worth÷Σsold_amount 取整（销量 0 → 0）
 */
export function deriveCols(raw: FinanceRaw, prevStock: number | null): FinanceCols {
  let sold = 0, stock = 0, worth = 0, cost = 0;
  for (const s of raw.stockItems || []) {
    sold += numOr0(s.soldAmount);
    stock += numOr0(s.inStock);
    worth += numOr0(s.soldWorth);
    cost += numOr0(s.soldAmount) * numOr0(s.cost);
  }
  return {
    income: numOr0(raw.dailyIncome),
    wages: numOr0(raw.wagesSum),
    ad: numOr0(raw.advertisingBudget),
    cost: Math.round(cost),
    profit: numOr0(raw.dailyIncome) - numOr0(raw.wagesSum) - numOr0(raw.advertisingBudget) - cost,
    effectiveness: numOr0(raw.effectivenessSum),
    produced: prevStock == null ? sold : stock + sold - prevStock,
    sold,
    stock,
    price: sold > 0 ? Math.round(worth / sold) : 0,
  };
}

/**
 * 记录集 → 视图行（按日期升序）。
 * collect 行：由 raw 实时推导，产量用「恰好前一记录日（D−1）」的库存链；
 * bingwa 行：直接使用导入自带列（无 raw，需求 §2.3）。
 */
export function buildRows(records: FinanceRecord[]): FinanceRow[] {
  const sorted = (records || [])
    .filter((r) => r && r.date && (r.raw || r.cols))
    .sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0));

  const stockByDate = new Map<string, number>();
  for (const r of sorted) {
    if (r.raw) {
      let s = 0;
      for (const it of r.raw.stockItems || []) s += numOr0(it.inStock);
      stockByDate.set(r.date, s);
    } else if (r.cols) {
      stockByDate.set(r.date, numOr0(r.cols.stock));
    }
  }

  const rows: FinanceRow[] = [];
  for (const r of sorted) {
    if (r.raw) {
      const prev = stockByDate.get(prevDateKey(r.date)); // undefined = 无恰好前一日记录 → 产量=销量
      const cols = deriveCols(r.raw, prev === undefined ? null : prev);
      rows.push({
        date: r.date, source: r.source, ts: r.ts, ...cols,
        customers: numOr0(r.raw.customers) || null,
        employeesHired: numOr0(r.raw.employeesHired) || null,
      });
    } else {
      const c = r.cols;
      if (!c) continue;                    // 既无 raw 也无解析列（防御）：不产出该行
      rows.push({
        date: r.date, source: r.source, ts: r.ts,
        income: numOr0(c.income), wages: numOr0(c.wages), ad: numOr0(c.ad), cost: numOr0(c.cost),
        profit: numOr0(c.profit), effectiveness: numOr0(c.effectiveness),
        produced: numOr0(c.produced), sold: numOr0(c.sold), stock: numOr0(c.stock), price: numOr0(c.price),
        customers: null, employeesHired: null,
      });
    }
  }
  return rows;
}

export type RangeKey = '7' | '30' | 'this_month' | 'month' | 'all';

/**
 * 范围过滤（需求 §6.1；输入须为 buildRows 的升序输出）：
 * - 7/30：以最新记录日为终点向前 N 个自然日（窗口不浪费无数据空日）
 * - this_month：本月（今天所在 UTC 自然月）1 号 00:00 至今
 * - month：上个 UTC 自然月（今天所在月的前一月）
 * - all：全部
 */
export function filterRows(rows: FinanceRow[], range: RangeKey, now: Date = new Date()): FinanceRow[] {
  if (!rows || !rows.length) return [];
  if (range === 'all') return rows;
  if (range === 'this_month') {
    const y = now.getUTCFullYear(), m = now.getUTCMonth(); // 0-based
    const from = new Date(Date.UTC(y, m, 1)).toISOString().slice(0, 10);
    const to = now.toISOString().slice(0, 10); // 上限=今天，避免展示未来日期的脏行
    return rows.filter((r) => r.date >= from && r.date <= to);
  }
  if (range === 'month') {
    const y = now.getUTCFullYear(), m = now.getUTCMonth(); // 0-based
    const from = new Date(Date.UTC(y, m - 1, 1)).toISOString().slice(0, 10);
    const to = new Date(Date.UTC(y, m, 0)).toISOString().slice(0, 10); // day 0 = 上月最后一天
    return rows.filter((r) => r.date >= from && r.date <= to);
  }
  const n = range === '7' ? 7 : 30;
  const anchor = rows[rows.length - 1].date;
  const from = new Date(Date.parse(anchor + 'T00:00:00Z') - (n - 1) * 86_400_000).toISOString().slice(0, 10);
  return rows.filter((r) => r.date >= from && r.date <= anchor);
}

export type SummaryKeys = 'income' | 'wages' | 'ad' | 'cost' | 'profit' | 'produced' | 'sold';

export interface FinanceSummary {
  days: number;
  totals: Record<SummaryKeys, number>;
  /** 日均 = 合计 ÷ 实际样本天数（需求 §7，缺失日不摊平） */
  avgs: Record<SummaryKeys, number>;
  avgEffectiveness: number;
  /** 加权单价 = Σ(price×sold)/Σsold（区间口径；0 销量 → 0） */
  weightedPrice: number;
  /** 利润率 = Σ利润/Σ收入（收入 0 → null） */
  profitRate: number | null;
  bestDay: { date: string; profit: number } | null;
  worstDay: { date: string; profit: number } | null;
  /** 最新记录日的库存（绝对值非流量） */
  latestStock: number | null;
}

/** 区间汇总（需求 §7）。输入顺序不敏感（内部按日期排序取最新库存）。 */
export function summarize(rows: FinanceRow[]): FinanceSummary {
  const list = [...(rows || [])].sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0));
  const days = list.length;
  const totals: Record<SummaryKeys, number> = { income: 0, wages: 0, ad: 0, cost: 0, profit: 0, produced: 0, sold: 0 };
  let eff = 0, priceSold = 0, soldAll = 0;
  let best: { date: string; profit: number } | null = null;
  let worst: { date: string; profit: number } | null = null;
  for (const r of list) {
    totals.income += r.income;
    totals.wages += r.wages;
    totals.ad += r.ad;
    totals.cost += r.cost;
    totals.profit += r.profit;
    totals.produced += r.produced;
    totals.sold += r.sold;
    eff += r.effectiveness;
    priceSold += r.price * r.sold;
    soldAll += r.sold;
    if (!best || r.profit > best.profit) best = { date: r.date, profit: r.profit };
    if (!worst || r.profit < worst.profit) worst = { date: r.date, profit: r.profit };
  }
  const d = days || 1;
  const avgs = { income: totals.income / d, wages: totals.wages / d, ad: totals.ad / d, cost: totals.cost / d, profit: totals.profit / d, produced: totals.produced / d, sold: totals.sold / d };
  return {
    days,
    totals,
    avgs,
    avgEffectiveness: days ? eff / days : 0,
    weightedPrice: soldAll ? Math.round(priceSold / soldAll) : 0,
    profitRate: totals.income ? totals.profit / totals.income : null,
    bestDay: days ? best : null,
    worstDay: days ? worst : null,
    latestStock: days ? list[days - 1].stock : null,
  };
}
