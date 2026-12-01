// 经济收益模块 · 日志解析规则的公共部分：上下文/输出类型 + 分录与物品字段工具
// 规则本体按来源分组在 trade / logistics / itemFlow / cash，顺序见 rules/index.ts（先匹配先生效）
// 规则依据 2026-11-30 实测的 1438 条真实日志：金额与物品全部来自 data 结构化字段，
// 不解析标题文本；只有「Item use <名称>」用标题前缀匹配（数量取 data.quantity，缺省 1）。
//
// 维护约定：新增规则 = 在 RULES 里加一条 + 在 tests/economy.test.ts 里补一条真实样本。
// 未匹配的条目进「未识别池」，由用户在页面上归类（P1）。
import type { CashCategory, FlowDir, ItemReason, LedgerPost, RawLogEntry } from '../types';

// 分组规则文件只从本文件取工具与类型（单点改动），常量原样转出
export { POINTS_ITEM_ID, stockItemId } from '../types';
export type { CashCategory, FlowDir, ItemReason, LedgerPost, RawLogEntry } from '../types';

export interface RuleContext {
  /** 点数单价（点数按物品记账时的估值；买/卖用实际成交额） */
  pointsPrice: number | null;
  /** 老板 / 委托人 XID：转给他们的钱属于分成结算（内部往来，不计支出） */
  principalXids?: number[];
  /** 公司身份：director 时 director pay / 公司资金往来都算内部转移 */
  companyMode?: 'director' | 'proxy' | 'none';
  /** 逐笔改判：日志 id → 'faction'（帮派物资）/ 'own'（我自己的） */
  memoOverrides?: Record<string, 'faction' | 'own'>;
}

export interface RuleOutput {
  posts: LedgerPost[];
  cashCategory?: CashCategory;
  missingAmount?: boolean;
  /** 内部往来（帮派 / 公司资金）：不计收支 */
  internal?: boolean;
  note?: string;
}

export interface LogRule {
  id: string;
  /** 用户可读说明（未识别池里展示） */
  label: string;
  test: (title: string) => boolean;
  build: (entry: RawLogEntry, ctx: RuleContext) => RuleOutput | null;
}

export const num = (v: unknown): number => {
  const n = Number(v);
  return Number.isFinite(n) ? n : 0;
};

export const cash = (dir: FlowDir, amount: number): LedgerPost => ({ kind: 'cash', dir, amount });

export const itemPost = (dir: FlowDir, itemId: number, qty: number, reason?: ItemReason): LedgerPost => ({
  kind: 'item', dir, amount: 0, itemId, qty, reason,
});

/**
 * 买入时给物品分录补上「实付金额」（需求 §3.4：有成交价就用成交价）。
 * 不补的话物品流入按市场估值折、现金按实付记，两边不等就会凭空多出盈亏
 * （实测：Turtle Shell 实付 584k、估值 1.78m，旧口径凭空多 1.2m 收益）。
 * **只用于买入**：卖出仍按估值记物品流出，卖价与估值的差才是交易盈亏（需求 §3.3）。
 * 只在「同一物品」或「只有一条物品分录」时按数量分摊，多物品混合的交易仍走估值。
 */
export function withTradeValue(posts: LedgerPost[], amount: number): LedgerPost[] {
  const items = posts.filter((p) => p.kind === 'item');
  const qtySum = items.reduce((s, p) => s + (p.qty ?? 0), 0);
  if (amount <= 0 || !items.length || qtySum <= 0) return posts;
  const sameItem = items.every((p) => p.itemId === items[0].itemId);
  for (const p of items) {
    if (sameItem) p.value = amount * ((p.qty ?? 0) / qtySum);
    else if (items.length === 1) p.value = amount;
  }
  return posts;
}

/** data.items / items_gained / items_added 统一拆成 [itemId, qty]（兼容数组与其内层对象两种实测形态） */
export function extractItems(v: unknown): { itemId: number; qty: number }[] {
  const out: { itemId: number; qty: number }[] = [];
  const visit = (x: unknown, depth: number) => {
    if (x == null || depth > 4) return;
    if (Array.isArray(x)) {
      for (const it of x) visit(it, depth + 1);
      return;
    }
    if (typeof x === 'object') {
      const o = x as Record<string, unknown>;
      const id = Number(o.id ?? o.item ?? o.item_id);
      if (Number.isFinite(id) && id > 0) {
        const qty = Number(o.qty ?? o.quantity ?? o.amount ?? 1);
        out.push({ itemId: id, qty: Number.isFinite(qty) && qty > 0 ? qty : 1 });
        return;                                  // 命中物品节点后不再下钻
      }
      // 还有一种形状是「物品 id → 数量」的字典：Stock special item 实测 {stock:7, item:{"365":1}}
      const mapEntries = Object.entries(o).filter(([k, v]) => /^\d+$/.test(k) && Number.isFinite(Number(v)));
      if (mapEntries.length) {
        for (const [k, v] of mapEntries) {
          const qty = Number(v);
          out.push({ itemId: Number(k), qty: qty > 0 ? qty : 1 });
        }
        return;
      }
      for (const v2 of Object.values(o)) visit(v2, depth + 1);
    }
  };
  visit(v, 0);
  return out;
}

export const d = (e: RawLogEntry): Record<string, unknown> => (e.data ?? {});

/** 单条「物品字段 + 数量」的模板（Item shop buy / Item abroad buy / Item shop sell） */
export const singleItemRule = (
  title: string, id: string, label: string, dir: FlowDir, reason: ItemReason, cashField: string, cashDir: FlowDir | null, cat: CashCategory,
): LogRule => ({
  id,
  label,
  test: (t) => t === title,
  build: (e) => {
    const data = d(e);
    const itemId = num(data.item);
    const qty = num(data.quantity) || 1;
    const posts: LedgerPost[] = [];
    if (itemId > 0) posts.push(itemPost(dir, itemId, qty, reason));
    if (cashDir) {
      const amount = num(data[cashField]);
      posts.push(cash(cashDir, amount));
      if (dir === 'in') withTradeValue(posts, amount);
    }
    return { posts, cashCategory: cat };
  },
});
