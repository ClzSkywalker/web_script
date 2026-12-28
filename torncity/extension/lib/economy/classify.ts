// 经济收益模块 · 官方日志索引兜底分类（纯函数，Node 可测，禁 DOM/chrome）
// 分工：rules.ts 是精调层（口径、内部往来、老板/代持分成），命中即返回；本模块接住「规则表没写、
// 但官方索引判定有价值流动」的类型，让未识别池只留真正需要人看的条目。
// 依据 lib/economy/logCatalog.ts（生成自官方 /torn/logcategories 与 /torn/{id}/logtypes）。
import { LOG_FLAG, getLogCatalog } from './logCatalog';
import { sumNumeric } from './amount';
import type { RuleOutput } from './rules';
import type { CashCategory, FlowDir, ItemReason, LedgerPost, RawLogEntry } from './types';

/**
 * 「过程条」：官方索引把它们也归进钱桶，但同一笔交易会在成交条再记一次，只认成交条。
 * 4442/4443 是交易金额的报价变更、4447/4448 是交易物品的报价变更（后者里的物品是对方加的）。
 * 赌场的下注条（craps bet / blackjack start）不在此列——官方索引把它们记成流出、结算条记成
 * 流入，两条成对才是净输赢，去掉任何一条都会把盈亏算反。
 */
const PROCESS_IDS = new Set([4442, 4443, 4447, 4448]);
/** 标题同义匹配：早期缓存行没有类型 id，只存了标题，必须两条路都能判 */
const PROCESS_RE = /^Trade (money|items) (add|remove)/;

/** 自有资金换位置（银行存取），不是收支 */
const INTERNAL_IDS = new Map<number, string>([
  [5450, '银行投资'],
  [5451, '银行取回'],
]);
/** 自有资金换位置：银行存取、投资到期 */
const INTERNAL_RE = /^Bank (invest|withdraw|time)/;

/** 金额字段优先级：带 total / won / given 的整笔金额优先，逐件价(value_each)不用——只取一笔总额 */
const AMOUNT_KEYS = [
  'total_value', 'cost_total', 'won_amount', 'money_mugged', 'money_given', 'winnings', 'prize',
  'payout', 'money', 'pay', 'cost', 'value', 'amount', 'bet_amount', 'bet', 'bets', 'income', 'reward', 'cash', 'fee',
] as const;

function extractAmount(data: Record<string, unknown>): number {
  for (const k of AMOUNT_KEYS) {
    // 只累加正数（「这笔值多少钱」口径）；数字字符串也认，见 lib/economy/amount.ts
    const v = sumNumeric(data[k]);
    if (v > 0) return v;
  }
  return 0;
}

/**
 * 兜底层的宽松物品提取：不但认 items[] / item 对象，也认对象字典（{id: qty}）、
 * 纯 id 列表（[123, 456]）与嵌套形态——部分活动 / 容器日志的 data 只有 id，没有标准 items 数组。
 */
function looseItems(v: unknown): { itemId: number; qty: number }[] {
  const out: { itemId: number; qty: number }[] = [];
  const push = (itemId: unknown, qty: unknown = 1) => {
    const id = Number(itemId);
    if (!Number.isFinite(id) || id <= 0) return;
    const q = Number(qty);
    out.push({ itemId: id, qty: Number.isFinite(q) && q > 0 ? q : 1 });
  };
  const visit = (x: unknown, depth: number) => {
    if (x == null || depth > 4) return;
    if (typeof x === 'number' || typeof x === 'string') {
      if (/^\d+$/.test(String(x).trim())) push(x);
      return;
    }
    if (Array.isArray(x)) {
      for (const it of x) visit(it, depth + 1);
      return;
    }
    if (typeof x !== 'object') return;
    const o = x as Record<string, unknown>;
    const id = Number(o.id ?? o.item ?? o.item_id ?? o.itemId);
    if (Number.isFinite(id) && id > 0) {
      push(id, o.qty ?? o.quantity ?? o.amount ?? o.count ?? 1);
      return;
    }
    for (const [k, val] of Object.entries(o)) {
      if (/^\d+$/.test(k)) {
        const q = val && typeof val === 'object'
          ? (val as Record<string, unknown>).qty ?? (val as Record<string, unknown>).quantity ?? (val as Record<string, unknown>).amount ?? 1
          : val;
        push(k, q);
        continue;
      }
      if (val && typeof val === 'object') visit(val, depth + 1);
    }
  };
  visit(v, 0);
  return out;
}

/**
 * data 里的物品：data.items / data.item 优先（不限数组），其他带 item 的字段兜底。
 * 兜底只认**容器型**字段（对象 / 数组）：裸数字更可能是计数或阈值（如 item_count=5、item_threshold=80），
 * 当成 item id 会凭空记一笔物品、污染收支账本（需求口径见 docs/经济收益/技术文档.md §物品提取）。
 */
function extractFlowItems(data: Record<string, unknown>): { itemId: number; qty: number }[] {
  const single = Number(data.item);
  if (data.item != null && Number.isFinite(single) && single > 0) {
    const qty = Number(data.quantity ?? data.qty);
    return [{ itemId: single, qty: Number.isFinite(qty) && qty > 0 ? qty : 1 }];
  }
  for (const key of ['items', 'item']) {
    const v = data[key];
    if (v == null || typeof v !== 'object') continue;
    const got = looseItems(v);
    if (got.length) return got;
  }
  const out: { itemId: number; qty: number }[] = [];
  for (const [k, v] of Object.entries(data)) {
    if (k === 'items' || k === 'item' || !/item/i.test(k)) continue;
    if (v == null || typeof v !== 'object') continue;
    out.push(...looseItems(v));
  }
  return out;
}

/**
 * 官方类型标题 → 科目。**一个科目只接一种官方日志类型**：名字就是官方类型的中文翻译，
 * 不再出现「赛车改装 / 报名」这种把两件事拼进一个名字的科目（v0.7.40）。
 * 表里没有的标题走下面的族规则（`Casino *` 这类同族前缀），再不行才用官方类别兜底。
 */
const TITLE_CASH: Record<string, { in?: CashCategory; out?: CashCategory }> = {
  // 买卖：渠道各记各的（集市 / 物品市场 / 商店 / 海外 / 弹药 / 拍卖）
  'Bazaar sell': { in: 'bazaar_sell' },
  'Bazaar sell (legacy)': { in: 'bazaar_sell' },
  'Item market sell': { in: 'itemmarket_sell' },
  'Item market sell (old)': { in: 'itemmarket_sell' },
  'Item shop sell': { in: 'shop_sell' },
  'Item abroad sell': { in: 'abroad_sell' },
  'Bazaar buy': { out: 'bazaar_buy' },
  'Bazaar buy (legacy)': { out: 'bazaar_buy' },
  'Item market buy': { out: 'itemmarket_buy' },
  'Item market buy (old)': { out: 'itemmarket_buy' },
  'Item shop buy': { out: 'shop_buy' },
  'Item abroad buy': { out: 'abroad_buy' },
  'Ammo buy': { out: 'ammo_buy' },
  'Auction house item win': { out: 'auction_buy' },
  'Property sell': { in: 'asset_sell' },
  // 股票：买入 / 卖出 / 分红是三种事
  'Stock buy': { out: 'stock_buy' },
  'Stock sell': { in: 'stock_sell' },
  'Stock special money': { in: 'stock_cash' },
  'Stock special withdrawal ready': { in: 'stock_cash' },
  // 点数市场
  'Points market buy': { out: 'points_buy' },
  'Points market sell': { in: 'points_sell' },
  // 玩家交易 / 转账
  'Trade money incoming': { in: 'trade_sell' },
  'Trade accepted': { in: 'trade_sell' },
  'Trade completed': { in: 'trade_sell' },
  'Trade money outgoing': { out: 'trade_buy' },
  'Money receive': { in: 'transfer_in' },
  'Money send': { out: 'transfer_out' },
  // 工资：打工 / 公司两本账
  'Job pay': { in: 'job_pay' },
  'Job special gain money': { in: 'job_pay' },
  'Company employee pay': { in: 'company_pay' },
  'Company special gain money': { in: 'company_pay' },
  'Company director pay': { in: 'company_withdraw' },
  // 任务 / 悬赏
  'Missions complete': { in: 'mission' },
  'Mission rewards': { in: 'mission' },
  'Bounty claim': { in: 'bounty' },
  'Bounty place': { out: 'bounty_place' },
  // 攻击
  'Attack mug': { in: 'mug' },
  'Attack mug receive': { out: 'mugged' },
  // 固定支出
  'Education start': { out: 'education' },
  'Gym purchase': { out: 'gym' },
  'Rehab': { out: 'hospital' },
  'Hospital': { out: 'hospital' },
  'Travel fee': { out: 'travel' },
  'Travel business class ticket': { out: 'travel' },
  'Offshore bank interest': { in: 'offshore_interest' },
  // 彩票奖金等走支票：钱到账那一刻才算收入。`Casino lottery win` 官方给 0 位（只发支票、不进钱包），
  // 按它记会和这张兑现条重复；不兑现的支票在账上就是一张没变现的资产。
  'Cashiers check withdraw': { in: 'check_cash' },
  'Loan fees pay': { out: 'loan_interest' },
  // 赛车：改装 / 报名费 / 退款 / 奖金，四种官方类型四个科目
  'Racing upgrade car': { out: 'racing' },
  'Racing pay join fee': { out: 'racing_fee' },
  'Racing receive refund': { in: 'racing_refund' },
  'Racing receive winnings': { in: 'racing_win' },
};

/** 同族前缀：官方标题都以类型名开头（`Casino lottery bet`、`Crime success …`），按族兜住新变体 */
const FAMILY_CASH: [RegExp, { in?: CashCategory; out?: CashCategory }][] = [
  [/^casino /i, { in: 'casino_win', out: 'casino' }],
  [/^crime /i, { in: 'crime', out: 'crime_cost' }],
  [/^attack /i, { in: 'mug', out: 'mugged' }],
  [/^faction /i, { in: 'faction_profit', out: 'faction_deposit' }],
  [/^bounty /i, { in: 'bounty', out: 'bounty_place' }],
  [/^missions? /i, { in: 'mission' }],
  [/^trade /i, { in: 'trade_sell', out: 'trade_buy' }],
  [/^points market /i, { in: 'points_sell', out: 'points_buy' }],
  [/^property /i, { in: 'asset_sell', out: 'asset_buy' }],
  [/^stock /i, { in: 'stock_sell', out: 'stock_buy' }],
  [/^racing /i, { in: 'racing_win', out: 'racing' }],
  [/^education /i, { out: 'education' }],
  [/^travel /i, { in: 'travel_in', out: 'travel' }],
  [/^hospital |^rehab/i, { out: 'hospital' }],
  [/^item market /i, { in: 'itemmarket_sell', out: 'itemmarket_buy' }],
  [/^bazaar /i, { in: 'bazaar_sell', out: 'bazaar_buy' }],
  [/^item shop /i, { in: 'shop_sell', out: 'shop_buy' }],
  [/^item abroad /i, { in: 'abroad_sell', out: 'abroad_buy' }],
  [/^ammo /i, { out: 'ammo_buy' }],
  [/^loan /i, { in: 'other_in', out: 'loan_interest' }],
  [/^company /i, { in: 'company_pay', out: 'fee' }],
  [/^job /i, { in: 'job_pay', out: 'fee' }],
  [/^money send/i, { in: 'transfer_in', out: 'transfer_out' }],
];

/**
 * 官方类别 → 现金科目：标题表与族规则都没命中时才用（官方类别比标题粗，
 * `Bazaars` 同时含买与卖，所以只在拿不到标题时兜底）。
 */
const OFFICIAL_CASH: Record<string, { in?: CashCategory; out?: CashCategory }> = {
  Casino: { in: 'casino_win', out: 'casino' },
  Bazaars: { in: 'bazaar_sell', out: 'bazaar_buy' },
  'Item market': { in: 'itemmarket_sell', out: 'itemmarket_buy' },
  Shops: { in: 'shop_sell', out: 'shop_buy' },
  Ammo: { in: 'shop_sell', out: 'ammo_buy' },
  Travel: { in: 'travel_in', out: 'travel' },
  Attacking: { in: 'mug', out: 'mugged' },
  Company: { in: 'company_pay', out: 'fee' },
  Job: { in: 'job_pay', out: 'fee' },
  Missions: { in: 'mission', out: 'fee' },
  'Points market': { in: 'points_sell', out: 'points_buy' },
  Property: { in: 'asset_sell', out: 'asset_buy' },
  Stocks: { in: 'stock_sell', out: 'stock_buy' },
  Trades: { in: 'trade_sell', out: 'trade_buy' },
  'Money sending': { in: 'transfer_in', out: 'transfer_out' },
  Racing: { in: 'racing_win', out: 'racing' },
  Bounties: { in: 'bounty', out: 'bounty_place' },
  Faction: { in: 'faction_profit', out: 'faction_deposit' },
  'Organized crimes': { in: 'faction_profit', out: 'fee' },
  Education: { out: 'education' },
  Hospital: { out: 'hospital' },
  Gym: { out: 'gym' },
  Loan: { in: 'other_in', out: 'loan_interest' },
  Bank: { in: 'bank_interest' },
  'Offshore bank': { in: 'offshore_interest' },
  Crimes: { in: 'crime', out: 'crime_cost' },
  'City finds': { in: 'other_in' },
  'Seasonal gift': { in: 'transfer_in', out: 'transfer_out' },
};

const pick = (m: { in?: CashCategory; out?: CashCategory }, dir: FlowDir): CashCategory | undefined =>
  dir === 'in' ? m.in : m.out;

/**
 * 展示用科目：官方类型标题（精确表 → 同族前缀 → 官方类别）逐层往下，
 * 认不出的才落「其他」。方向永远来自官方位标记，标题只决定名字。
 */
function cashCategoryFor(category: string, title: string, dir: FlowDir): CashCategory {
  const exact = TITLE_CASH[title];
  if (exact) {
    const hit = pick(exact, dir);
    if (hit) return hit;
  }
  for (const [re, m] of FAMILY_CASH) {
    if (re.test(title)) {
      const hit = pick(m, dir);
      if (hit) return hit;
    }
  }
  const official = OFFICIAL_CASH[category];
  if (official) {
    const hit = pick(official, dir);
    if (hit) return hit;
  }
  return dir === 'in' ? 'other_in' : 'other';
}

const dirVerb = (title: string): FlowDir | null => {
  const t = title.toLowerCase();
  if (/receive|win|sell|gain|find|claim|payout|earn|reward/.test(t)) return 'in';
  if (/send|buy|lose|cost|pay|place|start|spend|fee|invest/.test(t)) return 'out';
  return null;
};

/**
 * 官方索引兜底判定。
 * - `'ignore'`：官方认为是纯状态变更（装备 / 挂牌），或属于只认成交条的过程条
 * - `RuleOutput`：按官方方向桶建分录（金额靠提取器，取不到就标 missingAmount，条目仍留在未识别池可见）
 * - `null`：官方索引也不认（大概率无价值流动），交给调用方扔进未识别池
 */
export function classifyByCatalog(entry: RawLogEntry): RuleOutput | 'ignore' | null {
  const id = Number(entry?.details?.id) || 0;
  const title = entry?.details?.title ?? '';
  if (PROCESS_IDS.has(id) || PROCESS_RE.test(title)) return 'ignore';
  // 优先用官方类型 id；早期缓存只存了标题（没存 details.id），按标题回查——官方目录里 1174 个
  // 标题全局唯一，两者等价
  // 索引表是静态 JSON（审核 R3），启动时懒加载一次；没装载成功就按「索引也不认」处理
  const cat = getLogCatalog();
  if (!cat) return null;
  const flags = cat.typeFlags[id] ?? cat.titleFlags[title];
  if (flags === undefined) return null;                       // 目录里没有 = 新日志类型，留给未识别池
  if (flags === 0) return 'ignore';                           // 官方判定不动钱也不动物品
  if (flags & LOG_FLAG.state) return 'ignore';                // 纯状态变更（装备 / 挂牌 / 改价）

  const data = entry.data ?? {};
  const moneyIn = (flags & LOG_FLAG.moneyIn) !== 0;
  const moneyOut = (flags & LOG_FLAG.moneyOut) !== 0;
  const itemsIn = (flags & LOG_FLAG.itemsIn) !== 0;
  const itemsOut = (flags & LOG_FLAG.itemsOut) !== 0;
  const used = (flags & LOG_FLAG.use) !== 0;

  const amount = extractAmount(data);
  const posts: LedgerPost[] = [];
  let cashDir: FlowDir | null = null;
  if (moneyIn && moneyOut) cashDir = dirVerb(title);          // 两头都算的极少见：靠动词判，判不出就不记账
  else if (moneyIn) cashDir = 'in';
  else if (moneyOut) cashDir = 'out';

  const internalNote = INTERNAL_IDS.get(id) ?? (INTERNAL_RE.test(title) ? '银行存取' : undefined);
  const bet = Number(data.bet_amount);
  if (cashDir && amount > 0) {
    // 单条结算式赌局（slots / roulette）同一条里既有注额又有彩金：注额算流出、彩金算流入，
    // 只记彩金会把输赢算成「每次赢都是纯赚」
    if (cashDir === 'in' && Number.isFinite(bet) && bet > 0 && bet < amount) {
      posts.push({ kind: 'cash', dir: 'out', amount: bet });
    }
    posts.push({ kind: 'cash', dir: cashDir, amount });
  }

  const list = extractFlowItems(data);
  const itemDir: FlowDir | null = itemsIn && !itemsOut ? 'in' : itemsOut ? 'out' : itemsIn ? 'in' : null;
  if (itemDir) {
    const reason: ItemReason = used ? 'consume'
      : itemDir === 'in' ? (cashDir === 'out' ? 'purchase' : 'gift')
        : (cashDir === 'in' ? 'sale' : 'loss');
    for (const it of list) posts.push({ kind: 'item', dir: itemDir, amount: 0, itemId: it.itemId, qty: it.qty, reason });
  }

  // 官方目录里已知、但不在任何钱 / 物品桶 = 官方判定没有价值流动（升级、消息、荣誉、装备等），直接忽略；
  // 目录里没有的 id 才是新日志类型，抓不到金额时留在未识别池等人看
  if (!posts.length) return null;                             // 官方说有流动但字段一个都取不到：留在未识别池，别静默吞


  const out: RuleOutput = { posts };
  if (cashDir) {
    out.cashCategory = internalNote ? 'internal' : cashCategoryFor(entry.details?.category ?? '', title, cashDir);
    if (internalNote) {
      out.internal = true;
      out.note = internalNote;
    }
  }
  if ((moneyIn || moneyOut) && amount === 0) out.missingAmount = true;
  return out;
}
