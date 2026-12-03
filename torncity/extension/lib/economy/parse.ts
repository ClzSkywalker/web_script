// 经济收益模块 · 日志条目 → 账本事件（纯函数，Node 可测）
// 未命中任何规则且不在忽略清单里的条目，视为「未识别」，由调用方收进未识别池。
import { fmtDuration, fmtShort } from '../utils/format';
import { sumNumeric } from './amount';
import { classifyByCatalog } from './classify';
import { catZh, titleZh } from './logText';
import { itemName, placeName, stockName } from './names';
import { IGNORE_PATTERNS, RULES, type RuleContext, type RuleOutput } from './rules';
import { CASH_LABEL, type CashCategory, type FlowDir, type LedgerEvent, type ParseResult, type RawLogEntry } from './types';

function toEvent(entry: RawLogEntry, title: string, ruleId: string, out: RuleOutput): LedgerEvent {
  return {
    id: entry.id,
    ts: entry.timestamp,
    title,
    category: entry.details?.category ?? '',
    ruleId,
    // 物品分录必须有 id（点数 = -1 也算）与数量；现金分录原样保留
    posts: out.posts.filter((p) => (p.kind === 'item' ? p.itemId != null && p.itemId !== 0 && (p.qty ?? 0) > 0 : true)),
    cashCategory: out.cashCategory,
    missingAmount: out.missingAmount,
    internal: out.internal,
    note: out.note,
  };
}

export function parseLogEntry(entry: RawLogEntry, ctx: RuleContext): ParseResult {
  const title = entry?.details?.title ?? '';
  for (const rule of RULES) {
    if (!rule.test(title)) continue;
    const out = rule.build(entry, ctx);
    if (!out || !out.posts.length) return { event: null, ignored: true };   // 规则认得这条，但本期没有可记分录
    return { event: toEvent(entry, title, rule.id, out), ignored: false };
  }
  if (IGNORE_PATTERNS.some((re) => re.test(title))) return { event: null, ignored: true };
  // 官方日志索引兜底：索引说有价值流动就按它给的方向记账，说纯状态变更就算忽略
  const guess = classifyByCatalog(entry);
  if (guess === 'ignore') return { event: null, ignored: true };
  if (guess) {
    const event = toEvent(entry, title, 'catalog', guess);
    return event.posts.length ? { event, ignored: false } : { event: null, ignored: false };
  }
  return { event: null, ignored: false };
}

export interface ParseBatchResult {
  events: LedgerEvent[];
  /** 未识别条目（给未识别池用） */
  unknown: RawLogEntry[];
  ignored: number;
}

/** 批量解析并去重（按日志 id）；同一 id 重复出现时保留一条 */
export function parseLogEntries(list: RawLogEntry[], ctx: RuleContext): ParseBatchResult {
  const events: LedgerEvent[] = [];
  const unknown: RawLogEntry[] = [];
  const seen = new Set<string>();
  let ignored = 0;
  for (const e of list) {
    if (!e || !e.id) continue;
    if (seen.has(e.id)) continue;
    seen.add(e.id);
    const r = parseLogEntry(e, ctx);
    if (r.event) events.push(r.event);
    else if (r.ignored) ignored++;
    else unknown.push(e);
  }
  return { events, unknown, ignored };
}

/** 事件金额合计（不含物品估值；用于「日志 vs 累计量」的笔数与金额对照） */
export function sumCash(events: LedgerEvent[], category?: string, dir?: 'in' | 'out'): number {
  let total = 0;
  for (const e of events) {
    if (category && e.cashCategory !== category) continue;
    for (const p of e.posts) {
      if (p.kind !== 'cash') continue;
      if (dir && p.dir !== dir) continue;
      total += p.amount;
    }
  }
  return total;
}

export interface ItemEventDetail extends CollapsibleDetail {
  /** 日志 id：逐笔改判（帮派物资 / 自己的）以它为键 */
  id: string;
  ts: number;
  title: string;
  /** 官方类型标题的中文说明（明细里当主标题，英文原名降为副标题） */
  titleZh?: string;
  /** 官方类别中文 / 原文 */
  officialCat?: string;
  catEn?: string;
  dir: 'in' | 'out';
  qty: number;
  /** 金额：现金分录用实额；物品分录用估值（有实付/实收则用它） */
  amount: number;
  reason?: string;
  /** 表外备忘（帮派物资）：这条不计收支 */
  memo?: boolean;
  /** 命中的规则 id（只有 item-use 支持逐笔改判来源） */
  rule?: string;
  /** 规则的中文说明（明细里当标题用，英文标题降为 tooltip） */
  label?: string;
  /** 日志 data 的关键字段（原文摘要） */
  raw: string;
}

/** 某物品在区间内的事件流水（行展开用）：逐条列出方向、数量与金额 */
export function itemEventDetails(
  entries: RawLogEntry[],
  itemId: number,
  opts: {
    quotes?: Map<number, { unitPrice: number | null }>;
    pointsPrice?: number | null;
    memoOverrides?: Record<string, 'faction' | 'own'>;
  } = {},
): ItemEventDetail[] {
  const out: ItemEventDetail[] = [];
  const parsed = parseLogEntries(entries, {
    pointsPrice: opts.pointsPrice ?? null,
    memoOverrides: opts.memoOverrides,
  });
  const rawById = new Map(entries.map((e) => [e.id, e.data ?? {}]));
  const unitPrice = opts.quotes?.get(itemId)?.unitPrice
    ?? (itemId === -1 ? (opts.pointsPrice ?? null) : null);
  for (const e of parsed.events) {
    for (const post of e.posts) {
      if (post.kind !== 'item' || post.itemId !== itemId) continue;
      const qty = post.qty ?? 1;
      const amount = typeof post.value === 'number' && post.value > 0
        ? post.value
        : qty * (unitPrice ?? 0);
      out.push({
        id: e.id,
        ts: e.ts,
        title: e.title,
        dir: post.dir,
        qty,
        amount,
        reason: post.reason,
        memo: post.memo,
        rule: e.ruleId,
        label: RULES.find((r) => r.id === e.ruleId)?.label,
        titleZh: titleZh(e.title, rawById.get(e.id) ?? {}, e.category),
        officialCat: catZh(e.category),
        catEn: e.category,
        raw: summarizeData(rawById.get(e.id) ?? {}),
      });
    }
  }
  return out.sort((a, b) => b.ts - a.ts);
}

/** 现金账行展开：某科目在区间内的逐笔流水 */
export interface CashEventDetail extends CollapsibleDetail {
  id: string;
  ts: number;
  title: string;
  /** 官方类型标题的中文说明（明细里当主标题，英文原名降为副标题） */
  titleZh?: string;
  /** 官方类别中文 / 原文 */
  officialCat?: string;
  catEn?: string;
  dir: FlowDir;
  amount: number;
  rule?: string;
  /** 规则的中文说明（明细里当标题用，英文标题降为副标题） */
  label?: string;
  raw: string;
  missing?: boolean;
}

export function cashEventDetails(
  entries: RawLogEntry[],
  category: CashCategory,
  opts: { pointsPrice?: number | null } = {},
): CashEventDetail[] {
  const out: CashEventDetail[] = [];
  const parsed = parseLogEntries(entries, { pointsPrice: opts.pointsPrice ?? null });
  const rawById = new Map(entries.map((e) => [e.id, e.data ?? {}]));
  for (const e of parsed.events) {
    if (e.internal || e.cashCategory !== category) continue;
    const cashPosts = e.posts.filter((p) => p.kind === 'cash');
    if (!cashPosts.length) continue;
    out.push({
      id: e.id,
      ts: e.ts,
      title: e.title,
      // 方向取科目本身的方向（与行一致）；金额与聚合口径一致，取该条日志全部现金分录之和
      dir: CASH_LABEL[category]?.dir ?? cashPosts[0].dir,
      amount: cashPosts.reduce((s, p) => s + p.amount, 0),
      rule: e.ruleId,
      label: RULES.find((r) => r.id === e.ruleId)?.label,
      titleZh: titleZh(e.title, rawById.get(e.id) ?? {}, e.category),
      officialCat: catZh(e.category),
      catEn: e.category,
      raw: summarizeData(rawById.get(e.id) ?? {}),
      missing: e.missingAmount,
    });
  }
  return out.sort((a, b) => b.ts - a.ts);
}

/**
 * 日志 data 的中文摘要（供行展开核对原文）：字段名取中文标签，金额走紧凑单位，
 * 对象 / 数组以 JSON 紧凑形式带出，单个值超 120 字才截短——不再靠省略号藏数据。
 */
const FIELD_LABEL: Record<string, string> = {
  item: '物品', item2: '产出物品', items: '物品', items_gained: '获得物品', items_added: '投入物品',
  quantity: '数量', qty: '数量', uid: '物品实例', parsed_trade_id: '交易单号', trade_id: '交易单号',
  cost_each: '单价', cost_total: '总额', cost: '花费', price: '价格', value_each: '单价',
  total_value: '总额', total_cost: '总额', total: '合计', shares: '股数', stock: '股票',
  money: '金额', money_mugged: '抢到金额', money_gained: '获得金额', money_deposited: '存入金额',
  money_withdrawn: '取出金额', balance_before: '变动前', balance_after: '变动后',
  area: '地点', seller: '卖家', buyer: '买家', sender: '发件人', receiver: '收件人', user: '对方',
  faction: '帮派', company: '公司', employee: '员工', job_points: '工作点数',
  working_stats_received: '公司训练', points_used: '消耗点数', energy_increased: '能量增加',
  nerve_increased: '神经增加', life_increased: '生命恢复', happy_increased: '快乐增加',
  hospital_time_decreased: '住院时间减少', jail_time_decreased: '监禁时间减少',
  attackers: '攻击人数', anonymous: '匿名', crime_action: '犯罪类型', outcome: '结果',
  nerve: '神经消耗', mission: '任务', agent: '代理人', difficulty: '难度', credits: '信用点',
  lottery: '彩票', scenario: '剧本', role: '角色', replay: '重放', message: '留言',
  type: '类型', cat: '类别', stock_id: '股票代码', new_price: '新价格', price_changes: '改价',
  defender: '对手', attacker: '对手', energy_used: '消耗能量', hospital_time_increased: '住院时间',
  jail_time_increased: '监禁时间', attack_type: '攻击方式', result: '结果',
  statistic: '属性', gym: '健身房', item_lost: '失去物品', modifier: '改造',
  travel_method: '出行方式', origin: '出发地', destination: '目的地', duration: '时长',
  wrapping_paper: '包装纸', parcel_type: '包裹类型', egg: '彩蛋',
  loaned: '借入', fee_paid: '手续费', returned: '归还', pot: '奖池',
  casino: '赌场', game: '项目', bet_amount: '注额', won_amount: '彩金', worth: '总额',
  winnings: '彩金', losses: '输注', bets: '注额', roll: '点数', chain: '连锁',
};

/** 金额类字段：值走 $ + 紧凑单位 */
/** 金额类字段：值走 $ + 紧凑单位 */
const MONEY_KEYS = new Set([
  'cost_each', 'cost_total', 'cost', 'price', 'value_each', 'total_value', 'total_cost', 'total',
  'money', 'money_mugged', 'money_gained', 'money_deposited', 'money_withdrawn',
  'balance_before', 'balance_after', 'value', 'amount', 'new_price', 'worth',
]);

/** 完全没有信息量、或给人看没意义的字段（log 是 HTML 攻击链接） */
const NOISE_KEYS = new Set(['log', 'uid']);
/** 值为 0 就等于没这回事的字段 */
const FALSY_KEYS = new Set(['faction', 'uid', 'anonymous']);
/** 值是一组物品的字段：渲染成「名称 ×n」而不是 JSON */
const ITEM_LIST_KEYS = new Set(['items', 'items_gained', 'items_added', 'items_lost']);

/**
 * 官方日志的字符串字段是 HTML：标签要剥、实体要还原。
 * 中文在 `data` 里被转成数字实体（`&#26222;&#29031;` 就是「普照」），不还原就是乱码。
 */
const NAMED_ENTITIES: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ' };
function decodeEntities(s: string): string {
  if (!s.includes('&')) return s;
  return s
    .replace(/&#x([0-9a-f]+);/gi, (_, h) => String.fromCodePoint(parseInt(h, 16)))
    .replace(/&#(\d+);/g, (_, d) => String.fromCodePoint(Number(d)))
    .replace(/&([a-z]+);/gi, (m, n) => NAMED_ENTITIES[n.toLowerCase()] ?? m);
}

/** 去掉 HTML 标签（官方日志里的 `log` 字段是 `<a href…>view</a>`）+ 还原实体 */
const stripTags = (s: string): string => decodeEntities(s.replace(/<[^>]*>/g, ' ')).replace(/\s+/g, ' ').trim();

/** 物品 id → 名字，查不到退回 #id */
const itemLabel = (id: unknown): string => itemName(id) ?? `#${String(id)}`;

function formatItemList(v: unknown): string {
  // 实测有两种形态：数组 [{id, qty}] 与对象映射 {"365": 1}
  if (v && typeof v === 'object' && !Array.isArray(v)) {
    return Object.entries(v as Record<string, unknown>)
      .map(([id, qty]) => `${itemLabel(id)} ×${Number(qty) || 1}`)
      .join('、');
  }
  if (!Array.isArray(v)) return '';
  return v
    .map((x) => {
      if (x && typeof x === 'object') {
        const o = x as Record<string, unknown>;
        return `${itemLabel(o.id ?? o.item)} ×${Number(o.qty ?? o.quantity ?? 1)}`;
      }
      return itemLabel(x);
    })
    .join('、');
}

/** 单位是秒的时长字段 */
const DURATION_KEYS = new Set(['duration', 'hospital_time_increased', 'jail_time_increased', 'hospital_time_decreased', 'jail_time_decreased']);

/** 逐注金额是数组的赌场字段 */
const SUM_KEYS = new Set(['winnings', 'losses', 'bets']);

function formatValue(key: string, v: unknown, stockCtx = false): string {
  if (v == null) return '';
  if (ITEM_LIST_KEYS.has(key)) return formatItemList(v);
  if (key === 'item' || key === 'item2') {
    const list = formatItemList(v);
    if (list) return list;
  }
  // 股票日志的 amount 是股数、stock 是股票 id，都不能按金额 / 物品处理
  if (stockCtx && key === 'amount') return Number.isFinite(Number(v)) ? Number(v).toLocaleString('en-US') : String(v);
  if (key === 'stock') {
    const name = stockName(v);
    if (name) return name;
  }
  if (SUM_KEYS.has(key) && typeof v === 'object') {
    // 明细展示口径：输注是负数也要算进去（allowNegative），和 classify 的「这笔值多少」不同
    const sum = sumNumeric(v, { allowNegative: true });
    return sum > 0 ? '$' + fmtShort(sum) : '';
  }
  if (typeof v === 'object') {
    const j = JSON.stringify(v);
    return j.length > 400 ? j.slice(0, 400) + '…' : j;
  }
  const text = stripTags(String(v));
  if (text === '' || text === 'null' || text === 'undefined') return '';
  if (FALSY_KEYS.has(key) && (text === '0' || text === 'false')) return '';
  if (key === 'area') return placeName(v) ?? text;
  if (MONEY_KEYS.has(key) && Number.isFinite(Number(v))) return '$' + fmtShort(Number(v));
  if (DURATION_KEYS.has(key) && Number.isFinite(Number(v))) return fmtDuration(v);
  if ((key === 'item' || key === 'item2') && /^\d+$/.test(text)) return itemLabel(v);
  if ((key === 'defender' || key === 'attacker')) {
    if (text === '0') return '';                       // 匿名攻击时对手 id 是 0
    if (/^\d+$/.test(text)) return '#' + text;
  }
  return text.length > 400 ? text.slice(0, 400) + '…' : text;
}

export function summarizeData(data: Record<string, unknown>): string {
  const stockCtx = data.stock != null;
  const parts: string[] = [];
  for (const [k, v] of Object.entries(data)) {
    if (NOISE_KEYS.has(k)) continue;
    const value = formatValue(k, v, stockCtx);
    if (!value) continue;
    const label = stockCtx && k === 'amount' ? '股数' : (FIELD_LABEL[k] ?? k);
    parts.push(`${label} ${value}`);
  }
  return parts.join(' · ');
}

/** 明细行通用字段：重复的相同操作（1000 次彩票下注）折叠成一条 + 次数 */
export interface CollapsibleDetail {
  title: string;
  raw: string;
  amount: number;
  dir?: FlowDir;
  ts: number;
  count?: number;
  /** 折叠后最早那笔的时间 */
  lastTs?: number;
}

/** 把「标题 + 方向 + 金额 + data 摘要」都相同的行折成一条（入参需已按时间倒序） */
export function collapseDetails<T extends CollapsibleDetail>(rows: T[]): T[] {
  const byKey = new Map<string, T>();
  for (const r of rows) {
    const key = `${r.title}|${r.dir ?? ''}|${r.amount}|${r.raw}`;
    const hit = byKey.get(key);
    if (hit) {
      hit.count = (hit.count ?? 1) + 1;
      hit.lastTs = r.ts;
      continue;
    }
    byKey.set(key, { ...r, count: 1, lastTs: r.ts });
  }
  return [...byKey.values()];
}
