// 经济收益模块 · 资产账户（纯函数，Node 可测，禁 DOM/chrome）
// 口径（2026-12-03 按官方 v2 实测字段定稿）：
//   资产 = `/user/networth` 的 money + items + assets + points，四项之和就是 networth.total；
//   公司资金 / 帮派资金来自 `/user/money`，是公司 / 帮派账上的钱，不属于个人净资产，单列一栏。
// 字段只按官方给的名字读，缺字段按 0 处理（不在前端猜补），多出来的字段不展示。

import { fmtShort } from '../utils/format';

/** 一行账户 */
export interface AccountRow {
  key: string;
  label: string;
  /** 计入净资产的口径金额（点数已按官方估值折成钱） */
  value: number;
  /** 悬停补充说明：利率、到期日、点数用量等 */
  hint?: string;
}

export interface AccountGroup {
  key: string;
  label: string;
  /** 这一组是否计入净资产（外部账户组为 false） */
  counted: boolean;
  rows: AccountRow[];
}

export interface AccountLedger {
  /** 官方 networth.total；没有快照时为 null——不自己求和，符号语义（loans / unpaid_fees）不猜 */
  total: number | null;
  groups: AccountGroup[];
  /** 快照日期 YYYY-MM-DD */
  date: string | null;
}

const num = (v: unknown): number => {
  const n = Number(v);
  return Number.isFinite(n) ? n : 0;
};

const obj = (v: unknown): Record<string, unknown> | null =>
  v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : null;

/** 快照里存的是整包响应（`{ money: {...} }` / `{ networth: {...} }`），也兼容只存了内层对象的老数据 */
function unwrap(raw: unknown, key: string): Record<string, unknown> | null {
  const root = obj(raw);
  if (!root) return null;
  const inner = obj(root[key]);
  return inner ?? root;
}

const pad = (n: number): string => String(n).padStart(2, '0');

/** epoch 秒 → `YYYY-MM-DD`（UTC，和账本的日期口径一致） */
function utcDate(ts: number): string {
  const d = new Date(ts * 1000);
  return `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())}`;
}

/** 银行定存那行：金额取官方口径，利率 / 利息 / 到期日放 hint */
function bankRow(cityBank: Record<string, unknown>): AccountRow {
  const profit = num(cityBank.profit);
  const rate = num(cityBank.interest_rate);
  const until = num(cityBank.until);
  const bits: string[] = ['存进城市银行的定期，抢不走也不用随身带；到期才拿满利息'];
  if (rate) bits.push(`利率 ${rate}%`);
  if (profit) bits.push(`到期利息 ${fmtShort(profit)}（官方净资产未计）`);
  if (until) bits.push(`${utcDate(until)} 到期`);
  return {
    key: 'city_bank',
    label: 'Torn 银行定存',
    value: num(cityBank.amount),
    hint: bits.join(' · '),
  };
}

/**
 * 把一份每日快照的 money / networth 摊成「资产账户」卡要的账户清单。
 * 两组都为空（没快照）时返回 null，由调用方决定空态文案。
 */
export function buildAccounts(
  moneyRaw: unknown,
  networthRaw: unknown,
  date: string | null = null,
): AccountLedger | null {
  const money = unwrap(moneyRaw, 'money');
  const nw = unwrap(networthRaw, 'networth');
  if (!money && !nw) return null;

  const cashPools = obj(nw?.money);
  const holdings = obj(nw?.items);
  const assets = obj(nw?.assets);
  const cityBank = obj(money?.city_bank);
  const faction = obj(money?.faction);

  const pointsQty = num(money?.points);
  const bank = cityBank ? bankRow(cityBank) : null;

  const cashRows: AccountRow[] = [
    {
      key: 'wallet',
      label: '现金',
      value: num(cashPools?.wallet ?? money?.wallet),
      hint: '钱包里的现金：买东西、下注、交易都直接从这里扣，也是被抢钱时唯一会掉的钱包',
    },
    {
      key: 'vault',
      label: '房产保险箱',
      value: num(cashPools?.vault ?? money?.vault),
      hint: '自己名下房产里的保险箱现金（Money in your property vault）：抢不到、不用等存期，但只有自己的房子才有；换房前记得取出来',
    },
    ...(bank ? [bank] : []),
    {
      key: 'cayman_bank',
      label: '开曼银行',
      value: num(cashPools?.cayman_bank ?? money?.cayman_bank),
      hint: '开曼群岛的海外账户：抢不到，人在国外也能存取，没有定存期限',
    },
    {
      key: 'piggy_bank',
      label: '存钱罐',
      value: num(cashPools?.piggy_bank),
      hint: '新手期任务商店的存钱罐道具（Money you have put in your piggy bank）：塞进的现金只能砸罐取出，一个号一辈子一个，砸开就没了——当强制储蓄看',
    },
    {
      key: 'points',
      label: '点数',
      value: num(nw?.points),
      hint: `手里持有的点数（不是现金，按当前市价折成钱）：能交易、能换能量 refill、能买东西${pointsQty ? `；当前 ${pointsQty} 点` : ''}`,
    },
    {
      key: 'pending',
      label: '交易中现金',
      value: num(cashPools?.pending),
      hint: '挂在玩家交易里、对方还没接受的那部分现金（Money put in trades）：成交或取消后回钱包，中途既不在钱包里也不在市场',
    },
    {
      key: 'bookie',
      label: '博彩未结',
      value: num(cashPools?.bookie),
      hint: '赌场（Casino）里 Bookie 页押的真实体育赛事：下注用现金，赢的钱 / 退款会留在 Bookie 里，要回 Casino 的 Bookie 页手动提取才进钱包',
    },
    {
      key: 'loans',
      label: '贷款未还',
      value: num(cashPools?.loans),
      hint: 'Torn 借贷系统里还没还完的余额（日志有 Loan increase / decrease / fees pay）：这是你欠的钱，不是借出去的钱；贷款还会推高房产维护费',
    },
    {
      key: 'unpaid_fees',
      label: '欠缴房租',
      value: num(cashPools?.unpaid_fees),
      hint: '欠缴的房租（Unpaid property rent）：只有自有或租住的房才会出现，拖着不缴会影响租约',
    },
  ];

  const holdingRows: AccountRow[] = [
    {
      key: 'inventory',
      label: '库存物品',
      value: num(holdings?.inventory),
      hint: '仓库里所有物品的官方估值：能卖、能用的都在这里，按官方行情折算不算现金',
    },
    {
      key: 'display_case',
      label: '展示柜',
      value: num(holdings?.display_case),
      hint: '摆在自己展示柜里给人看的物品估值：仍算你的，但展示期间不能直接卖',
    },
    {
      key: 'bazaar',
      label: '集市挂单',
      value: num(holdings?.bazaar),
      hint: '挂在自家集市（bazaar）上待售的物品估值：卖掉变现金，撤下回库存',
    },
    {
      key: 'item_market',
      label: '市场挂单',
      value: num(holdings?.item_market),
      hint: '挂在物品市场（item market）上待售的物品估值：成交后钱进钱包，上架要付手续费',
    },
    {
      key: 'trades',
      label: '交易中物品',
      value: num(holdings?.trades),
      hint: '放在玩家交易里还没成交的物品估值，和上面「交易中现金」是同一笔交易的两半',
    },
    {
      key: 'auction_house',
      label: '拍卖行',
      value: num(holdings?.auction_house),
      hint: '挂到拍卖行的物品加上你的出价：拍卖结算后，成交的变钱、没中标的退回',
    },
    {
      key: 'enlisted_cars',
      label: '赛车报名车辆',
      value: num(holdings?.enlisted_cars),
      hint: '报名到赛道上比赛的车（Racing enlist cars）：比赛期间不能卖、不能改装',
    },
    {
      key: 'property',
      label: '房产',
      value: num(assets?.property),
      hint: '自有房产的官方估值（不算租别人的房）；房租与维护在下面的经常性覆盖卡里算',
    },
    {
      key: 'stock_market',
      label: '股票',
      value: num(assets?.stock_market),
      hint: '股票持仓按当前股价算的市值；每只股的分红进度与月回报在经常性覆盖卡里看',
    },
    {
      key: 'company_value',
      label: '公司估值',
      value: num(assets?.company),
      hint: '你公司本身的官方估值（assets.company），和「公司资金」不是一回事：那个是公司账上的现金',
    },
  ];

  const factionMoney = num(faction?.money);
  const externalRows: AccountRow[] = [
    {
      key: 'company_funds',
      label: '公司资金',
      value: num(money?.company),
      hint: '公司账上的现金（money.company）：老板 / 代持时你能支配，但不是你的个人净资产，所以单列不计入',
    },
    {
      key: 'faction_funds',
      label: '帮派资金',
      value: factionMoney,
      hint: factionMoney < 0
        ? '帮派账上的钱，当前是负数 = 帮派欠款（帮派借的钱，与个人无关），不计入你的净资产'
        : '帮派账上的钱（帮派资金余额）：不是你的钱，不计入你的净资产',
    },
  ];

  const groups: AccountGroup[] = [
    { key: 'cash', label: '现金与存款', counted: true, rows: cashRows },
    { key: 'holdings', label: '物品与投资', counted: true, rows: holdingRows },
    { key: 'external', label: '外部账户 · 不计入净资产', counted: false, rows: externalRows },
  ];

  const total = nw ? num(nw.total) : 0;
  return { total: total || null, groups, date };
}
