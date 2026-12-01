// 经济收益模块 · 区间报表（纯函数，Node 可测）
// 口径见 docs/经济收益/需求文档.md §3：
//  · 物品离开账本（卖出/赠予/损失/消耗）一律记「物品流出」——分红发物再卖出不会算两次
//  · 买入按实付、卖出按实收（日志给了金额就用金额），否则用估值单价
//  · 帮派 / 公司资金往来属内部转移：只做对账，不进收入、不计支出
import { itemName } from './names';
import { parseLogEntries } from './parse';
import {
  CASH_LABEL, POINTS_ITEM_ID, POINTS_ITEM_NAME, isStockItem,
  type CashCategory, type ItemQuote, type LedgerEvent, type LedgerPost, type ManualEntry, type RawLogEntry,
} from './types';

export interface ReportInput {
  entries: RawLogEntry[];
  /** itemId → 估值（unitPrice = max(官方回收价, 官方估值 Value)）；-1 = 点数 */
  quotes: Map<number, ItemQuote>;
  pointsPrice: number | null;
  from: number;
  to: number;
  manual?: ManualEntry[];
  /** 赌场是否计入收支（默认计入）；关掉则下注与赢回一起排除 */
  includeCasino?: boolean;
  /** 老板 / 委托人 XID：转给他们的钱算分成结算（内部往来） */
  principalXids?: number[];
  /** 公司身份：director 时 director pay 算公司提取（内部转移） */
  companyMode?: 'director' | 'proxy' | 'none';
  /** 逐笔改判：日志 id → 帮派 / 自己的（同一物品一半一半时用） */
  memoOverrides?: Record<string, 'faction' | 'own'>;
  /** 公司利润中属于我的部分（老板 = 全额；代持 = 利润 × 分成比例），来自经营数据模块 */
  companyIncome?: number;
}

/** 表外备忘行：帮派物资（不是我的资产，只记数量；valueUsed 仅供说明「自己买要花多少」） */
export interface MemoRow {
  itemId: number;
  name: string;
  unitPrice: number | null;
  /** 借入 / 收到 */
  qtyIn: number;
  /** 使用 / 归还 */
  qtyOut: number;
  /** 使用件的折算市值（免支金额，不是支出） */
  valueUsed: number;
}

export interface ItemRow {
  itemId: number;
  name: string;
  unitPrice: number | null;
  qtyIn: number;
  qtyOut: number;        // 卖出 / 赠予
  qtyConsume: number;    // 自用 / 损失
  /** 流入市值（发生当日的估值，与卖出 / 消耗同一把尺子） */
  valueIn: number;
  /** 其中实际付出去的现金（白得的部分不计，仅用来显示「买得多便宜」） */
  costPaid: number;
  /** 卖出 / 赠予流出的市值 */
  valueSale: number;
  /** 消耗市值（含损失） */
  valueConsume: number;
  /** 这一项带来的存货变动 = 流入市值 − 流出市值 − 消耗市值（还在包里算正） */
  net: number;
  share: number;
  priced: boolean;
}

export interface CashRow {
  category: CashCategory;
  label: string;
  dir: 'in' | 'out';
  count: number;
  amount: number;
  share: number;
  missing: boolean;
}

/** 未归类日志的聚合行：509 条流水压成几十类，便于一眼看出该补哪条规则 */
export interface UnknownGroup {
  category: string;
  title: string;
  count: number;
  /** 该组最近一条的时间戳 */
  latest: number;
}

export interface Report {
  from: number;
  to: number;
  entryCount: number;
  ignoredCount: number;
  unknownCount: number;
  /** 未归类日志按「类别 · 标题」聚合（全量，不受样本条数限制），次数多的在前 */
  unknownGroups: UnknownGroup[];
  cashIn: number;
  cashOut: number;
  /** 物品流入市值（发生当日的估值） */
  itemIn: number;
  /** 物品消耗市值（自用 / 损失） */
  itemConsume: number;
  /** 物品流出市值（卖出 / 赠予） */
  itemTransfer: number;
  /** 物品净变动 = 流入 − 流出 − 消耗：正数表示这期攒下了货（还没落袋的那部分收益） */
  itemNet: number;
  /** 净收益 =（现金流入 + 物品流入）−（现金流出 + 物品流出 + 物品消耗）＝ 钱包变化 + 存货变化 */
  net: number;
  /** 支出总额 */
  spend: number;
  /** 其中：真实消费（消耗 + 非置换现金支出） */
  consumed: number;
  /** 其中：物品流出（卖出 / 赠予）市值 */
  transferred: number;
  cashRows: CashRow[];
  itemRows: ItemRow[];
  /** 内部往来（帮派 / 公司资金），只展示不参与收支 */
  internalIn: number;
  internalOut: number;
  internalRows: CashRow[];
  recurringIn: number;
  recurringOut: number;
  coverage: number | null;
  unpricedItems: number;
  /** 区间内确认为收入的公司利润（老板全额 / 代持按比例） */
  companyIncome: number;
  /** 帮派物资备忘（表外，不进收支） */
  memoRows: MemoRow[];
  /** 备忘折算市值合计：这些物资如果自己买要花多少（免支，不是支出） */
  memoValue: number;
}

const PURCHASE_CATEGORIES: CashCategory[] = ['purchase', 'points_buy'];

export function buildReport(input: ReportInput): Report {
  const inRange = input.entries.filter((e) => e && e.timestamp >= input.from && e.timestamp <= input.to);
  const parsed = parseLogEntries(inRange, {
    pointsPrice: input.pointsPrice,
    principalXids: input.principalXids,
    companyMode: input.companyMode,
    memoOverrides: input.memoOverrides,
  });
  // 关掉赌场 = 赌场整块出账：下注（casino）与赢回（casino_win）必须一起排除，
  // 只排支出会把赢的钱当成凭空的收入，净收益虚高。
  const events: LedgerEvent[] = parsed.events.filter(
    (e) => input.includeCasino !== false || (e.cashCategory !== 'casino' && e.cashCategory !== 'casino_win'),
  );

  const cashByCat = new Map<CashCategory, { count: number; amount: number; missing: boolean }>();
  const internalByCat = new Map<CashCategory, { count: number; amount: number; missing: boolean }>();
  const itemMap = new Map<number, ItemRow>();
  const memoMap = new Map<number, MemoRow>();

  let cashIn = 0, cashOut = 0, itemIn = 0, itemConsume = 0, itemTransfer = 0;
  let internalIn = 0, internalOut = 0;

  const bump = (map: typeof cashByCat, cat: CashCategory, amount: number, missing: boolean) => {
    const cur = map.get(cat) ?? { count: 0, amount: 0, missing: false };
    cur.count += 1;
    cur.amount += amount;
    cur.missing = cur.missing || missing;
    map.set(cat, cur);
  };

  const quoteOf = (itemId: number): ItemQuote | undefined => {
    if (input.quotes.has(itemId)) return input.quotes.get(itemId);
    return itemId === POINTS_ITEM_ID
      ? { itemId, name: POINTS_ITEM_NAME, official: null, market: input.pointsPrice, unitPrice: input.pointsPrice }
      : undefined;
  };

  /**
   * 记一笔物品进出。金额一律用「发生当日的市值」这一把尺子（口径 B）：
   * 流入按市值计入收入，卖出 / 赠予 / 消耗按同一估值计入支出，账面永远自洽。
   * paid 只用来记「这一批实际付了多少现金」，供界面显示「买得多便宜」，不参与任何口径。
   */
  const bumpItem = (p: LedgerPost, kind: 'in' | 'sale' | 'consume', value: number, paid = 0) => {
    const id = p.itemId!;
    const q = quoteOf(id);
    const row = itemMap.get(id) ?? {
      itemId: id, name: q?.name ?? itemName(id) ?? `#${id}`, unitPrice: q?.unitPrice ?? null,
      qtyIn: 0, qtyOut: 0, qtyConsume: 0,
      valueIn: 0, costPaid: 0, valueSale: 0, valueConsume: 0,
      net: 0, share: 0, priced: q?.unitPrice != null,
    };
    if (q?.name) row.name = q.name;
    else if (row.name.startsWith('#')) row.name = itemName(id) ?? row.name;
    if (q?.unitPrice != null) { row.unitPrice = q.unitPrice; row.priced = true; }
    else if (isStockItem(id) && value > 0 && (p.qty ?? 0) > 0) { row.unitPrice = value / (p.qty ?? 1); row.priced = true; }
    const qty = p.qty ?? 1;
    if (kind === 'in') {
      row.qtyIn += qty;
      row.valueIn += value;
      row.costPaid += paid;
    } else if (kind === 'sale') {
      row.qtyOut += qty;
      row.valueSale += value;
    } else {
      row.qtyConsume += qty;
      row.valueConsume += value;
    }
    row.net = row.valueIn - row.valueSale - row.valueConsume;
    itemMap.set(id, row);
  };

  for (const e of events) {
    const cashPosts = e.posts.filter((p) => p.kind === 'cash');
    const cashAmount = cashPosts.reduce((s, p) => s + p.amount, 0);

    if (e.internal) {
      // 帮派 / 公司资金：只记内部往来，不进收支
      const dir = cashPosts[0]?.dir ?? 'out';
      if (dir === 'in') internalIn += cashAmount; else internalOut += cashAmount;
      if (e.cashCategory) bump(internalByCat, e.cashCategory, cashAmount, !!e.missingAmount);
      continue;
    }

    for (const p of e.posts) {
      if (p.kind === 'cash') {
        if (p.dir === 'in') cashIn += p.amount; else cashOut += p.amount;
        continue;
      }
      if (!p.itemId) continue;
      // 物品一侧只用市值：有估值就用估值，估不到才退回日志给的金额（实付 / 实收），再不行就是 0
      const unitPrice = quoteOf(p.itemId)?.unitPrice ?? null;
      const value = unitPrice != null
        ? (p.qty ?? 1) * unitPrice
        : (typeof p.value === 'number' && p.value > 0 ? p.value : 0);
      if (p.memo) {
        // 表外备忘：帮派物资只记数量，不进收入 / 支出 / 净收益
        const q = quoteOf(p.itemId);
        const m = memoMap.get(p.itemId) ?? {
          itemId: p.itemId, name: q?.name ?? `#${p.itemId}`, unitPrice: q?.unitPrice ?? null,
          qtyIn: 0, qtyOut: 0, valueUsed: 0,
        };
        if (q?.name) m.name = q.name;
        if (q?.unitPrice != null) m.unitPrice = q.unitPrice;
        if (p.dir === 'in') m.qtyIn += p.qty ?? 1;
        else { m.qtyOut += p.qty ?? 1; m.valueUsed += (p.qty ?? 1) * (q?.unitPrice ?? 0); }
        memoMap.set(p.itemId, m);
        continue;
      }
      if (p.dir === 'in') {
        // 流进包里就是这期多出来的资产（口径 B：按市值计入收入，钱换货只是形态变了，但两边同尺不失衡）
        itemIn += value;
        const paidIn = p.reason === 'purchase' || e.ruleId === 'trade-items';
        const paid = paidIn ? (typeof p.value === 'number' && p.value > 0 ? p.value : value) : 0;
        bumpItem(p, 'in', value, paid);
      } else if (p.reason === 'sale' || p.reason === 'gift') {
        itemTransfer += value;
        bumpItem(p, 'sale', value);
      } else {
        itemConsume += value;
        bumpItem(p, 'consume', value);
      }
    }
    if (cashPosts.length && e.cashCategory) bump(cashByCat, e.cashCategory, cashAmount, !!e.missingAmount);
  }

  // 手动科目：贷款利息（支出）与固定月薪 / 分成（收入）都按月额 × 天数 / 30 摊到区间
  for (const m of input.manual ?? []) {
    if (m.type === 'loan') {
      const interest = loanInterestForRange(m, input.from, input.to);
      if (interest > 0) {
        cashOut += interest;
        bump(cashByCat, 'loan_interest', interest, false);
      }
      continue;
    }
    const amount = monthlyProrated(m, input.from, input.to);
    if (amount > 0) {
      cashIn += amount;
      bump(cashByCat, 'labor', amount, false);
    }
  }

  // 公司利润：提取/存入算内部转移，所以利润本身要单独确认为收入（老板全额 / 代持按比例）
  if (input.companyIncome && input.companyIncome > 0) {
    cashIn += input.companyIncome;
    bump(cashByCat, 'company_profit', input.companyIncome, false);
  }

  const itemRows = [...itemMap.values()].sort((a, b) => (b.valueConsume + b.valueSale) - (a.valueConsume + a.valueSale));
  const totalOut = itemRows.reduce((s, r) => s + r.valueConsume + r.valueSale, 0);
  for (const r of itemRows) r.share = totalOut > 0 ? (r.valueConsume + r.valueSale) / totalOut : 0;

  const toRows = (map: typeof cashByCat): CashRow[] => [...map.entries()].map(([category, v]) => ({
    category,
    label: CASH_LABEL[category]?.label ?? category,
    dir: CASH_LABEL[category]?.dir ?? 'out',
    count: v.count,
    amount: v.amount,
    share: 0,
    missing: v.missing,
  }));

  const cashRows = toRows(cashByCat);
  const inTotal = cashRows.filter((r) => r.dir === 'in').reduce((s, r) => s + r.amount, 0);
  const outTotal = cashRows.filter((r) => r.dir === 'out').reduce((s, r) => s + r.amount, 0);
  for (const r of cashRows) {
    const base = r.dir === 'in' ? inTotal : outTotal;
    r.share = base > 0 ? r.amount / base : 0;
  }
  cashRows.sort((a, b) => (a.dir === b.dir ? b.amount - a.amount : a.dir === 'in' ? -1 : 1));

  const internalRows = toRows(internalByCat);
  const memoRows = [...memoMap.values()].sort((a, b) => b.valueUsed - a.valueUsed);
  const memoValue = memoRows.reduce((s, r) => s + r.valueUsed, 0);
  const unknownGroups = groupUnknown(parsed.unknown);

  const itemNet = itemIn - itemTransfer - itemConsume;
  const purchaseOut = cashRows.filter((r) => PURCHASE_CATEGORIES.includes(r.category)).reduce((s, r) => s + r.amount, 0);
  const spend = cashOut + itemConsume + itemTransfer;
  const consumed = Math.max(0, cashOut - purchaseOut) + itemConsume;
  const transferred = itemTransfer;
  const net = cashIn + itemIn - cashOut - itemConsume - itemTransfer;

  const recurringIn = sumCashCategory(cashRows, ['stock_cash', 'labor'])
    + itemRows.reduce((s, r) => s + (isStockDividendItem(events, r.itemId) ? r.valueIn : 0), 0);
  const recurringOut = itemConsume + sumCashCategory(cashRows, ['refill', 'loan_interest']);

  return {
    from: input.from,
    to: input.to,
    entryCount: inRange.length,
    ignoredCount: parsed.ignored,
    unknownCount: parsed.unknown.length,
    unknownGroups,
    cashIn, cashOut, itemIn, itemConsume, itemTransfer, itemNet,
    net, spend, consumed, transferred,
    cashRows, itemRows,
    internalIn, internalOut, internalRows,
    recurringIn, recurringOut,
    coverage: recurringOut > 0 ? recurringIn / recurringOut : null,
    unpricedItems: itemRows.filter((r) => !r.priced).length,
    companyIncome: input.companyIncome ?? 0,
    memoRows,
    memoValue,
  };
}

/** 未归类日志按「类别 · 标题」聚合：次数降序，用于「该给哪类日志补规则」 */
function groupUnknown(entries: RawLogEntry[]): UnknownGroup[] {
  const map = new Map<string, UnknownGroup>();
  for (const e of entries) {
    const key = `${e.details.category}\u0000${e.details.title}`;
    const hit = map.get(key);
    if (hit) {
      hit.count += 1;
      hit.latest = Math.max(hit.latest, e.timestamp);
    } else {
      map.set(key, { category: e.details.category, title: e.details.title, count: 1, latest: e.timestamp });
    }
  }
  return [...map.values()].sort((a, b) => b.count - a.count);
}

const sumCashCategory = (rows: CashRow[], cats: CashCategory[]): number =>
  rows.filter((r) => cats.includes(r.category)).reduce((s, r) => s + r.amount, 0);

/** 该物品在本区间是否有股票分红流入（用于「经常性收入」口径） */
function isStockDividendItem(events: LedgerEvent[], itemId: number): boolean {
  return events.some((e) => e.ruleId === 'stock-item' && e.posts.some((p) => p.kind === 'item' && p.itemId === itemId));
}

/** 贷款在 [from, to] 内的利息（本金 × 月利率 × 天数 / 30，按自然日切分） */
export function loanInterestForRange(m: ManualEntry, from: number, to: number): number {
  if (m.type !== 'loan' || !m.principal || !m.rate) return 0;
  const start = m.startDate ? Date.parse(m.startDate + 'T00:00:00Z') / 1000 : from;
  const end = m.endDate ? Date.parse(m.endDate + 'T00:00:00Z') / 1000 : to;
  const s = Math.max(from, start);
  const e = Math.min(to, end);
  if (e <= s) return 0;
  const days = (e - s) / 86400;
  return m.principal * m.rate * days / 30;
}

/** 手动收入（月薪 / 分成）在区间内的份额：月额 × 天数 / 30 */
export function monthlyProrated(m: ManualEntry, from: number, to: number): number {
  if (!m.monthlyAmount) return 0;
  const start = m.startDate ? Date.parse(m.startDate + 'T00:00:00Z') / 1000 : from;
  const end = m.endDate ? Date.parse(m.endDate + 'T00:00:00Z') / 1000 : to;
  const s = Math.max(from, start);
  const e = Math.min(to, end);
  if (e <= s) return 0;
  return m.monthlyAmount * ((e - s) / 86400) / 30;
}
