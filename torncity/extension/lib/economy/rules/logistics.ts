// 经济收益模块 · 活动与容器类规则：包裹 / 玩家交易 / 借贷本金 / 赛车 / 捡蛋 / 赌场提现（纯粹表顺序：RULES 先匹配先生效，调整条目顺序会改变归类结果）
import { cash, d, extractItems, itemPost, num } from './shared';
import type { LogRule } from './shared';

export const LOGISTICS_RULES: LogRule[] = [
  // ── 包裹（Parcels）：容器链路。内容物进出成对（整轮净额 0），包装纸是被真消耗的 ──
  // 实测 payload（官方 logtypes 4000 / 4001 / 4002）：
  //   4000 Parcel create {parcel_id, items:[{id,uid,qty}]}          内容物装箱，官方方向 itemsOut
  //   4001 Parcel open   {parcel_id, parcel_type, items:[{id,uid,qty}]} 内容物取回，itemsIn
  //   4002 Parcel wrap   {parcel_id, wrapping_paper, parcel_type}    只吃掉一张包装纸（id 在 wrapping_paper）
  // 4003 Parcel disguise 官方归类纯状态，由 catalog 兜底层忽略。
  {
    id: 'parcel-create', label: '装配包裹（内容物装箱暂存）',
    test: (t) => t === 'Parcel create',
    build: (e) => {
      const data = d(e);
      const list = extractItems(data.items ?? data);
      if (!list.length) return null;
      // 装箱不是损失：包里的东西仍归你，开箱那条会把同一批物品记回流入，整轮净额为 0
      return {
        posts: list.map((it) => itemPost('out', it.itemId, it.qty, 'hold')),
        note: '装箱暂存（开箱时回补，整轮净额为 0）',
      };
    },
  },
  {
    id: 'parcel-wrap', label: '包裹换包装（消耗一张包装纸）',
    test: (t) => t === 'Parcel wrap',
    build: (e) => {
      const data = d(e);
      const paper = num(data.wrapping_paper);
      // 换个外观只消耗包装纸：包裹本身和内容物都还在（parcel_type 是换出来的外观物品 id）
      if (!paper) return null;
      return { posts: [itemPost('out', paper, 1, 'consume')], note: '包装纸被消耗' };
    },
  },
  {
    id: 'parcel-open', label: '打开包裹（内容物取回）',
    test: (t) => t === 'Parcel open',
    build: (e) => {
      const data = d(e);
      const list = extractItems(data.items ?? data);
      if (!list.length) return null;
      return { posts: list.map((it) => itemPost('in', it.itemId, it.qty, 'hold')) };
    },
  },

  // ── 玩家交易成交条：一次交易在同一秒落 2 条（钱一条、物品一条），各自记账后合成一笔买卖 ──
  // 实测 payload：{user, trade_id, parsed_trade_id, money} / {…, items:[{id,uid,qty}]}
  {
    id: 'trade-cash', label: '玩家交易：收付款',
    test: (t) => t === 'Trade money incoming' || t === 'Trade money outgoing',
    build: (e) => {
      const amount = num(d(e).money);
      const isIn = e.details.title === 'Trade money incoming';
      return {
        posts: [cash(isIn ? 'in' : 'out', amount)],
        cashCategory: isIn ? 'trade_sell' : 'trade_buy',
        missingAmount: amount === 0,
      };
    },
  },
  {
    id: 'trade-items', label: '玩家交易：物品进出',
    test: (t) => t === 'Trade items incoming' || t === 'Trade items outgoing',
    build: (e) => {
      const list = extractItems(d(e).items ?? d(e));
      if (!list.length) return null;
      // 交易出货算卖出（资产转出），不是消耗——否则一笔 6105 件的花草交易会全记成损失
      const out = e.details.title === 'Trade items outgoing';
      return { posts: list.map((it) => itemPost(out ? 'out' : 'in', it.itemId, it.qty, out ? 'sale' : undefined)) };
    },
  },

  // ── 借贷本金：借入 / 还款都是自己的钱换位置，不是收入也不是支出（利息另记 loan-fees） ──
  {
    id: 'loan-principal', label: '借贷本金（内部往来，不计收支）',
    test: (t) => t === 'Loan increase' || t === 'Loan decrease',
    build: (e) => {
      const data = d(e);
      const out = e.details.title === 'Loan decrease';
      // decrease 实测 {returned, loan_balance} = 还款；increase（借入）400 天普查里没有样本，
      // 字段按对称推断，取不到就标 missingAmount 让它显式可见，不静默吞
      const amount = out ? num(data.returned) : num(data.loaned ?? data.amount ?? data.money);
      return {
        posts: [cash(out ? 'out' : 'in', amount)],
        cashCategory: 'internal',
        internal: true,
        note: out ? '归还借贷本金' : '借入本金',
        missingAmount: amount === 0,
      };
    },
  },

  // ── 赛车上场（车暂存，退赛回补）：官方 8700 enlist=itemsOut / 8701 unenlist=itemsIn，成对整轮净额 0 ──
  {
    id: 'racing-car', label: '赛车出场 / 退场（车暂存，成对回补）',
    test: (t) => t === 'Racing enlist car' || t === 'Racing unenlist car',
    build: (e) => {
      const car = num(d(e).car);
      if (!car) return null;
      const out = e.details.title === 'Racing enlist car';
      return {
        posts: [itemPost(out ? 'out' : 'in', car, 1, 'hold')],
        note: out ? '车暂时进赛车列表，退赛回补' : '车退回车库',
      };
    },
  },

  // ── 复活节捡蛋：白捡一个蛋（物品流入） ──
  {
    id: 'easter-egg', label: '复活节捡蛋（物品流入）',
    test: (t) => t === 'Easter egg hunt pickup egg',
    build: (e) => {
      const egg = num(d(e).egg);
      return egg ? { posts: [itemPost('in', egg, 1, 'gift')] } : null;
    },
  },

  // ── 赌场高低：提现底池（官方 8314 full / 8315 half = moneyIn，金额在 pot） ──
  // 同族的 win / draw / lose 官方标记 0（pot 只是底池快照、不是到手的钱，同理 Bail receive 的 cost），
  // 由 catalog 兜底层忽略；真正的现金进出只有 start（下注）+ 这里（提现）。
  {
    id: 'casino-hl-cash', label: '赌场高低：提现底池',
    test: (t) => t === 'Casino high-low cash in full' || t === 'Casino high-low cash in half',
    build: (e) => {
      const pot = num(d(e).pot);
      return { posts: [cash('in', pot)], cashCategory: 'casino_win', missingAmount: pot === 0 };
    },
  },

];
