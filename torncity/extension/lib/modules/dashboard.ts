// 公司仪表盘纯函数模块（Node 可测，禁 DOM/chrome）—— 口径来源 docs/公司仪表盘/需求文档.md
// 三指标（效率/人气/环境）= 官方 v1 detailed 下发字段（tcm-ext 同款读取；v2 规范无此字段，
//   单位待 F2 实测确认需求 §10，当前直接展示 API 原值——决策 D4）。
// 库存预警按通用版硬约束实现（决策 D5）：最大余数法建议库存 + 缺货/售罄全量判定，
//   0 商品/单商品/多商品/全零销量均有确定行为。
// Debuff 阈值固定 5（决策 D7）；训练上限 20/天（tcm-ext 口径，F2 待核需求 §10-4）。
import { numOr0, type FinanceRow, type StockItemRaw } from './finance';

export const MAX_DAILY_TRAINS = 20; // 每日训练次数上限（tcm-ext 口径；F2 实测核对）
export const DEBUFF_THRESHOLD = 5;  // Debuff 预警阈值（决策 D7：固定值）

// ── KPI 区（需求 §3.1，8 卡） ──

export interface DashKpis {
  rating: number;             // profile.rating（0–10 星）
  dailyIncome: number;
  weeklyIncome: number;
  hired: number;
  capacity: number;           // 0 = 未知
  funds: number;              // detailed.company_funds（缺 → profile.funds）
  efficiency: number | null;  // 官方三指标；缺字段 → null（展示 '—'，不造 0，需求 §5）
  popularity: number | null;
  environment: number | null;
}

/** v1 detailed 缺失/空串 → null（与「值为 0」区分；宽容数值化仍兜底 NaN） */
function metric(v: unknown): number | null {
  if (v == null || v === '') return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
}

export function buildKpis(
  profile: Record<string, any> | null,
  detailed: Record<string, any> | null,
  employees: { id: number }[],
): DashKpis {
  const p = profile || {}, d = detailed || {};
  return {
    rating: numOr0(p.rating),
    dailyIncome: numOr0(p.daily_income) || numOr0(d.daily_income),
    weeklyIncome: numOr0(p.weekly_income) || numOr0(d.weekly_income),
    hired: numOr0(p.employees?.hired) || employees.length,
    capacity: numOr0(p.employees?.capacity),
    funds: numOr0(d.company_funds) || numOr0(p.funds),
    efficiency: metric(d.efficiency),
    popularity: metric(d.popularity),
    environment: metric(d.environment),
  };
}

// ── 公司信息卡（需求 §3.2） ──

export interface DashInfo {
  name: string;
  daysOld: number;
  trains: number | null;      // detailed.trains_available
  adBudget: number;
  typeId: number;
}

export function buildInfo(profile: Record<string, any> | null, detailed: Record<string, any> | null, typeId: number): DashInfo {
  const p = profile || {}, d = detailed || {};
  return {
    name: String(p.name || ''),
    daysOld: numOr0(p.days_old),
    trains: metric(d.trains_available),
    adBudget: numOr0(d.advertising_budget),
    typeId: numOr0(typeId),
  };
}

// ── 统计概览卡（需求 §3.3） ──

export interface EmployeeLike {
  id: number;
  wage?: number;
  last_action?: { timestamp?: number } | null;
  effectiveness?: Record<string, unknown> | null;
}

export interface DashStats {
  count: number;
  avgEffectiveness: number;   // Σ effectiveness.total ÷ 人数（人数变化后仍可比的质量分）
  totalWages: number;
  active: number;             // 24h 内有动作
  inactive: number;           // >24h 未活跃
  unknownActive: number;      // 无 last_action 数据（不计入前两者）
  dailyCustomers: number;
  weeklyCustomers: number;
}

const DAY_SEC = 86_400;

export function buildStats(employees: EmployeeLike[], nowSec: number, profile: Record<string, any> | null): DashStats {
  const p = profile || {};
  let effSum = 0, wages = 0, active = 0, inactive = 0, unknown = 0;
  for (const e of employees || []) {
    effSum += numOr0((e.effectiveness || {}).total);
    wages += numOr0(e.wage);
    const ts = numOr0(e.last_action?.timestamp);
    if (ts <= 0) unknown++;
    else if (nowSec - ts < DAY_SEC) active++;
    else inactive++;
  }
  const count = (employees || []).length;
  return {
    count,
    avgEffectiveness: count ? effSum / count : 0,
    totalWages: wages,
    active, inactive, unknownActive: unknown,
    dailyCustomers: numOr0(p.daily_customers),
    weeklyCustomers: numOr0(p.weekly_customers),
  };
}

// ── 库存预警（需求 §3.4 B，通用版硬约束） ──

export interface StockWarnInput {
  name: string;
  inStock: number;
  onOrder: number;
  soldAmount: number;
}

/** 最大余数法：按销量权重把仓库总容量分配到各商品（合计 ≤ 容量；全零权重均分；容量 ≤0 / 无商品 → {}） */
export function allocateBySales(
  names: string[],
  storageSpace: number,
  weightsByName: Record<string, number>,
): Record<string, { target: number; sharePct: number }> {
  if (!storageSpace || storageSpace <= 0 || !names?.length) return {};
  const names2 = names.filter(Boolean);
  if (!names2.length) return {};
  let weights = names2.map((n) => Math.max(0, numOr0(weightsByName?.[n])));
  let totalW = weights.reduce((s, w) => s + w, 0);
  if (totalW <= 0) {            // 全零销量 → 均分（各权重 1）
    weights = names2.map(() => 1);
    totalW = names2.length;
  }
  const exacts = weights.map((w) => (storageSpace * w) / totalW);
  const floors = exacts.map((e) => Math.floor(e));
  const remainder = storageSpace - floors.reduce((s, f) => s + f, 0);
  const order = exacts
    .map((e, i) => ({ i, frac: e - Math.floor(e) }))
    .sort((a, b) => b.frac - a.frac || a.i - b.i); // 小数部分大者先补；平局保持输入序
  for (let r = 0; r < remainder; r++) floors[order[r % order.length].i]++;

  const out: Record<string, { target: number; sharePct: number }> = {};
  names2.forEach((n, i) => {
    out[n] = { target: floors[i], sharePct: (weights[i] / totalW) * 100 };
  });
  return out;
}

/** 仓库总容量：detailed.storage_space（缺失 → detailed.upgrades.storage_space → 0=未知） */
export function resolveStorageSpace(detailed: Record<string, any> | null): number {
  const d = detailed || {};
  return numOr0(d.storage_space) || numOr0(d.upgrades?.storage_space);
}

export interface StockWarnItem extends StockWarnInput {
  target: number | null;      // 建议库存（容量未知 → null，需求 §3.4 B 降级）
  sharePct: number;
  daysLeft: number | null;    // 预计售罄天数（sold=0 → '—' 不误报）
  level: 'none' | 'warn' | 'out';
  reason: string;
}

export interface StockWarnResult {
  storageSpace: number;       // 0 = 未知
  items: StockWarnItem[];
  warnCount: number;
}

/**
 * 逐商品预警判定（需求 §3.4 B 判定序）：无货且无在途 → 缺货（有在途）→ 低于建议 30% → 预计售罄。
 * 售罄天数：≥1 天用总量（现货+在途）、<1 天仅用现货（tcm-ext 口径）。
 * 输出排序：out → warn → none；同级 daysLeft 升序（null 最后）。
 */
export function stockWarnings(items: StockWarnInput[], storageSpace: number): StockWarnResult {
  const space = numOr0(storageSpace);
  const list = (items || []).map((it) => ({
    name: String(it.name || ''),
    inStock: numOr0(it.inStock),
    onOrder: numOr0(it.onOrder),
    soldAmount: numOr0(it.soldAmount),
  }));
  const alloc = allocateBySales(list.map((i) => i.name), space,
    Object.fromEntries(list.map((i) => [i.name, i.soldAmount])));

  const out: StockWarnItem[] = list.map((it) => {
    const total = it.inStock + it.onOrder;
    const a = alloc[it.name];
    const target = a ? a.target : null;
    let daysLeft: number | null = null;
    if (it.soldAmount > 0) {
      const base = it.inStock / it.soldAmount;
      daysLeft = base > 1 ? total / it.soldAmount : base;
    }
    let level: StockWarnItem['level'] = 'none';
    let reason = '';
    if (it.inStock === 0 && it.onOrder === 0) {
      level = 'out'; reason = '无货且无在途';
    } else if (it.inStock === 0) {
      level = 'out'; reason = `缺货（在途 ${it.onOrder}）`;
    } else if (target != null && target > 0 && total < target * 0.3) {
      level = 'warn'; reason = `库存极低（${it.inStock}/${target}）`;
    } else if (it.soldAmount > 0 && total < it.soldAmount * 2) {
      level = 'warn'; reason = `预计 ${daysLeft!.toFixed(1)} 天售罄`;
    }
    return { ...it, target, sharePct: a ? a.sharePct : 0, daysLeft, level, reason };
  });

  const rank = { out: 0, warn: 1, none: 2 } as const;
  out.sort((x, y) =>
    rank[x.level] - rank[y.level]
    || (x.daysLeft ?? Infinity) - (y.daysLeft ?? Infinity));
  return { storageSpace: space, items: out, warnCount: out.filter((i) => i.level !== 'none').length };
}

// ── 员工 Debuff 监控（需求 §3.4 C，阈值固定 5——决策 D7） ──

export interface DebuffEmp {
  id: number;
  name: string;
  addiction: number;
  inactivity: number;
  wrongGender: number;
  total: number;   // 三项负分代数和（≤ −threshold 入选）
  details: string;
}

export function debuffEmployees(employees: EmployeeLike[], threshold: number = DEBUFF_THRESHOLD): DebuffEmp[] {
  const out: DebuffEmp[] = [];
  for (const e of employees || []) {
    const comp = e.effectiveness || {};
    const addiction = numOr0(comp.addiction);
    const inactivity = numOr0(comp.inactivity);
    const wrongGender = numOr0(comp.wrong_gender);
    const total = addiction + inactivity + wrongGender;
    if (total > -threshold) continue;
    const parts: string[] = [];
    if (addiction < 0) parts.push(`毒瘾 ${addiction}`);
    if (inactivity < 0) parts.push(`未活跃 ${inactivity}`);
    if (wrongGender < 0) parts.push(`性别 ${wrongGender}`);
    out.push({ id: e.id, name: String((e as { name?: string }).name || e.id), addiction, inactivity, wrongGender, total, details: parts.join(' ') });
  }
  return out.sort((a, b) => a.total - b.total); // 最差在前
}

// ── 可用训练频次预警（需求 §3.4 A） ──

export interface TrainsWarn {
  current: number | null;
  forecast: number | null;    // 明日 = 当前 + 星级（每日按星级发 1-N 次）
  maxDaily: number;
  over: boolean;
}

export function trainsWarning(trainsAvailable: number | null, rating: number, maxDaily: number = MAX_DAILY_TRAINS): TrainsWarn {
  const cur = trainsAvailable == null ? null : numOr0(trainsAvailable);
  const forecast = cur == null ? null : cur + Math.max(0, numOr0(rating));
  return { current: cur, forecast, maxDaily, over: forecast != null && forecast > maxDaily };
}

// ── 周收益摘要（需求 §3.5，本项目独有；周一起算的自然周，UTC） ──

export interface WeekProfit {
  start: string;          // 本周一 YYYY-MM-DD（UTC）
  end: string;            // 本周日
  profit: number;
  income: number;
  days: number;           // 本周实际样本天数（缺失日不摊平）
  prevProfit: number | null;  // 上周无样本 → null
  prevDays: number;
}

const DAY_MS = 86_400_000;

/** 本周一 00:00 UTC 的毫秒时间戳（周一起算自然周） */
function weekStartMs(now: Date): number {
  const utcDow = (now.getUTCDay() + 6) % 7; // Mon=0 … Sun=6
  return Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() - utcDow);
}

export function weekProfit(rows: FinanceRow[], now: Date = new Date()): WeekProfit {
  const startMs = weekStartMs(now);
  const start = new Date(startMs).toISOString().slice(0, 10);
  const end = new Date(startMs + 6 * DAY_MS).toISOString().slice(0, 10);
  const prevStart = new Date(startMs - 7 * DAY_MS).toISOString().slice(0, 10);
  const prevEnd = new Date(startMs - DAY_MS).toISOString().slice(0, 10);

  let profit = 0, income = 0, days = 0;
  let prevProfit = 0, prevDays = 0;
  for (const r of rows || []) {
    if (r.date >= start && r.date <= end) { profit += r.profit; income += r.income; days++; }
    else if (r.date >= prevStart && r.date <= prevEnd) { prevProfit += r.profit; prevDays++; }
  }
  return { start, end, profit, income, days, prevProfit: prevDays ? prevProfit : null, prevDays };
}

// ── 周趋势迷你折线（hero 条 sparkline；缺失日断点，不造数据） ──

export interface SparkPoint { date: string; profit: number | null }

/** 本周 7 天（周一→周日）逐日利润；无记录日 → null（断线） */
export function weekSparkline(rows: FinanceRow[], now: Date = new Date()): SparkPoint[] {
  const startMs = weekStartMs(now);
  const byDate = new Map<string, number>();
  for (const r of rows || []) byDate.set(r.date, r.profit);
  const out: SparkPoint[] = [];
  for (let i = 0; i < 7; i++) {
    const date = new Date(startMs + i * DAY_MS).toISOString().slice(0, 10);
    const profit = byDate.get(date);
    out.push({ date, profit: profit === undefined ? null : profit });
  }
  return out;
}

// ── 库存数据源（需求 §4.3，决策 D6：复用 finance_daily 最新记录；采集行含逐商品明细，冰蛙行降级为汇总） ──

export interface StockSnapshot {
  items: { name: string; inStock: number; onOrder: number; soldAmount: number }[];
  date: string | null;          // 快照归属日（null = 无任何记录）
  kind: 'raw' | 'aggregate' | 'none';
  // raw = 采集行逐商品明细（精确）；aggregate = 冰蛙行 11 列汇总合成（单产品公司精确，
  // 多产品公司仅总量参考，且无在途信息）；none = 无记录
}

/** finance_daily 最新记录 → 库存快照：优先采集 raw（逐商品），无 raw 时用冰蛙 cols 汇总合成（降级） */
export function resolveStockItems(
  records: { date: string; ts?: number; source?: string; raw?: { stockItems?: StockItemRaw[] }; cols?: { stock?: number; sold?: number } }[],
): StockSnapshot {
  let bestRaw: { date: string; raw: { stockItems?: StockItemRaw[] } } | null = null;
  let bestCols: { date: string; stock: number; sold: number } | null = null;
  for (const r of records || []) {
    if (!r || !r.date) continue;
    if (r.raw && (!bestRaw || r.date > bestRaw.date)) bestRaw = r as { date: string; raw: { stockItems?: StockItemRaw[] } };
    if (r.cols && (!bestCols || r.date > bestCols.date)) {
      bestCols = { date: r.date, stock: numOr0(r.cols.stock), sold: numOr0(r.cols.sold) };
    }
  }
  if (bestRaw) return { items: bestRaw.raw.stockItems || [], date: bestRaw.date, kind: 'raw' };
  if (bestCols) {
    return {
      items: [{ name: '全部商品（汇总）', inStock: bestCols.stock, onOrder: 0, soldAmount: bestCols.sold }],
      date: bestCols.date,
      kind: 'aggregate',
    };
  }
  return { items: [], date: null, kind: 'none' };
}
