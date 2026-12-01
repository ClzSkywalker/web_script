// 经济收益模块 · 官方日志索引兜底分类（纯函数，Node 可测，禁 DOM/chrome）
// 分工：rules.ts 是精调层（口径、内部往来、老板/代持分成），命中即返回；本模块接住「规则表没写、
// 但官方索引判定有价值流动」的类型，让未识别池只留真正需要人看的条目。
// 依据 lib/economy/logCatalog.ts（生成自官方 /torn/logcategories 与 /torn/{id}/logtypes）。
import { LOG_FLAG, LOG_TITLE_FLAGS, LOG_TYPE_FLAGS } from './logCatalog';
import { extractItems, type RuleOutput } from './rules';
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

/** 赌场类字段是数组（craps 的 winnings/losses 是 [{dontPass_13: 20000}]），按层求和 */
function deepSum(v: unknown, depth = 0): number {
  if (v == null || depth > 3) return 0;
  if (typeof v === 'number') return Number.isFinite(v) && v > 0 ? v : 0;
  if (Array.isArray(v)) return v.reduce((s: number, x) => s + deepSum(x, depth + 1), 0);
  if (typeof v === 'object') return Object.values(v as Record<string, unknown>).reduce((s: number, x) => s + deepSum(x, depth + 1), 0);
  return 0;
}

function extractAmount(data: Record<string, unknown>): number {
  for (const k of AMOUNT_KEYS) {
    const raw = data[k];
    const v = typeof raw === 'number' ? raw : deepSum(raw);
    if (Number.isFinite(v) && v > 0) return v;
  }
  return 0;
}

/** data 里的物品：items[] / item[] 走通用提取，item + quantity 走单件形态 */
function extractFlowItems(data: Record<string, unknown>): { itemId: number; qty: number }[] {
  if (Array.isArray(data.items)) return extractItems(data.items);
  if (data.item != null) {
    const id = Number(data.item);
    if (Number.isFinite(id) && id > 0) {
      const qty = Number(data.quantity);
      return [{ itemId: id, qty: Number.isFinite(qty) && qty > 0 ? qty : 1 }];
    }
    return extractItems(data.item);
  }
  return [];
}

/** 展示用科目：按标题关键词分到已有收支科目，认不出就落「其他」 */
function cashCategoryFor(title: string, dir: FlowDir): CashCategory {
  const t = title.toLowerCase();
  if (/casino|blackjack|slots|craps|roulette|lottery|wheel/.test(t)) return dir === 'in' ? 'casino_win' : 'casino';
  if (/shop sell|abroad sell/.test(t)) return 'shop_sell';
  if (/shop buy|abroad buy|ammo buy/.test(t)) return dir === 'in' ? 'other_in' : 'shop_buy';
  if (/mug/.test(t)) return dir === 'in' ? 'mug' : 'mugged';
  if (/faction/.test(t)) return dir === 'in' ? 'faction_profit' : 'faction_deposit';
  if (/bounty/.test(t)) return dir === 'in' ? 'bounty' : 'bounty_place';
  if (/education|rehab|course/.test(t)) return 'fee';
  if (/travel|abroad|flight|ticket/.test(t)) return 'travel';
  if (/private bank|offshore|investment/.test(t)) return dir === 'in' ? 'bank_interest' : 'fee';
  if (/item market|bazaar|item shop/.test(t)) return dir === 'in' ? 'market_sell' : 'purchase';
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
  const flags = LOG_TYPE_FLAGS[id] ?? LOG_TITLE_FLAGS[title];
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
    out.cashCategory = internalNote ? 'internal' : cashCategoryFor(title, cashDir);
    if (internalNote) {
      out.internal = true;
      out.note = internalNote;
    }
  }
  if ((moneyIn || moneyOut) && amount === 0) out.missingAmount = true;
  return out;
}
