// 经营数据衍生指标（Node 可测，禁 DOM/chrome）—— 口径来源 docs/公司仪表盘/需求文档.md §3.4/§3.5/§4.3
// 归属：经营域（库存预警、周收益、库存数据源只读 finance_daily，与员工域无关）。
// 库存预警按通用版硬约束实现（决策 D5）：最大余数法建议库存 + 缺货/售罄全量判定，
//   0 商品/单商品/多商品/全零销量均有确定行为。
// 跨域消费方：lib/app/dashboard.ts（应用层用例负责把公司仓库容量喂进 stockWarnings）。
import { type FinanceRow, type StockItemRaw } from './model';
import { numOr0 } from '../utils/num';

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
      level = 'warn'; reason = daysLeft != null ? `预计 ${daysLeft.toFixed(1)} 天售罄` : '库存偏低';
    }
    return { ...it, target, sharePct: a ? a.sharePct : 0, daysLeft, level, reason };
  });

  const rank = { out: 0, warn: 1, none: 2 } as const;
  out.sort((x, y) =>
    rank[x.level] - rank[y.level]
    || (x.daysLeft ?? Infinity) - (y.daysLeft ?? Infinity));
  return { storageSpace: space, items: out, warnCount: out.filter((i) => i.level !== 'none').length };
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
