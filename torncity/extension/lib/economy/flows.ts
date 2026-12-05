// 交易明细（时间序流水）与收支构成（饼图分组）的派生层（纯函数，Node 可测）
// 契约见 docs/经济收益/收支构成与交易明细-方案.md：
//   ① 明细逐笔合计 + 区间摊派 === 对应饼图合计 === 结论带上的四个数（§3.2 闭合恒等式）
//   ② 内部往来 / 帮派物资 / 未归类都不进来（§3.3）
//   ③ 与 aggregate 用同一套规则：物品一律「发生当日市值」，现金取日志 data 的金额
import type { CashRow, ItemRow } from './aggregate';
import { catZh, titleZh } from './logText';
import { itemName } from './names';
import { summarizeData, type ParseBatchResult } from './parse';
import { RULES } from './rules';
import {
  CASH_LABEL, POINTS_ITEM_ID, POINTS_ITEM_NAME, isStockItem,
  type CashCategory, type FlowDir, type ItemQuote, type RawLogEntry,
} from './types';

/** 一条现金流水（一条日志 → 一行；金额为该条日志全部现金分录之和，与现金账行同一口径） */
export interface CashFlowRow {
  id: string;
  ts: number;
  category: CashCategory | null;
  label: string;
  dir: FlowDir;
  amount: number;
  ruleId: string;
  ruleLabel: string;
  /** 官方类型标题原文（英文，tooltip 与展开行核原文用） */
  title: string;
  /** 官方类别中文（details.category 映射，空 = 早期缓存没存类别） */
  officialCat: string;
  /** 官方类别原文（details.category，对官方日志用） */
  catEn: string;
  /** 官方类型标题的中文说明（去掉已在类别列展示的前缀） */
  titleZh: string;
  /** 日志 data 的中文摘要（行展开时核原文用） */
  raw: string;
  /** 确认属于收支但 data 里没有金额（如公司提取） */
  missing: boolean;
}

/** 一条物品流水（一条日志的一个物品分录 → 一行） */
export interface ItemFlowRow {
  id: string;
  ts: number;
  itemId: number;
  name: string;
  kind: 'in' | 'sale' | 'use';
  qty: number;
  unitPrice: number | null;
  amount: number;
  ruleId: string;
  ruleLabel: string;
  title: string;
  officialCat: string;
  catEn: string;
  titleZh: string;
  raw: string;
}

export interface Flows {
  /** 时间倒序 */
  cash: CashFlowRow[];
  /** 时间倒序 */
  item: ItemFlowRow[];
}

export interface FlowsInput {
  entries: RawLogEntry[];
  /** 与 buildReport 共享同一份解析结果，避免一次刷新解析两遍 */
  parsed: ParseBatchResult;
  quotes: Map<number, ItemQuote>;
  pointsPrice: number | null;
  companyIncome?: number;
  includeCasino?: boolean;
  from: number;
  to: number;
}

// 规则列给中文说明：catalog 是官方索引兜底层（规则表里没有这一条），直接显示 id 会是「catalog」这种黑话
const ruleLabel = (id: string): string => RULES.find((r) => r.id === id)?.label
  ?? (id === 'catalog' ? '官方日志索引（按官方类型判定）' : '');

export function buildFlows(input: FlowsInput): Flows {
  const rawById = new Map(input.entries.map((e) => [e.id, e.data ?? {}]));
  const unitPriceOf = (itemId: number): number | null => {
    const q = input.quotes.get(itemId);
    if (q) return q.unitPrice;
    return itemId === POINTS_ITEM_ID ? input.pointsPrice : null;
  };

  const cash: CashFlowRow[] = [];
  const item: ItemFlowRow[] = [];

  for (const e of input.parsed.events) {
    if (e.ts < input.from || e.ts > input.to) continue;
    // 内部往来：帮派 / 公司 / 银行之间搬钱，不进收支（与 aggregate 一致）
    if (e.internal) continue;
    // 关掉赌场 = 下注与赢回一起出账，只排一边会把赢的钱当凭空收入
    if (input.includeCasino === false && (e.cashCategory === 'casino' || e.cashCategory === 'casino_win')) continue;

    const cashPosts = e.posts.filter((p) => p.kind === 'cash');
    if (cashPosts.length && e.cashCategory) {
      const dir = CASH_LABEL[e.cashCategory]?.dir ?? cashPosts[0].dir;
      cash.push({
        id: e.id,
        ts: e.ts,
        category: e.cashCategory,
        label: CASH_LABEL[e.cashCategory]?.label ?? e.cashCategory,
        dir,
        amount: cashPosts.reduce((s, p) => s + p.amount, 0),
        ruleId: e.ruleId,
        ruleLabel: ruleLabel(e.ruleId),
        title: e.title,
        officialCat: catZh(e.category),
        catEn: e.category,
        titleZh: titleZh(e.title, rawById.get(e.id) ?? {}, e.category),
        raw: summarizeData(rawById.get(e.id) ?? {}),
        missing: !!e.missingAmount,
      });
    }

    for (const p of e.posts) {
      if (p.kind !== 'item' || !p.itemId) continue;
      // 帮派物资是表外备忘：只记数量，不进收支，也不进明细表（去「物品账」看）
      if (p.memo) continue;
      const qty = p.qty ?? 1;
      let unitPrice = unitPriceOf(p.itemId);
      if (unitPrice == null && isStockItem(p.itemId) && typeof p.value === 'number' && p.value > 0 && qty > 0) {
        unitPrice = p.value / qty;
      }
      const amount = unitPrice != null
        ? qty * unitPrice
        : (typeof p.value === 'number' && p.value > 0 ? p.value : 0);
      const kind: ItemFlowRow['kind'] = p.dir === 'in' ? 'in' : (p.reason === 'sale' || p.reason === 'gift' ? 'sale' : 'use');
      item.push({
        id: e.id,
        ts: e.ts,
        itemId: p.itemId,
        name: input.quotes.get(p.itemId)?.name ?? itemName(p.itemId)
          ?? (p.itemId === POINTS_ITEM_ID ? POINTS_ITEM_NAME : `#${p.itemId}`),
        kind,
        qty,
        unitPrice,
        amount,
        ruleId: e.ruleId,
        ruleLabel: ruleLabel(e.ruleId),
        title: e.title,
        officialCat: catZh(e.category),
        catEn: e.category,
        titleZh: titleZh(e.title, rawById.get(e.id) ?? {}, e.category),
        raw: summarizeData(rawById.get(e.id) ?? {}),
      });
    }
  }

  cash.sort((a, b) => b.ts - a.ts);
  item.sort((a, b) => b.ts - a.ts);
  return { cash, item };
}

/** 折叠单位：同一组流水（一条 = 一笔，count > 1 = 期间完全相同的 N 笔折叠成一条） */
export interface FlowGroup<T> {
  row: T;
  count: number;
  /** 组内最早 / 最晚一笔的时间（同一笔时两者相等） */
  from: number;
  to: number;
}

/** 现金流水的折叠键：科目 + 方向 + 金额 + 规则 + 原标题，任一不同就不合并 */
export const cashFlowKey = (r: CashFlowRow): string => [r.label, r.dir, r.amount, r.ruleId, r.title].join('\u0000');
/** 物品流水的折叠键：物品 + 性质 + 数量 + 金额 + 规则 + 原标题 */
export const itemFlowKey = (r: ItemFlowRow): string => [r.name, r.kind, r.qty, r.amount, r.ruleId, r.title].join('\u0000');

/**
 * 把「除了时间其余完全一样」的流水折成一条并保留时间跨度（1000 次彩票下注 → 一行 ×1000）。
 * 只影响展示：合计仍按未折叠的行算，所以「逐笔合计 = 报表总数」不受折叠影响。
 * 入参需已按时间倒序，输出保持首次出现的顺序。
 */
export function groupDuplicates<T extends { ts: number }>(rows: T[], keyOf: (row: T) => string): FlowGroup<T>[] {
  const map = new Map<string, FlowGroup<T>>();
  const order: string[] = [];
  for (const row of rows) {
    const key = keyOf(row);
    const hit = map.get(key);
    if (hit) {
      hit.count += 1;
      hit.from = Math.min(hit.from, row.ts);
      hit.to = Math.max(hit.to, row.ts);
      continue;
    }
    map.set(key, { row, count: 1, from: row.ts, to: row.ts });
    order.push(key);
  }
  return order.flatMap((k) => { const g = map.get(k); return g ? [g] : []; });
}

/** 区间摊派合计（明细页脚用：逐笔合计 + 摊派 = 全区间合计） */
export function proratedTotals(rows: CashFlowRow[]): { income: number; expense: number } {
  return rows.reduce((acc, r) => {
    if (r.dir === 'in') acc.income += r.amount; else acc.expense += r.amount;
    return acc;
  }, { income: 0, expense: 0 });
}

export const dayKeyOf = (ts: number): string => new Date(ts * 1000).toISOString().slice(0, 10);

export interface DailyRow {
  date: string;
  income: number;
  expense: number;
  net: number;
  count: number;
  /** 从区间首日累加到当天（与排序方向无关） */
  cumulative: number;
}

/** 按 UTC 自然日折叠现金流水：日期降序，累计净额从区间首日开始累加 */
export function dailyCashFlow(rows: CashFlowRow[]): DailyRow[] {
  const byDay = new Map<string, DailyRow>();
  for (const r of rows) {
    const date = dayKeyOf(r.ts);
    const d = byDay.get(date) ?? { date, income: 0, expense: 0, net: 0, count: 0, cumulative: 0 };
    if (r.dir === 'in') d.income += r.amount; else d.expense += r.amount;
    d.net = d.income - d.expense;
    d.count += 1;
    byDay.set(date, d);
  }
  const desc = [...byDay.values()].sort((a, b) => (a.date < b.date ? 1 : -1));
  let acc = 0;
  for (const d of [...desc].reverse()) {
    acc += d.net;
    d.cumulative = acc;
  }
  return desc;
}

export interface ItemDailyRow {
  date: string;
  /** 流入：件数与市值（股数这类上千的件数照记） */
  qtyIn: number;
  valueIn: number;
  qtySale: number;
  valueSale: number;
  qtyConsume: number;
  valueConsume: number;
  /** 库存变动 = 流入市值 − 卖出市值 − 消耗市值 */
  net: number;
  count: number;
  /** 从区间首日累加到当天（与排序方向无关） */
  cumulative: number;
}

/** 按 UTC 自然日折叠物品流水：日期降序，累计库存变动从区间首日累加（与现金侧同一套口径） */
export function dailyItemFlow(rows: ItemFlowRow[]): ItemDailyRow[] {
  const byDay = new Map<string, ItemDailyRow>();
  for (const r of rows) {
    const date = dayKeyOf(r.ts);
    const d = byDay.get(date) ?? {
      date, qtyIn: 0, valueIn: 0, qtySale: 0, valueSale: 0,
      qtyConsume: 0, valueConsume: 0, net: 0, count: 0, cumulative: 0,
    };
    if (r.kind === 'in') { d.qtyIn += r.qty; d.valueIn += r.amount; }
    else if (r.kind === 'sale') { d.qtySale += r.qty; d.valueSale += r.amount; }
    else { d.qtyConsume += r.qty; d.valueConsume += r.amount; }
    d.net = d.valueIn - d.valueSale - d.valueConsume;
    d.count += 1;
    byDay.set(date, d);
  }
  const desc = [...byDay.values()].sort((a, b) => (a.date < b.date ? 1 : -1));
  let acc = 0;
  for (const d of [...desc].reverse()) {
    acc += d.net;
    d.cumulative = acc;
  }
  return desc;
}

/** 某一天（UTC 自然日）的流水：按日视图点开某天时下钻用 */
export function rowsOnDay<T extends { ts: number }>(rows: T[], date: string): T[] {
  const from = Date.parse(date + 'T00:00:00Z') / 1000;
  const to = Date.parse(date + 'T23:59:59Z') / 1000;
  return rows.filter((r) => r.ts >= from && r.ts <= to);
}

// ───────────────── 收支构成（饼图）分组 ─────────────────

/** 扇区配色：8 色固定序列 + 「其他」中性灰（token 见 tokens.css） */
export const SLICE_COLORS = ['var(--cat-1)', 'var(--cat-2)', 'var(--cat-3)', 'var(--cat-4)',
  'var(--cat-5)', 'var(--cat-6)', 'var(--cat-7)', 'var(--cat-8)'];
export const OTHER_COLOR = 'var(--cat-o)';

export interface SliceGroup {
  key: string;
  name: string;
  value: number;
  count: number;
  /** 物品支出拆分用：卖出 / 消耗各自的金额 */
  sale?: number;
  consume?: number;
}

export interface Slice extends SliceGroup {
  color: string;
  /** 占合计的比例（0~1） */
  share: number;
  /** 并入「其他」的项（保留明细，供展开） */
  rest?: SliceGroup[];
}

/** 收支构成 · 现金侧：按科目分组（直接吃 Report.cashRows，所以合计天然等于 cashIn / cashOut） */
export function groupCashRows(rows: CashRow[], dir: FlowDir): SliceGroup[] {
  return rows
    .filter((row) => row.dir === dir && row.amount > 0)
    .map((row) => ({ key: row.category, name: row.label, value: row.amount, count: row.count }));
}

/**
 * 收支构成 · 物品侧：按物品分组。
 * 支出侧默认「卖出 + 消耗」合并（合计 = itemTransfer + itemConsume，与结论带对得上）；
 * 只看消耗时合计会小于结论带的支出——那是刻意让用户看清「真花钱的是哪部分」。
 */
export function groupItemRows(rows: ItemRow[], kind: 'in' | 'out', consumeOnly = false): SliceGroup[] {
  return rows
    .map((row) => ({
      key: 'i' + row.itemId,
      name: row.name,
      value: kind === 'in' ? row.valueIn : (consumeOnly ? row.valueConsume : row.valueSale + row.valueConsume),
      count: kind === 'in' ? row.qtyIn : (consumeOnly ? row.qtyConsume : row.qtyOut + row.qtyConsume),
      sale: row.valueSale,
      consume: row.valueConsume,
    }))
    .filter((g) => g.value > 0);
}

/**
 * Top N + 其他：按金额降序，占比 < minShare 的一律并入「其他」。
 * 返回的 slices 最多 top+1 项（最后一项是「其他」，仅在确有并入项时出现）。
 */
export function composeSlices(
  groups: SliceGroup[],
  { top = 6, minShare = 0.005 }: { top?: number; minShare?: number } = {},
): { slices: Slice[]; total: number } {
  const rows = groups.filter((g) => g.value > 0).sort((a, b) => b.value - a.value);
  const total = rows.reduce((s, g) => s + g.value, 0);
  const head: Slice[] = [];
  const rest: SliceGroup[] = [];
  let restValue = 0;
  let restCount = 0;
  for (const g of rows) {
    if (head.length < top && g.value / (total || 1) >= minShare) {
      head.push({ ...g, color: SLICE_COLORS[head.length % SLICE_COLORS.length], share: total ? g.value / total : 0 });
      continue;
    }
    restValue += g.value;
    restCount += g.count;
    rest.push(g);
  }
  const slices: Slice[] = rest.length
    ? [...head, { key: '__other', name: '其他', value: restValue, count: restCount,
        color: OTHER_COLOR, share: total ? restValue / total : 0, rest }]
    : head;
  return { slices, total };
}
