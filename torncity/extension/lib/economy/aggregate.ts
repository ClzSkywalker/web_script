// 经济收益模块 · 区间报表（纯函数，Node 可测）
// 口径见 docs/经济收益/需求文档.md §3：
//  · 物品离开账本（卖出/赠予/损失/消耗）一律记「物品流出」——分红发物再卖出不会算两次
//  · 买入按实付、卖出按实收（日志给了金额就用金额），否则用估值单价
//  · 帮派 / 公司资金往来属内部转移：只做对账，不进收入、不计支出
import { itemName } from './names';
import { parseLogEntries, type ParseBatchResult } from './parse';
import { XAN_ITEM_ID } from '../core/prices';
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
  /**
   * 已解析的事件（可省略）。给了就复用，避免同一次刷新被
   * buildReport / buildFlows 各解析一遍；调用方须保证它就是 in-range entries 的解析结果。
   */
  parsed?: ParseBatchResult;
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
  unpricedItems: number;
  /** 区间内确认为收入的公司利润（老板全额 / 代持按比例） */
  companyIncome: number;
  /** 帮派物资备忘（表外，不进收支） */
  memoRows: MemoRow[];
  /** 备忘折算市值合计：这些物资如果自己买要花多少（免支，不是支出） */
  memoValue: number;
}

/** 采购类支出：钱换成了物品 / 点数 / 资产，算「花掉了但账本里有东西」，与纯消耗区分 */
const PURCHASE_CATEGORIES: CashCategory[] = [
  'bazaar_buy', 'itemmarket_buy', 'shop_buy', 'abroad_buy', 'ammo_buy', 'asset_buy', 'auction_buy', 'points_buy',
];

export function buildReport(input: ReportInput): Report {
  const inRange = input.entries.filter((e) => e && e.timestamp >= input.from && e.timestamp <= input.to);
  const parsed = input.parsed ?? parseLogEntries(inRange, {
    pointsPrice: input.pointsPrice,
    principalXids: input.principalXids,
    companyMode: input.companyMode,
    memoOverrides: input.memoOverrides,
  });
  // 关掉赌场 = 赌场整块出账：下注（casino）与赢回（casino_win）必须一起排除，
  // 只排支出会把赢的钱当成凭空的收入，净收益虚高。
  const events: LedgerEvent[] = parsed.events.filter(
    (e) => e.ts >= input.from && e.ts <= input.to
      && (input.includeCasino !== false || (e.cashCategory !== 'casino' && e.cashCategory !== 'casino_win')),
  );

  const cashByCat = new Map<CashCategory, { count: number; amount: number; missing: boolean }>();
  const itemMap = new Map<number, ItemRow>();
  const memoMap = new Map<number, MemoRow>();

  let cashIn = 0, cashOut = 0, itemIn = 0, itemConsume = 0, itemTransfer = 0;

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
    // 物品分录必须带 id（点数 = -1）；没有 id 的分录在 parse 层已被滤掉，这里防御一次
    const id = Number(p.itemId);
    if (!id) return;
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

    // 帮派 / 公司 / 银行的资金搬运是内部往来：不进收支，也不单独统计
    if (e.internal) continue;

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

  // 公司利润：提取/存入算内部转移，所以利润本身要单独确认为收入（老板全额 / 代持按比例）
  if (input.companyIncome && input.companyIncome > 0) {
    cashIn += input.companyIncome;
    bump(cashByCat, 'company_profit', input.companyIncome, false);
  }

  const itemRows = [...itemMap.values()].sort((a, b) => (b.valueConsume + b.valueSale) - (a.valueConsume + a.valueSale));
  // 占比按同方向总额算（与现金账一致）：有流出的看「消耗 + 卖出」，只进不出的看「流入」。
  // 旧口径一律除以「消耗 + 卖出」，只买入 / 收礼的物品永远是 0%——物品账里绝大多数行都是这种。
  const totalIn = itemRows.reduce((s, r) => s + r.valueIn, 0);
  const totalOut = itemRows.reduce((s, r) => s + r.valueConsume + r.valueSale, 0);
  for (const r of itemRows) {
    const out = r.valueConsume + r.valueSale;
    const base = out > 0 ? totalOut : totalIn;
    r.share = base > 0 ? (out > 0 ? out : r.valueIn) / base : 0;
  }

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

  const memoRows = [...memoMap.values()].sort((a, b) => b.valueUsed - a.valueUsed);
  const memoValue = memoRows.reduce((s, r) => s + r.valueUsed, 0);
  const unknownGroups = groupUnknown(parsed.unknown);

  const itemNet = itemIn - itemTransfer - itemConsume;
  const purchaseOut = cashRows.filter((r) => PURCHASE_CATEGORIES.includes(r.category)).reduce((s, r) => s + r.amount, 0);
  const spend = cashOut + itemConsume + itemTransfer;
  const consumed = Math.max(0, cashOut - purchaseOut) + itemConsume;
  const transferred = itemTransfer;
  const net = cashIn + itemIn - cashOut - itemConsume - itemTransfer;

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

// ── 总仪表盘 · 当日聚合（docs/总仪表盘/需求文档.md §3.2/§3.3，D4/D14/D16/D17） ──
// 复用 buildReport 的钱+物合并口径（net = cashIn + itemIn − cashOut − itemConsume − itemTransfer），
// 再从同一份解析结果派生各 KPI 卡原料。全部纯函数、Node 可测。

/** Ecstasy 物品 id（public/data/catalog/items.json；与 XAN_ITEM_ID=206 同源） */
export const EXT_ITEM_ID = 197;

/**
 * 官方日志判定（F2 实测定稿，2026-12-06，1200 条 / 近 7 天；docs/总仪表盘/需求文档.md §11）：
 * nerve 消耗不依赖 title 清单——官方在每条耗 nerve 的日志上直接标 data.nerve（犯罪主结果，2~8/次）
 * 或 data.nerve_used（bust，3/次），逐条求和即精确口径；攻击不耗 nerve（data.energy_used）而是耗能量。
 */
/** refill 分列（D17）：官方 title 精确匹配，points 消耗在 data.points_used（points-spend 规则已入账本） */
export const REFILL_TITLES = { energy: 'Points energy refill use', nerve: 'Points nerve refill use' } as const;
/** bust 卡主口径：自己越狱成功（Bust failure 也耗 nerve 但不计成功次数；F2 实测 v1 personalstats 无 busts 键） */
export const BUST_TITLE = 'Bust success';
/** 飞行趟数日志 title：出发一条（F2 实测 Airstrip 免费航段同样有 depart 日志，Travel fee 为 0 条）；
 * 趟数只数 destination ≠ 1（Torn）的「离开主城」条目，回程 depart 不计（否则一次往返数成 2 趟） */
export const TRIP_TITLE = 'Travel depart';
/** 发起攻击的日志前缀（F2 实测：Attack* 日志带 data.energy_used，是能量消耗不是 nerve） */
export const ATTACK_PREFIX_RE = /^Attack /;

export interface DayRefill { count: number; points: number }

export interface DayAgg {
  /** 钱+物合并净额（= buildReport.net，口径 B：现金收入 + 物品进项估值 − 现金支出 − 物品流出估值） */
  net: number;
  cashIn: number;
  cashOut: number;
  /** 物品流入市值（收入侧，与 buildReport.itemIn 同源） */
  itemIn: number;
  /** 物品消耗市值（自用 / 损失，支出侧） */
  itemConsume: number;
  /** 物品流出市值（卖出 / 赠予，支出侧） */
  itemTransfer: number;
  /** 物品净变动 = itemIn − itemConsume − itemTransfer */
  itemNet: number;
  /** 现金分类行（构成条原料；与 buildReport.cashRows 同一引用口径） */
  cashRows: CashRow[];
  /** 飞花净利（D4，2026-12-07 用户修订）：只看买入腿——当日「Item abroad buy」物品按当前市值估值 − 实付成本，收益归属购买当日；后续实际卖出价不参与（海外卖回与主城卖出均不算） */
  flyProfit: number;
  /** 当日海外买入中查不到市值的物品件数（不造 0：不计入 flyProfit，卡上如实标注） */
  flyUnpricedQty: number;
  /** 当日海外买入实付合计（采购投入，abroad_buy 现金流出） */
  abroadBuy: number;
  /** crime 卡原料：现金净 + 犯罪物品折价（Crime success item gain 的估值，D14） */
  crimeCash: number;
  crimeCost: number;
  crimeItemValue: number;
  /** 工资（job_pay + company_pay）与公司利润分成（company_profit，store 传入 companyIncome 后出现） */
  wage: number;
  companyShare: number;
  /** refill 分列（D17 裁定：Energy / Nerve 两种分别计数） */
  refillEnergy: DayRefill;
  refillNerve: DayRefill;
  /** nerve 消耗（D16，F2 实测口径）：Σ data.nerve（犯罪主结果，2~8/次）+ Σ data.nerve_used（bust，3/次） */
  nerveCrime: number;
  nerveBust: number;
  /** 当日 bust（越狱成功）与飞行趟数（离开主城的出发条数，回程不计，D17 日志通道） */
  busts: number;
  travelTrips: number;
  /** 发起攻击的能量消耗（F2 实测：Attack* 日志带 data.energy_used；D6 的 energy 卡备用分量） */
  attackEnergy: number;
  /** 当日吃药个数（xan / ext，consume 口径） */
  xanTaken: number;
  extTaken: number;
  /** 日志覆盖到的最新时刻（新鲜度副标「账本截至 HH:MM」）；entries 空 → null */
  coveredTo: number | null;
}

/**
 * 当日窗口聚合：输入当日 UTC 窗口的日志 entries（调用方经 readLogs 映射）+ 估值 + 公司利润分成。
 * 与 buildReport 共享同一份解析结果（parsed 复用），口径恒等式与经济模块一致。
 */
export function aggregateDay(input: ReportInput): DayAgg {
  const parsed = input.parsed ?? parseLogEntries(input.entries, {
    pointsPrice: input.pointsPrice,
    principalXids: input.principalXids,
    companyMode: input.companyMode,
    memoOverrides: input.memoOverrides,
  });
  const report = buildReport({ ...input, parsed });
  // 与 buildReport 相同的事件过滤（窗口 + 赌场开关），保证卡级数字与报表同源
  const events: LedgerEvent[] = parsed.events.filter(
    (e) => e.ts >= input.from && e.ts <= input.to
      && (input.includeCasino !== false || (e.cashCategory !== 'casino' && e.cashCategory !== 'casino_win')),
  );

  const rowAmt = (cat: CashCategory): number =>
    report.cashRows.filter((r) => r.category === cat).reduce((s, r) => s + r.amount, 0);

  // crime 物品折价（D14）：犯罪掉落的物品进项按估值折算
  let crimeItemValue = 0;
  for (const e of events) {
    if (!/^Crime success item gain/.test(e.title)) continue;
    for (const p of e.posts) {
      if (p.kind !== 'item' || p.dir !== 'in' || p.memo) continue;
      const q = input.quotes.get(Number(p.itemId));
      const unit = q?.unitPrice;
      crimeItemValue += unit != null ? (p.qty ?? 1) * unit : (typeof p.value === 'number' && p.value > 0 ? p.value : 0);
    }
  }

  // 飞花净利（D4，2026-12-07 用户修订）：只看「Item abroad buy」买入腿——
  // 物品按当前市值估值 − 实付成本（posts 里 item in 的 value 已由 withTradeValue 按实付分摊），
  // 收益归属购买当日；后续实际卖出价不参与。无价物品跳过并计件数（缺数据不造 0）。
  let flyProfit = 0, flyUnpricedQty = 0;
  for (const e of events) {
    if (e.title !== 'Item abroad buy') continue;
    for (const p of e.posts) {
      if (p.kind !== 'item' || p.dir !== 'in' || p.memo) continue;
      const unit = input.quotes.get(Number(p.itemId))?.unitPrice;
      if (unit == null) { flyUnpricedQty += p.qty ?? 1; continue; }
      flyProfit += (p.qty ?? 1) * unit - (p.value ?? 0);
    }
  }

  // refill 分列：官方 title 精确匹配，points 消耗 = POINTS_ITEM_ID 流出数量（data.points_used）
  const refillOf = (title: string): DayRefill => {
    let count = 0, points = 0;
    for (const e of events) {
      if (e.title !== title) continue;
      count += 1;
      for (const p of e.posts) {
        if (p.kind === 'item' && p.itemId === POINTS_ITEM_ID && p.dir === 'out') points += p.qty ?? 0;
      }
    }
    return { count, points };
  };

  // 吃药（consume 口径，同经济模块 recurring 聚合）
  let xanTaken = 0, extTaken = 0;
  for (const e of events) {
    for (const p of e.posts) {
      if (p.kind !== 'item' || p.dir !== 'out' || p.reason !== 'consume' || p.memo) continue;
      if (p.itemId === XAN_ITEM_ID) xanTaken += p.qty ?? 0;
      if (p.itemId === EXT_ITEM_ID) extTaken += p.qty ?? 0;
    }
  }

  // nerve / bust / 趟数 / 攻击能量：数原始 entries（含被 parse 忽略的条目——计数不看账本是否收录）。
  // F2 实测（2026-12-06）：耗 nerve 的日志官方直接标 data.nerve（犯罪主结果，2~8/次）或
  // data.nerve_used（bust，3/次）——逐条求和即精确口径；攻击 data.energy_used 是能量不是 nerve。
  // 与 events 同口径先做窗口裁剪：aggregateDay 是导出的纯函数，不能假设调用方传入的 entries 已在窗口内
  //（常规调用方 readRange(dayFrom, dayTo) 天然满足，但越界调用会把窗口外的日志计进 KPI）。
  const windowedEntries = input.entries.filter(
    (e) => (e?.timestamp ?? 0) >= input.from && (e?.timestamp ?? 0) <= input.to,
  );
  let nerveCrime = 0, nerveBust = 0, busts = 0, travelTrips = 0, attackEnergy = 0, coveredTo: number | null = null;
  for (const e of windowedEntries) {
    const t = e?.details?.title ?? '';
    const d: Record<string, unknown> = e?.data ?? {};
    const n = d.nerve != null ? Number(d.nerve) : null;
    const nu = d.nerve_used != null ? Number(d.nerve_used) : null;
    if (n != null && Number.isFinite(n)) nerveCrime += n;
    if (nu != null && Number.isFinite(nu)) nerveBust += nu;
    if (t === BUST_TITLE) busts += 1;
    // 趟数 = 离开主城的出发（destination ≠ 1/Torn）：一次往返 = 去程 + 回程两条 depart，
    // 数全部条数会把回程也数成一趟（用户 2026-12-07：飞一次显示「2 趟」）。
    // destination 缺失 / 形态异常（NaN ≠ 1）时保持旧口径计入，宁多勿漏。
    if (t === TRIP_TITLE && Number(d.destination) !== 1) travelTrips += 1;
    const eu = d.energy_used != null ? Number(d.energy_used) : null;
    if (ATTACK_PREFIX_RE.test(t) && eu != null && Number.isFinite(eu)) attackEnergy += eu;
    if (e?.timestamp && (coveredTo === null || e.timestamp > coveredTo)) coveredTo = e.timestamp;
  }

  return {
    net: report.net,
    cashIn: report.cashIn,
    cashOut: report.cashOut,
    itemIn: report.itemIn,
    itemConsume: report.itemConsume,
    itemTransfer: report.itemTransfer,
    itemNet: report.itemNet,
    cashRows: report.cashRows,
    abroadBuy: rowAmt('abroad_buy'),
    flyProfit,
    flyUnpricedQty,
    crimeCash: rowAmt('crime'),
    crimeCost: rowAmt('crime_cost'),
    crimeItemValue,
    wage: rowAmt('job_pay') + rowAmt('company_pay'),
    companyShare: rowAmt('company_profit'),
    refillEnergy: refillOf(REFILL_TITLES.energy),
    refillNerve: refillOf(REFILL_TITLES.nerve),
    nerveCrime,
    nerveBust,
    busts,
    travelTrips,
    attackEnergy,
    xanTaken,
    extTaken,
    coveredTo,
  };
}
