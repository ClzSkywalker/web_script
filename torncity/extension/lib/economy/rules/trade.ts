// 经济收益模块 · 交易类规则：摆摊 / 商店 / 海外 / 市场 / 拍卖 / 股票（纯粹表顺序：RULES 先匹配先生效，调整条目顺序会改变归类结果）
import { cash, d, extractItems, itemPost, num, singleItemRule, stockItemId, withTradeValue } from './shared';
import type { LedgerPost, LogRule } from './shared';

export const TRADE_RULES: LogRule[] = [
  // ── 交易：摆摊 / 商店 / 海外 ──
  {
    id: 'bazaar-sell', label: '摆摊卖出（现金流入 + 物品流出）',
    test: (t) => t === 'Bazaar sell' || t === 'Bazaar sell (legacy)',
    build: (e) => {
      const data = d(e);
      const amount = num(data.cost_total);
      const posts = [cash('in', amount)];
      for (const it of extractItems(data.items)) posts.push(itemPost('out', it.itemId, it.qty, 'sale'));
      return { posts, cashCategory: 'bazaar_sell' };
    },
  },
  {
    id: 'bazaar-buy', label: '摆摊买入（现金流出 + 物品流入）',
    test: (t) => t === 'Bazaar buy' || t === 'Bazaar buy (legacy)',
    build: (e) => {
      const data = d(e);
      const amount = num(data.cost_total);
      const posts = [cash('out', amount)];
      for (const it of extractItems(data.items)) posts.push(itemPost('in', it.itemId, it.qty, 'purchase'));
      return { posts: withTradeValue(posts, amount), cashCategory: 'bazaar_buy' };
    },
  },
  singleItemRule('Item shop sell', 'shop-sell', '卖给商店（现金流入 + 物品流出）', 'out', 'sale', 'total_value', 'in', 'shop_sell'),
  singleItemRule('Item shop buy', 'shop-buy', '商店买入（现金流出 + 物品流入）', 'in', 'purchase', 'cost_total', 'out', 'shop_buy'),
  singleItemRule('Item abroad buy', 'abroad-buy', '海外买入（现金流出 + 物品流入）', 'in', 'purchase', 'cost_total', 'out', 'abroad_buy'),
  singleItemRule('Item abroad sell', 'abroad-sell', '海外卖出（现金流入 + 物品流出）', 'out', 'sale', 'total_value', 'in', 'abroad_sell'),
  // 物品市场（买卖双方字段形态实测未覆盖，取容错提取：items[] 或 item+quantity，金额 cost_total/total_value）
  {
    id: 'market-buy', label: '市场买入（现金流出 + 物品流入）',
    test: (t) => t === 'Item market buy' || t === 'Item market buy (old)',
    build: (e) => {
      const data = d(e);
      const amount = num(data.cost_total) || num(data.money) || num(data.price) * (num(data.quantity) || 1);
      const posts: LedgerPost[] = [cash('out', amount)];
      const list = extractItems(data.items ?? data);
      for (const it of list) posts.push(itemPost('in', it.itemId, it.qty, 'purchase'));
      if (list.length === 1 && num(data.quantity) > 1) posts[posts.length - 1].qty = num(data.quantity);
      return { posts: withTradeValue(posts, amount), cashCategory: 'itemmarket_buy' };
    },
  },
  {
    id: 'market-sell', label: '市场卖出（现金流入 + 物品流出）',
    test: (t) => t === 'Item market sell' || t === 'Item market sell (old)',
    build: (e) => {
      const data = d(e);
      const amount = num(data.total_value) || num(data.cost_total) || num(data.money) || num(data.price) * (num(data.quantity) || 1);
      const posts: LedgerPost[] = [cash('in', amount)];
      const list = extractItems(data.items ?? data);
      for (const it of list) posts.push(itemPost('out', it.itemId, data.quantity ? num(data.quantity) : it.qty, 'sale'));
      return { posts, cashCategory: 'itemmarket_sell' };
    },
  },
  {
    id: 'auction-win', label: '拍卖中标（现金流出 + 物品流入）',
    test: (t) => t === 'Auction house item win',
    build: (e) => {
      const data = d(e);
      const amount = num(data.cost ?? data.cost_total ?? data.total_value);
      const posts: LedgerPost[] = [cash('out', amount)];
      const itemId = num(data.item);
      if (itemId) posts.push(itemPost('in', itemId, 1, 'purchase'));
      return { posts: withTradeValue(posts, amount), cashCategory: 'auction_buy' };
    },
  },
  // 股票买卖：现金 ↔ 股票，两边都记（现金腿 + 股票腿），等同物品买卖
  {
    // 股票也记进物品账（钱 ↔ 股票是资产置换）：现金腿按 worth，物品腿按股数 + 同一金额，
    // 两边等额 → 买卖本身不产生盈亏，只有价格变动才算
    id: 'stock-buy', label: '买入股票（现金流出 + 股票流入）',
    test: (t) => t === 'Stock buy',
    build: (e) => {
      const data = d(e);
      // 实测 Stock buy {stock, amount: 股数, worth: 总额, price: 每股}——钱在 worth 里，股数不是金额
      const shares = num(data.amount) || num(data.shares);
      const amount = num(data.worth) || num(data.cost_total) || num(data.cost) || num(data.total)
        || num(data.price) * shares;
      const stockId = num(data.stock);
      const posts: LedgerPost[] = [cash('out', amount)];
      if (stockId > 0 && shares > 0) posts.push(itemPost('in', stockItemId(stockId), shares, 'purchase'));
      return { posts: withTradeValue(posts, amount), cashCategory: 'stock_buy', missingAmount: amount === 0 };
    },
  },
  {
    id: 'stock-sell', label: '卖出股票（现金流入 + 股票流出）',
    test: (t) => t === 'Stock sell',
    build: (e) => {
      const data = d(e);
      const shares = num(data.amount) || num(data.shares);
      const amount = num(data.worth) || num(data.total_value) || num(data.cost_total) || num(data.total)
        || num(data.price) * shares;
      const stockId = num(data.stock);
      const posts: LedgerPost[] = [cash('in', amount)];
      if (stockId > 0 && shares > 0) posts.push(itemPost('out', stockItemId(stockId), shares, 'sale'));
      return { posts: withTradeValue(posts, amount), cashCategory: 'stock_sell', missingAmount: amount === 0 };
    },
  },

];
