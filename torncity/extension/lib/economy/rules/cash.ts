// 经济收益模块 · 现金收支规则：犯罪 / 抢钱 / 任务 / 帮派资金 / 点数 / 工资 / 赌场 / 旅行 / 贷款 / 公司（纯粹表顺序：RULES 先匹配先生效，调整条目顺序会改变归类结果）
import { cash, d, num, POINTS_ITEM_ID } from './shared';
import type { CashCategory } from '../types';
import type { FlowDir, LedgerPost, LogRule } from './shared';

export const CASH_RULES: LogRule[] = [
  // ── 现金流入 ──
  {
    id: 'crime-money', label: '犯罪获得现金',
    test: (t) => t === 'Crime success money gain' || t === 'Crime success money gain (new)',
    build: (e) => ({ posts: [cash('in', num(d(e).money_gained))], cashCategory: 'crime' }),
  },
  {
    id: 'money-receive', label: '收到转账',
    test: (t) => t === 'Money receive',
    build: (e) => ({ posts: [cash('in', num(d(e).money))], cashCategory: 'transfer_in' }),
  },
  {
    // 官方索引：`Attack mug` 属 Money incoming（data.defender = 我打的人）
    id: 'mug', label: '抢钱得手（我是攻击方）',
    test: (t) => t === 'Attack mug',
    build: (e) => ({ posts: [cash('in', num(d(e).money_mugged))], cashCategory: 'mug' }),
  },
  {
    // 官方索引：`Attack mug receive` 属 Money outgoing；实测 data.attacker = 抢我的人、
    // 还带 hospital_time_increased，是「我被人抢」而不是「我抢到钱」，方向与 mug 相反
    id: 'mugged', label: '被人抢钱（我是被打的一方）',
    test: (t) => t === 'Attack mug receive',
    build: (e) => ({ posts: [cash('out', num(d(e).money_mugged))], cashCategory: 'mugged' }),
  },
  {
    id: 'mission', label: '任务奖励',
    test: (t) => t === 'Missions complete',
    build: (e) => ({ posts: [cash('in', num(d(e).money))], cashCategory: 'mission' }),
  },
  {
    // 只有 `Bounty claim` = 我领了别人的悬赏，钱进我钱包。同族的三条一律不算钱：
    // `Bounty claim lister`（别人领走我挂的赏金）、`Bounty claim target`（挂在我身上的赏金被领走）、
    // `Bounty place receive`（别人挂我）都是通知，官方索引给的也是 0 位；我出的钱已经由 `Bounty place` 记过。
    id: 'bounty-claim', label: '领取悬赏',
    test: (t) => t === 'Bounty claim',
    build: (e) => ({ posts: [cash('in', num(d(e).bounty_reward))], cashCategory: 'bounty' }),
  },
  {
    id: 'stock-cash', label: '股票分红发放现金',
    test: (t) => t === 'Stock special money',
    build: (e) => {
      const data = d(e);
      const amount = num(data.money ?? data.amount ?? data.value);
      return { posts: [cash('in', amount)], cashCategory: 'stock_cash', missingAmount: amount === 0 };
    },
  },
  {
    id: 'bank-interest', label: '银行 / 离岸利息',
    test: (t) => t === 'Offshore bank interest',
    build: (e) => ({ posts: [cash('in', num(d(e).interest ?? d(e).money ?? d(e).amount))], cashCategory: 'bank_interest' }),
  },
  {
    // 帮派的钱就是自己的钱：帮派发放 / 取回只是位置转移，不算收入
    id: 'faction-payout', label: '帮派资金取回（内部转移）',
    test: (t) => t === 'Faction payout money receive' || t === 'Faction payday receive'
      || t === 'Faction money receive ownership',
    build: (e) => ({ posts: [cash('in', num(d(e).money ?? d(e).amount))], cashCategory: 'internal', internal: true, note: '帮派资金' }),
  },
  {
    // 实测 400 天 118 笔：别的成员替我把自己名下的钱从帮派金库提出来 → 位置转移
    id: 'faction-give-money', label: '帮派资金取回（内部转移）',
    test: (t) => t === 'Faction give money receive',
    build: (e) => ({ posts: [cash('in', num(d(e).money_given))], cashCategory: 'internal', internal: true, note: '帮派资金' }),
  },
  {
    // 帮我名下的帮派资金余额增减＝我的帮派收益 / 支出（用户口径：这是在改我帮派账户里的存储，
    // 正常记收支）。balance_before / balance_after 就是这笔变动前后的余额。
    // **别按 data.user 过滤**：那是发起 / 归属成员，实战里和我自己的 id 并不一致，
    // 按它过滤会把真收益全丢掉（45 天 362m 全是「不是我」的 id，但确实是我的帮派账户）。
    id: 'faction-balance', label: '帮派收益（我名下余额变动）',
    test: (t) => t === 'Faction money balance change receive',
    build: (e) => {
      const data = d(e);
      const delta = num(data.balance_after) - num(data.balance_before);
      return { posts: [cash(delta >= 0 ? 'in' : 'out', Math.abs(delta))], cashCategory: 'faction_profit', missingAmount: delta === 0 };
    },
  },
  {
    // 点数按「物品」记账：卖出 = 钱进 + 点数流出（按实际成交额抵扣），不是纯收入
    id: 'points-sell', label: '点数市场卖出（钱进 + 点数流出）',
    test: (t) => t === 'Points market sell',
    build: (e) => {
      const data = d(e);
      const amount = num(data.cost_total) || num(data.cost_each) * num(data.quantity);
      const qty = num(data.quantity) || 0;
      const posts: LedgerPost[] = [cash('in', amount)];
      if (qty > 0) posts.push({ kind: 'item', dir: 'out', amount: 0, itemId: POINTS_ITEM_ID, qty, reason: 'sale', value: amount });
      return { posts, cashCategory: 'points_sell' };
    },
  },
  {
    id: 'property-sell', label: '卖出房产',
    test: (t) => t === 'Property sell',
    build: (e) => ({ posts: [cash('in', num(d(e).cost))], cashCategory: 'asset_sell' }),
  },
  {
    // 打工发薪：`Job pay` / `Company employee pay` 的金额在 data.pay
    // （实测 Job pay：{"pay":600,"job":"Law","job_points":2,...}），标题文本里也有 $ 数字，两处都对得上。
    // `Company director pay` 实测只有 job_points / working_stats_received，**没有金额**——老板不领工资，
    // 其收益来自「经营数据」的公司利润（老板全额 / 代持 × 分成比例），所以这条直接不记，
    // 绝不重复计收入（否则同一笔利润会被算两遍），也不留一条 0 元的分录占位。
    id: 'labor-pay', label: '工资 / 公司提取',
    test: (t) => t === 'Job pay' || t === 'Company employee pay' || t === 'Company director pay'
      || t === 'Job special gain money' || t === 'Company special gain money',
    build: (e) => {
      const data = d(e);
      const amount = num(data.pay ?? data.money ?? data.amount ?? data.value);
      if ((e.details?.title ?? '') === 'Company director pay') return null;
      // 工资按官方类型分科目：打工发薪 / 公司发薪是两件事（老板给不给发薪是第三件，见上面的公司提取）
      const wageCat: CashCategory = (e.details?.title ?? '').startsWith('Company') ? 'company_pay' : 'job_pay';
      return {
        posts: [cash('in', amount)], cashCategory: wageCat, missingAmount: amount === 0,
        note: amount === 0 ? '这条日志没有金额字段；如需计入请在「手动项」补记' : undefined,
      };
    },
  },

  // ── 现金流出 ──
  {
    id: 'money-send', label: '转出给他人（收件人是老板时算分成结算）',
    test: (t) => t === 'Money send',
    build: (e, ctx) => {
      const amount = num(d(e).money);
      const receiver = num(d(e).receiver);
      const toPrincipal = !!ctx.principalXids?.length && ctx.principalXids.includes(receiver);
      return toPrincipal
        ? { posts: [cash('out', amount)], cashCategory: 'internal', internal: true, note: `分成结算 → #${receiver}` }
        : { posts: [cash('out', amount)], cashCategory: 'transfer_out' };
    },
  },
  {
    // 买点数 = 买物品：钱出 + 点数入（按实付入账，净 0）
    id: 'points-buy', label: '点数市场买入（钱出 + 点数入）',
    test: (t) => t === 'Points market buy',
    build: (e) => {
      const data = d(e);
      const amount = num(data.cost_total) || num(data.cost_each) * num(data.quantity);
      const qty = num(data.quantity) || 0;
      const posts: LedgerPost[] = [cash('out', amount)];
      if (qty > 0) posts.push({ kind: 'item', dir: 'in', amount: 0, itemId: POINTS_ITEM_ID, qty, reason: 'purchase', value: amount });
      return { posts, cashCategory: 'points_buy' };
    },
  },
  {
    // 用点数换 refill / 容量：消耗的是点数这个「物品」，不再是一条现金支出（否则与买点数重复记账）
    id: 'points-spend', label: '点数消费（refill / 容量 / 解锁）',
    test: (t) => /^Points .*(refill use|capacity increase|unlock)$/.test(t)
      || /^Points (merit|loadout|city watch|bazaar|display case|racing license)/.test(t),
    build: (e) => {
      const points = num(d(e).points_used);
      if (!points) return null;
      return {
        posts: [{ kind: 'item', dir: 'out', amount: 0, itemId: POINTS_ITEM_ID, qty: points, reason: 'consume' }],
        cashCategory: 'refill',
      };
    },
  },
  {
    id: 'bounty-place', label: '挂悬赏',
    test: (t) => t === 'Bounty place',
    build: (e) => {
      const data = d(e);
      const amount = num(data.cost_total) || num(data.cost) * (num(data.quantity) || 1);
      return { posts: [cash('out', amount)], cashCategory: 'bounty_place' };
    },
  },
  {
    id: 'casino-bet', label: '赌场下注',
    test: (t) => t === 'Casino lottery bet' || t === 'Casino spin the wheel start',
    build: (e) => ({ posts: [cash('out', num(d(e).cost))], cashCategory: 'casino' }),
  },
  {
    id: 'travel-fee', label: '旅行费用',
    test: (t) => t === 'Travel fee' || t === 'Travel business class ticket',
    build: (e) => ({ posts: [cash('out', num(d(e).cost ?? d(e).money))], cashCategory: 'travel' }),
  },
  {
    id: 'loan-fees', label: '贷款利息',
    test: (t) => t === 'Loan fees pay',
    build: (e) => {
      // 实测 payload {fee_paid, fee_balance}：金额在 fee_paid，旧规则取 cost/money/amount 一直都是 0
      const amount = num(d(e).fee_paid ?? d(e).cost ?? d(e).money ?? d(e).amount);
      return { posts: [cash('out', amount)], cashCategory: 'loan_interest', missingAmount: amount === 0 };
    },
  },
  {
    id: 'faction-deposit', label: '向帮派存入资金（内部转移）',
    test: (t) => t === 'Faction deposit money',
    build: (e) => ({ posts: [cash('out', num(d(e).money_deposited))], cashCategory: 'internal', internal: true, note: '帮派资金' }),
  },
  {
    // 老板模式：公司的钱就是我的钱；代持模式：只有分成算收入。两种都只做位置转移
    id: 'company-transfer', label: '公司资金提取 / 存入（内部转移）',
    test: (t) => t === 'Company withdraw' || t === 'Company deposit',
    build: (e) => {
      const data = d(e);
      const amount = num(data.money ?? data.amount ?? data.balance);
      const dir: FlowDir = e.details.title === 'Company withdraw' ? 'in' : 'out';
      return { posts: [cash(dir, amount)], cashCategory: 'internal', internal: true, note: '公司资金' };
    },
  },
];
