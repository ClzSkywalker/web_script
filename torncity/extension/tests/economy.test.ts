import { describe, expect, it } from 'vitest';
import { buildReport, loanInterestForRange, monthlyProrated } from '../lib/economy/aggregate';
import { addCoverage, coverageGaps, coverageRatio, createSerialQueue, normalizeCoverage } from '../lib/economy/coverage';
import { fetchedSegment } from '../lib/economy/collect';
import { staleManualKeys } from '../lib/economy/manual';
import { cashEventDetails, collapseDetails, itemEventDetails, parseLogEntry, parseLogEntries, summarizeData } from '../lib/economy/parse';
import { loadItemMeta, unitPriceOf } from '../lib/economy/items';
import { catalogItemName, catalogItemSellPrice } from '../lib/catalog/store';
import type { ItemQuote, RawLogEntry } from '../lib/economy/types';
import { must } from './must';

let seq = 0;
function log(title: string, data: Record<string, unknown>, category = 'Test', typeId = 0): RawLogEntry {
  seq += 1;
  return { id: 'L' + seq, timestamp: 1_700_000_000 + seq, details: { id: typeId, title, category }, data };
}

const quotes = (prices: Record<number, number | null>): Map<number, ItemQuote> => {
  const m = new Map<number, ItemQuote>();
  for (const [id, price] of Object.entries(prices)) {
    const itemId = Number(id);
    m.set(itemId, { itemId, name: 'item' + itemId, official: price, market: price, unitPrice: price });
  }
  return m;
};

describe('日志解析', () => {
  it('Bazaar sell：现金流入 + 物品流出（卖出按同价抵扣）', () => {
    const r = parseLogEntry(log('Bazaar sell', { buyer: 1, items: [{ id: 94, uid: 0, qty: 2 }], cost_each: 50, cost_total: 100 }), { pointsPrice: null });
    expect(r.event?.cashCategory).toBe('bazaar_sell');
    const posts = must(r.event).posts;
    expect(posts.find((p) => p.kind === 'cash')).toMatchObject({ dir: 'in', amount: 100 });
    const item = must(posts.find((p) => p.kind === 'item'));
    expect(item).toMatchObject({ dir: 'out', itemId: 94, qty: 2, reason: 'sale' });
  });

  it('Item use xanax：单次消耗 qty=1', () => {
    const r = parseLogEntry(log('Item use xanax', { item: 206, faction: 1 }, 'Drugs'), { pointsPrice: null });
    expect(must(r.event).posts[0]).toMatchObject({ kind: 'item', dir: 'out', itemId: 206, qty: 1, reason: 'consume' });
  });

  it('开箱类使用：消耗 1 个包 + 得到 quantity 个产物（Drug Pack → 10 Xanax）', () => {
    const r = parseLogEntry(log('Item use drug pack', { item: 370, item2: 206, quantity: 10 }, 'Item use'), { pointsPrice: null });
    const posts = must(r.event).posts;
    expect(posts).toHaveLength(2);
    expect(posts[0]).toMatchObject({ kind: 'item', dir: 'out', itemId: 370, qty: 1, reason: 'consume' });
    expect(posts[1]).toMatchObject({ kind: 'item', dir: 'in', itemId: 206, qty: 10 });
  });

  it('普通物品使用：无 item2 时按 quantity 消耗（缺省 1）', () => {
    const r = parseLogEntry(log('Item use alcohol', { item: 180, nerve_increased: 2 }, 'Item use'), { pointsPrice: null });
    expect(must(r.event).posts).toHaveLength(1);
    expect(must(r.event).posts[0]).toMatchObject({ dir: 'out', itemId: 180, qty: 1 });
  });

  it('Stock buy：股票名替代 id，amount 是股数不是金额，worth 才是钱', () => {
    expect(summarizeData({ stock: 18, amount: 1_000_000, worth: 642_820_000, price: '642.82' }))
      .toBe('股票 Performance Ribaldry · 股数 1,000,000 · 总额 $642.82m · 价格 $643');
  });

  it('Stock special item：分红发物 = 物品流入', () => {
    // 实测 payload：item 是「物品 id → 数量」字典
    const r = parseLogEntry(log('Stock special item', { stock: 12, item: { 935: 1 } }, 'Stocks'), { pointsPrice: null });
    expect(must(r.event).posts[0]).toMatchObject({ kind: 'item', dir: 'in', itemId: 935, qty: 1 });
  });

  it('Item abroad buy：现金流出 + 物品流入', () => {
    const r = parseLogEntry(log('Item abroad buy', { item: 1485, quantity: 27, cost_each: 21639, cost_total: 584253, area: 3 }, 'Travel'), { pointsPrice: null });
    expect(must(r.event).cashCategory).toBe('abroad_buy');
    expect(must(r.event).posts).toHaveLength(2);
    expect(must(r.event).posts[0]).toMatchObject({ kind: 'item', dir: 'in', qty: 27 });
    expect(must(r.event).posts[1]).toMatchObject({ kind: 'cash', dir: 'out', amount: 584253 });
  });

  it('点数消费（refill）：消耗的是点数这个「物品」，不再是现金支出', () => {
    const r = parseLogEntry(log('Points energy refill use', { points_used: 250 }, 'Refills'), { pointsPrice: 40000 });
    expect(must(r.event).posts).toHaveLength(1);
    expect(must(r.event).posts[0]).toMatchObject({ kind: 'item', dir: 'out', itemId: -1, qty: 250, reason: 'consume' });
  });

  it('买点数 = 买物品：钱出 + 点数入，买入当期净 0；后续消费才计支出', () => {
    const buy = log('Points market buy', { quantity: 10, cost_each: 100_000, cost_total: 1_000_000 }, 'Points market');
    const use = log('Points energy refill use', { points_used: 10 }, 'Refills');
    const r = buildReport({
      from: 0, to: 2_000_000_000, entries: [buy, use], quotes: new Map(), pointsPrice: 100_000,
    });
    expect(r.cashOut).toBe(1_000_000);        // 买点数花了 1m
    expect(r.itemIn).toBe(1_000_000);         // 点数入库等额 → 净 0
    expect(r.itemConsume).toBe(1_000_000);    // 用掉 10 点 = 1m 消费
    const pts = must(r.itemRows.find((x) => x.itemId === -1));
    expect(pts.qtyIn).toBe(10);
    expect(pts.qtyConsume).toBe(10);
  });

  it('帮派 / 公司资金往来属于内部转移，不进收入也不计支出', () => {
    const dep = log('Faction deposit money', { money_deposited: 500_000_000 }, 'Faction');
    const wd = log('Company withdraw', { money: 200_000_000 }, 'Company');
    const r = buildReport({ from: 0, to: 2_000_000_000, entries: [dep, wd], quotes: new Map(), pointsPrice: null });
    expect(r.cashIn).toBe(0);
    expect(r.cashOut).toBe(0);
    expect(r.net).toBe(0);
    expect(r.cashRows).toEqual([]);          // 内部往来不进现金账，也不单独统计
  });

  it('转给老板的钱算分成结算（内部），转给别人仍算支出', () => {
    const toOwner = log('Money send', { receiver: 111, money: 50_000_000 }, 'Money sending');
    const toFriend = log('Money send', { receiver: 222, money: 10_000_000 }, 'Money sending');
    const r = buildReport({
      from: 0, to: 2_000_000_000, entries: [toOwner, toFriend], quotes: new Map(),
      pointsPrice: null, principalXids: [111],
    });
    expect(r.cashOut).toBe(10_000_000);                          // 转给别人的照常算支出
    expect(r.cashRows.find((x) => x.category === 'transfer_out')?.amount).toBe(10_000_000);
  });

  it('训练 / 行程等属于已知忽略，不进未识别池', () => {
    expect(parseLogEntry(log('Gym train speed', { trains: 1 }, 'Gym'), { pointsPrice: null })).toEqual({ event: null, ignored: true });
    expect(parseLogEntry(log('Travel depart', { destination: 1 }, 'Travel'), { pointsPrice: null }).ignored).toBe(true);
  });

  it('明细 data 摘要用中文字段名、物品名、地点名与紧凑金额', () => {
    // 物品 1485 = Shark Fin、area 3 = Hawaii（海外目的地下标，实测反推；不走 API）
    expect(summarizeData({ item: 1485, quantity: 27, cost_each: 21639, cost_total: 584253, area: 3 }))
      .toBe('物品 Shark Fin · 数量 27 · 单价 $21.6k · 总额 $584.3k · 地点 Hawaii');
    expect(summarizeData({ item: 206, faction: 0 })).toBe('物品 Xanax');   // faction=0 无信息量，丢掉
    // 城市商店 id（100~113）走商店名；查不到的物品 id 退回 #id 而不是吞掉
    expect(summarizeData({ item: 99999, area: 103 })).toBe("物品 #99999 · 地点 Bits 'n' Bobs");
  });

  it('物品数组渲染成「名称 ×数量」，HTML 与无信息量字段丢掉', () => {
    expect(summarizeData({ items: [{ id: 814, uid: 0, qty: 1 }, { id: 367, uid: 12, qty: 3 }] }))
      .toMatch(/^物品 .+ ×1、.+ ×3$/);
    // 攻击日志：对手 id 走 #id，`log` 的 HTML 链接整条丢掉
    const mug = summarizeData({
      defender: 2170171, anonymous: 0, energy_used: 25, money_mugged: 0,
      attackers: 1, log: '<a href = "/page.php?sid=attackLog&ID=x" target = "_self">view</a>',
    });
    expect(mug).toBe('对手 #2170171 · 消耗能量 25 · 抢到金额 $0 · 攻击人数 1');
    // 匿名挨打时 attacker 是 0，不该显示「对手 #0」；craps 的逐注数组求和成金额
    expect(summarizeData({ attacker: 0, anonymous: 1, money_mugged: 208600, hospital_time_increased: 2349 }))
      .toBe('匿名 1 · 抢到金额 $208.6k · 住院时间 39m');
    expect(summarizeData({ roll: '6,1', winnings: [{ dontPass_13: 20000 }] }))
      .toBe('点数 6,1 · 彩金 $20.0k');
  });

  it('未知标题进未识别池', () => {
    const r = parseLogEntries([log('Some brand new event', { money: 5 })], { pointsPrice: null });
    expect(r.events).toHaveLength(0);
    expect(r.unknown).toHaveLength(1);
  });
});

describe('区间报表', () => {
  const base = { from: 0, to: 2_000_000_000 };

  it('分红发物之后再卖出，不会把同一物品算两次', () => {
    const dividend = log('Stock special item', { stock: 5, item: { 900: 1 } }, 'Stocks');
    const sell = log('Bazaar sell', { items: [{ id: 900, qty: 1 }], cost_total: 100_000 }, 'Bazaars');
    const r = buildReport({ ...base, entries: [dividend, sell], quotes: quotes({ 900: 100_000 }), pointsPrice: null });
    expect(r.itemIn).toBe(100_000);       // 分红发来的 1 件按市值入账
    expect(r.cashIn).toBe(100_000);       // 卖出现金
    expect(r.itemTransfer).toBe(100_000); // 卖出同时按市值扣物品流出
    expect(r.net).toBe(100_000);          // 净收益 = 分红那一次，卖出不再重复算
  });

  it('买入物品的现金流出与物品流入互相抵消，净收益为 0', () => {
    const buy = log('Item shop buy', { item: 206, quantity: 2, cost_total: 100_000 }, 'Shops');
    const r = buildReport({ ...base, entries: [buy], quotes: quotes({ 206: 50_000 }), pointsPrice: null });
    expect(r.cashOut).toBe(100_000);
    expect(r.itemIn).toBe(100_000);
    expect(r.net).toBe(0);
    expect(r.consumed).toBe(0);           // 买入不是消费
  });

  it('买得比市价便宜，差价就是这期的收益（物品一侧只用市值）', () => {
    // 实测样本：海外买入 Turtle Shell 实付 584,253，市场估值 66k/件 → 27 件市值 1.78m
    const buy = log('Item abroad buy', { item: 1485, quantity: 27, cost_each: 21_639, cost_total: 584_253 }, 'Shops');
    const r = buildReport({ ...base, entries: [buy], quotes: quotes({ 1485: 66_000 }), pointsPrice: null });
    expect(r.cashOut).toBe(584_253);
    expect(r.itemIn).toBe(1_782_000);              // 流入按市值
    expect(r.itemNet).toBe(1_782_000);             // 全在包里 → 未落袋
    expect(r.net).toBe(1_782_000 - 584_253);       // 差价体现为收益
    const row = must(r.itemRows.find((x) => x.itemId === 1485));
    expect(row.costPaid).toBe(584_253);            // 实付仍记下来，供界面显示「买得多便宜」
  });

  it('消耗只记一次支出；卖出价高于估值时差额即交易盈亏', () => {
    const use = log('Item use xanax', { item: 206 });
    const sellHigh = log('Bazaar sell', { items: [{ id: 900, qty: 1 }], cost_total: 120_000 });
    const r = buildReport({ ...base, entries: [use, sellHigh], quotes: quotes({ 206: 50_000, 900: 100_000 }), pointsPrice: null });
    expect(r.itemConsume).toBe(50_000);
    expect(r.net).toBe(120_000 - 100_000 - 50_000);
  });

  it('买一次用一次：净影响只算买的那一次，不再叠加消耗', () => {
    // 实测样本：Feathery Hotel Coupon 摆摊买入 14.25m / 14.20m，用掉时估价 15.00m
    const buy1 = log('Bazaar buy', { seller: 2342286, items: [{ id: 367, uid: '', qty: 1 }], cost_each: 14_250_000, cost_total: 14_250_000 }, 'Bazaars');
    const buy2 = log('Bazaar buy', { seller: 4224264, items: [{ id: 367, uid: '', qty: 1 }], cost_each: 14_200_000, cost_total: 14_200_000 }, 'Bazaars');
    const use1 = log('Item use feathery hotel coupon', { item: 367, energy_increased: 145, happy_increased: 500 }, 'Item use');
    const use2 = log('Item use feathery hotel coupon', { item: 367, energy_increased: 145, happy_increased: 500 }, 'Item use');
    const r = buildReport({ ...base, entries: [buy1, buy2, use1, use2], quotes: quotes({ 367: 15_000_000 }), pointsPrice: null });
    const row = must(r.itemRows.find((x) => x.itemId === 367));
    expect(row).toMatchObject({ qtyIn: 2, qtyConsume: 2, costPaid: 28_450_000 });
    expect(row.valueIn).toBe(30_000_000);           // 流入按市值
    expect(row.valueConsume).toBe(30_000_000);      // 消耗按同一把尺子
    expect(row.net).toBe(0);                        // 这一项的存货变动为 0（进来又出去）
    expect(r.net).toBe(-28_450_000);                // 头部净收益 = 实际掏的钱，不是 28.45 + 30
  });

  it('占比按同方向总额算：只买入 / 只收到的物品也有占比', () => {
    const buyA = log('Item abroad buy', { item: 900, quantity: 10, cost_total: 1_000 }, 'Shops');
    const buyB = log('Item abroad buy', { item: 367, quantity: 1, cost_total: 30_000 }, 'Shops');
    const useB = log('Item use feathery hotel coupon', { item: 367 }, 'Item use');
    const r = buildReport({ ...base, entries: [buyA, buyB, useB], quotes: quotes({ 900: 1_000, 367: 30_000 }), pointsPrice: null });
    // 900 只有流入：算进「流入」总额（10k + 30k）里的 25%，不再是旧口径的 0%
    expect(must(r.itemRows.find((x) => x.itemId === 900)).share).toBeCloseTo(0.25, 6);
    // 367 有消耗：算进「消耗 + 卖出」总额（30k）里的 100%
    expect(must(r.itemRows.find((x) => x.itemId === 367)).share).toBe(1);
  });

  it('买入再卖出：净影响是两者的现金差', () => {
    const buy = log('Bazaar buy', { items: [{ id: 900, uid: '', qty: 10 }], cost_each: 65_000, cost_total: 650_000 }, 'Bazaars');
    const sell = log('Bazaar sell', { items: [{ id: 900, qty: 10 }], cost_total: 980_000 }, 'Bazaars');
    const r = buildReport({ ...base, entries: [buy, sell], quotes: quotes({ 900: 98_000 }), pointsPrice: null });
    const row = must(r.itemRows.find((x) => x.itemId === 900));
    expect(row.valueSale).toBe(980_000);            // 卖出列按市值（实收见现金账）
    expect(row.net).toBe(0);                        // 存货进来又出去
    expect(r.net).toBe(330_000);                    // 头部：实收 980k − 实付 650k
  });

  it('买 10 件花 1,000、卖 20 件得 20,000：净收益 9,000（口径 B）', () => {
    const buy = log('Item abroad buy', { item: 900, quantity: 10, cost_total: 1_000 }, 'Shops');
    const out = log('Trade items outgoing', { items: [{ id: 900, qty: 20 }] }, 'Trades');
    const cash = log('Trade money incoming', { money: 20_000 }, 'Trades');
    const r = buildReport({ ...base, entries: [buy, out, cash], quotes: quotes({ 900: 1_000 }), pointsPrice: null });
    const row = must(r.itemRows.find((x) => x.itemId === 900));
    expect(row.valueIn).toBe(10_000);      // 10 件 × 市值 1,000
    expect(row.valueSale).toBe(20_000);    // 20 件 × 市值 1,000（不看实收）
    expect(row.net).toBe(-10_000);         // 这一项存货净减 1 万（卖了 20 只补回 10）
    expect(r.itemIn).toBe(10_000);
    expect(r.itemTransfer).toBe(20_000);
    // 现金 +20,000 −1,000，存货 −10,000 → 净收益 9,000，钱和货加起来对得上
    expect(r.net).toBe(9_000);
  });

  it('动用旧存货才按估值计成本；白得又用掉算 0', () => {
    const useOld = log('Item use xanax', { item: 206 });
    const found = log('City item find', { item: 56 }, 'City finds', 7011);
    const useFound = log('Item use xanax', { item: 56 });
    const r = buildReport({ ...base, entries: [useOld, found, useFound], quotes: quotes({ 206: 50_000, 56: 5_000 }), pointsPrice: null });
    expect(must(r.itemRows.find((x) => x.itemId === 206)).net).toBe(-50_000);   // 旧存货：按估值记消耗
    expect(must(r.itemRows.find((x) => x.itemId === 56)).net).toBe(0);          // 白得一件又用掉
  });

  it('从帮派金库取回的钱进内部往来，不计收入', () => {
    const give = log('Faction give money receive', { sender: 2807246, faction: 9356, money_given: 14_300_000 }, 'Faction', 6736);
    const profit = log('Faction money balance change receive', { user: 1, faction: 9356, balance_before: 0, balance_after: 120_612_574 }, 'Faction', 6738);
    const r = buildReport({ ...base, entries: [give, profit], quotes: new Map(), pointsPrice: null });
    expect(r.cashIn).toBe(120_612_574);       // 取回的 14.3m 不进收入
    expect(r.net).toBe(120_612_574);
  });

  it('帮派发的物品只记备忘：不进收入，也不进我的库存变动', () => {
    const give = log('Faction give item receive', { sender: 111, items: [{ id: 206, qty: 10 }] }, 'Faction');
    const r = buildReport({ ...base, entries: [give], quotes: quotes({ 206: 50_000 }), pointsPrice: null });
    expect(r.itemIn).toBe(0);
    expect(r.net).toBe(0);
    expect(r.itemRows.some((x) => x.itemId === 206)).toBe(false);
    expect(r.memoRows.find((m) => m.itemId === 206)).toMatchObject({ qtyIn: 10, qtyOut: 0 });
  });

  it('帮派物资被用掉：记进备忘数量，不计消耗也不进库存变动', () => {
    const use = log('Item use xanax', { item: 206 });
    const r = buildReport({
      ...base, entries: [use], quotes: quotes({ 206: 50_000 }), pointsPrice: null,
      memoOverrides: { [use.id]: 'faction' },
    });
    expect(r.itemConsume).toBe(0);
    expect(r.itemNet).toBe(0);
    expect(r.itemRows).toHaveLength(0);
    expect(r.memoRows[0]).toMatchObject({ itemId: 206, qtyOut: 1, valueUsed: 50_000 });
  });

  it('股票买入：进物品账（现金 ↔ 股票），净收益不虚减', () => {
    const buy = log('Stock buy', { stock: 18, amount: 1_000_000, worth: 642_820_000, price: '642.82' }, 'Stocks');
    const r = buildReport({ ...base, entries: [buy], quotes: new Map(), pointsPrice: null });
    expect(r.unknownCount).toBe(0);
    expect(r.cashOut).toBe(642_820_000);
    expect(r.itemIn).toBe(642_820_000);            // 股票也是资产，等额进物品账
    expect(r.net).toBe(0);
    const row = must(r.itemRows.find((x) => x.name === 'Performance Ribaldry'));
    expect(row).toMatchObject({ qtyIn: 1_000_000, valueIn: 642_820_000, unitPrice: 642.82 });
  });

  it('股票卖出：现金进账 + 股票流出，两边等额', () => {
    const sell = log('Stock sell', { stock: 18, amount: 1_000_000, worth: 900_000_000, price: '900' }, 'Stocks');
    const r = buildReport({ ...base, entries: [sell], quotes: new Map(), pointsPrice: null });
    expect(r.cashIn).toBe(900_000_000);
    expect(r.itemTransfer).toBe(900_000_000);
    expect(r.net).toBe(0);
  });

  it('区间外的事件不计入', () => {
    const old = { ...log('Item use xanax', { item: 206 }), timestamp: 10 };
    const r = buildReport({ ...base, from: 1000, to: 2_000_000_000, entries: [old], quotes: quotes({ 206: 50_000 }), pointsPrice: null });
    expect(r.net).toBe(0);
    expect(r.entryCount).toBe(0);
  });

  it('贷款利息按月利率摊到区间天数', () => {
    const m = { id: 'm1', type: 'loan' as const, label: '借款', principal: 3_000_000_000, rate: 0.03 };
    const interest = loanInterestForRange(m, 0, 30 * 86400);
    expect(Math.round(interest)).toBe(90_000_000);
  });

  it('报表只认日志：手动月薪 / 贷款利息不再进现金科目（改由「经常性覆盖」承载）', () => {
    const m = { id: 'm2', type: 'salary' as const, label: '月薪', monthlyAmount: 300_000_000, startDate: '2023-11-14' };
    const loan = { id: 'm3', type: 'loan' as const, label: '借款', principal: 3_000_000_000, rate: 0.03 };
    const r = buildReport({ ...base, entries: [], quotes: new Map(), pointsPrice: null });
    expect(r.cashIn).toBe(0);
    expect(r.cashOut).toBe(0);
    expect(r.cashRows.find((x) => x.category === 'labor')).toBeUndefined();
    expect(r.cashRows.find((x) => x.category === 'loan_interest')).toBeUndefined();
    // 纯函数还在（「经常性覆盖」用它算固定利息）
    expect(Math.round(loanInterestForRange(loan, 0, 30 * 86400))).toBe(90_000_000);
    expect(monthlyProrated({ ...m, startDate: undefined }, 0, 30 * 86400)).toBe(300_000_000);
  });

  it('公司利润按份额确认为收入；提取/存入本身是内部转移', () => {
    const withdraw = log('Company withdraw', { money: 100_000_000 }, 'Company');
    const r = buildReport({
      from: 0, to: 2_000_000_000, entries: [withdraw], quotes: new Map(), pointsPrice: null,
      companyIncome: 50_000_000,     // 代持 50% 时由调用方把利润 × 比例算好传进来
    });
    expect(r.cashIn).toBe(50_000_000);          // 只有分成是收入
    expect(r.cashRows.find((x) => x.category === 'company_profit')?.amount).toBe(50_000_000);
    expect(r.cashRows.find((x) => x.category === 'company_withdraw')).toBeUndefined();   // 取出 100m 只是换口袋
  });

  it('帮派物资用掉不记支出，只进表外备忘（折算市值不算损益）', () => {
    const use = log('Item use blood bag', { item: 739, faction: 0, life_increased: 1316 }, 'Item use');
    const r = buildReport({
      ...base, entries: [use], quotes: quotes({ 739: 1_300_000 }), pointsPrice: null,
      memoOverrides: { [use.id]: 'faction' },
    });
    expect(r.itemConsume).toBe(0);         // 不是我的钱，不计支出
    expect(r.net).toBe(0);                 // 也不虚增盈亏
    expect(r.memoRows).toHaveLength(1);
    expect(r.memoRows[0]).toMatchObject({ itemId: 739, qtyOut: 1, valueUsed: 1_300_000 });
    expect(r.memoValue).toBe(1_300_000);   // 免支金额仅供参考
    expect(r.itemRows).toHaveLength(0);    // 不占物品账的行
  });

  it('同一物品一半自己的、一半帮派的：逐笔改判分得清', () => {
    const mine = log('Item use blood bag', { item: 739, faction: 0 }, 'Item use');
    const theirs = log('Item use blood bag', { item: 739, faction: 0 }, 'Item use');
    // 第二笔点成帮派物资，第一笔保持默认（自己的）
    const r = buildReport({
      ...base, entries: [mine, theirs], quotes: quotes({ 739: 1_000_000 }), pointsPrice: null,
      memoOverrides: { [theirs.id]: 'faction' },
    });
    expect(r.itemConsume).toBe(1_000_000);   // 只有我那一袋算支出
    expect(r.memoRows[0]).toMatchObject({ itemId: 739, qtyOut: 1, valueUsed: 1_000_000 });
    expect(r.itemRows[0]).toMatchObject({ itemId: 739, qtyConsume: 1 });
  });

  it('未整类声明时，单笔也能改判成帮派物资', () => {
    const use = log('Item use blood bag', { item: 739, faction: 0 }, 'Item use');
    const r = buildReport({
      ...base, entries: [use], quotes: quotes({ 739: 1_000_000 }), pointsPrice: null,
      memoOverrides: { [use.id]: 'faction' },
    });
    expect(r.itemConsume).toBe(0);
    expect(r.memoRows[0]).toMatchObject({ itemId: 739, qtyOut: 1 });
  });

  it('未声明为帮派物资时，同一笔使用仍按市场价计消耗', () => {
    const use = log('Item use blood bag', { item: 739, faction: 0 }, 'Item use');
    const r = buildReport({ ...base, entries: [use], quotes: quotes({ 739: 1_300_000 }), pointsPrice: null });
    expect(r.itemConsume).toBe(1_300_000);
    expect(r.memoRows).toHaveLength(0);
  });

  it('帮派借入 / 归还物品只记备忘数量，不算收入也不算支出', () => {
    // 实测 payload：item 是 [{id, qty}] 数组
    const borrow = log('Faction loan item retrieve receive', { item: [{ id: 220, qty: 94 }], quantity: 94, faction: 1 }, 'Faction');
    const giveBack = log('Faction loan item send', { item: [{ id: 220, qty: 94 }], quantity: 94, faction: 1 }, 'Faction');
    const r = buildReport({ ...base, entries: [borrow, giveBack], quotes: quotes({ 220: 1_000_000 }), pointsPrice: null });
    expect(r.itemIn).toBe(0);
    expect(r.itemTransfer).toBe(0);
    expect(r.net).toBe(0);
    expect(r.memoRows[0]).toMatchObject({ itemId: 220, qtyIn: 94, qtyOut: 94 });
  });

  it('director pay：老板和代持都算公司提取（内部），不重复计收入也不报缺金额', () => {
    const pay = log('Company director pay', { job_points: 7, working_stats_received: '50,50,50', company: 98594 }, 'Company');
    for (const companyMode of ['director', 'proxy'] as const) {
      const r = buildReport({ ...base, entries: [pay], quotes: new Map(), pointsPrice: null, companyMode });
      expect(r.cashIn).toBe(0);
      expect(r.cashRows).toEqual([]);
      expect(r.cashRows.find((x) => x.category === 'labor')).toBeFalsy();
    }
  });

  it('打工发薪：Job pay / Company employee pay 的金额取 data.pay，计入工资收入', () => {
    const jobPay = log('Job pay', { pay: 600, job: 'Law', job_points: 2, working_stats_received: '17,20,23' }, 'Job');
    const empPay = log('Company employee pay', { pay: 1_000_000, job_points: 7, company: 98594 }, 'Company');
    const r = buildReport({ ...base, entries: [jobPay, empPay], quotes: new Map(), pointsPrice: null, companyMode: 'director' });
    expect(r.cashIn).toBe(1_000_600);
    // 打工发薪与公司发薪是两个科目（v0.7.40 起按官方类型分）
    expect(r.cashRows.find((x) => x.category === 'job_pay')).toMatchObject({ count: 1, amount: 600, missing: false });
    expect(r.cashRows.find((x) => x.category === 'company_pay')).toMatchObject({ count: 1, amount: 1_000_000, missing: false });
  });

  it('关掉赌场后下注与赢回一起排除（不能只排支出，否则赢的钱成了凭空收入）', () => {
    const bet = log('Casino lottery bet', { lottery: 'Daily Dime', cost: 10_000 }, 'Casino');
    const win = log('Casino slots win', { bet_amount: 10_000, won_amount: 50_000 }, 'Casino');
    const on = buildReport({ ...base, entries: [bet, win], quotes: new Map(), pointsPrice: null });
    const off = buildReport({ ...base, entries: [bet, win], quotes: new Map(), pointsPrice: null, includeCasino: false });
    expect(on.cashOut).toBe(20_000);      // 彩票注 + 老虎机的注
    expect(on.cashIn).toBe(50_000);       // 老虎机彩金
    expect(on.net).toBe(30_000);
    expect(off.cashOut).toBe(0);
    expect(off.cashIn).toBe(0);
    expect(off.net).toBe(0);
  });

  it('打工特殊技能发物品（Job special gain item）：进物品账，不能被当状态变更忽略', () => {
    const gain = log('Job special gain item', {
      special_used: 'Steal small first aid kit (Medical)', job_points_used: 2, job_points: 2, item: 68, quantity: 1,
    }, 'Jobs');
    const r = buildReport({ ...base, entries: [gain], quotes: quotes({ 68: 12_000 }), pointsPrice: null });
    expect(r.unknownCount).toBe(0);
    expect(r.itemIn).toBe(12_000);
    expect(r.itemRows.find((x) => x.itemId === 68)).toMatchObject({ qtyIn: 1 });
  });

  it('股票分红发物品：item 是「物品 id → 数量」字典，要进物品账', () => {
    // 实测 2026-11-25 00:41 「You received 1x Erotic DVD from Performance Ribaldry」
    const div = log('Stock special item', { stock: 18, item: { 366: 1 } }, 'Stocks');
    const r = buildReport({ ...base, entries: [div], quotes: quotes({ 366: 900_000 }), pointsPrice: null });
    expect(r.unknownCount).toBe(0);
    expect(r.itemIn).toBe(900_000);
    expect(r.itemRows.find((x) => x.itemId === 366)).toMatchObject({ qtyIn: 1 });
  });

  it('帮派借入物品：item 是 [{id, qty}] 数组，进备忘而不是库存', () => {
    const loan = log('Faction loan item receive', { sender: 4013687, faction: 9356, item: [{ id: 242, qty: 50 }], quantity: 50 }, 'Faction');
    const r = buildReport({ ...base, entries: [loan], quotes: quotes({ 242: 8_000 }), pointsPrice: null });
    expect(r.unknownCount).toBe(0);
    expect(r.itemRows).toHaveLength(0);
    expect(r.memoRows[0]).toMatchObject({ itemId: 242, qtyIn: 50 });
  });

  it('海外买入的地点：area 按官方下标解析（3 = 夏威夷，不是加拿大）', () => {
    // 实测 {item:1486, quantity:27, cost_each:65576, cost_total:1770552, area:3} = 夏威夷的 Turtle Shell
    const buy = log('Item abroad buy', { item: 1486, quantity: 27, cost_each: 65_576, cost_total: 1_770_552, area: 3 }, 'Travel');
    const r = buildReport({ ...base, entries: [buy], quotes: quotes({ 1486: 98_000 }), pointsPrice: null });
    const detail = itemEventDetails([buy], 1486, { quotes: quotes({ 1486: 98_000 }), pointsPrice: null })[0];
    expect(r.itemRows.find((x) => x.itemId === 1486)).toMatchObject({ qtyIn: 27 });
    expect(detail.raw).toContain('Hawaii');
    expect(detail.raw).not.toContain('Canada');
  });
});

describe('物品估值（单价 = max(官方回收价, 市场最低挂单)）', () => {
  it('官方回收价与名字走 catalog：犯罪物品不再显示「无价」，且不依赖网络', async () => {
    const m = await loadItemMeta([731, 1094, 1255]);
    for (const id of [731, 1094, 1255]) {
      const row = m.get(id);
      if (!row) throw new Error(`物品 ${id} 缺失`);
      expect(row.name, `物品 ${id} 名字来自 catalog`).toBe(catalogItemName(id));
      expect(row.official, `物品 ${id} 官方价来自 catalog 回收价`).toBe(catalogItemSellPrice(id));
    }
  });

  it('单价 = max(官方回收价, 官方估值 Value)；只有一个就用那个', () => {
    expect(unitPriceOf(7_438, 6_744)).toBe(7_438);   // PCP：官方价高于 Value
    expect(unitPriceOf(825_000, 826_583)).toBe(826_583);
    expect(unitPriceOf(11_250, null)).toBe(11_250);
    expect(unitPriceOf(null, 6_744)).toBe(6_744);
    expect(unitPriceOf(null, null)).toBeNull();
  });

  it('官方回收价确实来自 catalog 快照，不是 API', () => {
    // 快照锚点（2026-12-08）：不再与官方接口自比自；上游 shops 改版导致全表空价时这里直接红
    expect(catalogItemSellPrice(731)).toBe(11_250);   // Empty Blood Bag
    expect(catalogItemSellPrice(1255)).toBe(800);     // Bone Saw
    expect(catalogItemName(731)).toBe('Empty Blood Bag');
    // Bottle of Moonshine：游戏内 Sell: N/A → 不得有回收价（旧扁平字段的幽灵价回归锁）
    expect(catalogItemSellPrice(984)).toBeNull();
  });
});

describe('日志覆盖区间', () => {
  it('重叠 / 相邻区间合并', () => {
    expect(normalizeCoverage([
      { from: 300, to: 400 }, { from: 100, to: 200 }, { from: 200, to: 300 },
    ])).toEqual([{ from: 100, to: 400, ts: 0 }].map((c) => ({ from: c.from, to: c.to, ts: undefined })));
  });

  it('缺口按新到旧切分', () => {
    const cov = [{ from: 100, to: 200 }, { from: 400, to: 500 }];
    expect(coverageGaps(cov, { from: 50, to: 600 })).toEqual([
      { from: 501, to: 600 },
      { from: 201, to: 399 },
      { from: 50, to: 99 },
    ]);
  });

  it('完全覆盖时没有缺口，覆盖率 100%', () => {
    const cov = addCoverage([], { from: 100, to: 600 });
    expect(coverageGaps(cov, { from: 200, to: 500 })).toEqual([]);
    expect(coverageRatio(cov, { from: 200, to: 500 })).toBe(1);
  });

  it('覆盖率反映缺口比例', () => {
    const cov = [{ from: 100, to: 300 }];
    const ratio = coverageRatio(cov, { from: 100, to: 500 });
    expect(ratio).toBeGreaterThan(0.4);
    expect(ratio).toBeLessThan(0.6);
  });
});

describe('官方日志索引兜底（classify）', () => {
  // 样本与类型 id 均来自 2026-11-30 实测 /v2/user/log（30 天、178 类、7995 条）
  it('抢钱两个方向：Attack mug 是收入，Attack mug receive 是支出', () => {
    const paid = parseLogEntry(log('Attack mug', { defender: 475603, money_mugged: 5128 }, 'Attacking', 8155), { pointsPrice: null });
    expect(paid.event?.cashCategory).toBe('mug');
    expect(must(paid.event).posts[0]).toMatchObject({ kind: 'cash', dir: 'in', amount: 5128 });

    const robbed = parseLogEntry(log('Attack mug receive', { attacker: 2808435, money_mugged: 165024, hospital_time_increased: 2280 }, 'Attacking', 8156), { pointsPrice: null });
    expect(robbed.event?.cashCategory).toBe('mugged');
    expect(must(robbed.event).posts[0]).toMatchObject({ kind: 'cash', dir: 'out', amount: 165024 });
  });

  it('官方索引标注的现金流入：赌场赢', () => {
    // 单条结算式赌局：注额记流出、彩金记流入，净额才是真实输赢
    const win = parseLogEntry(log('Casino slots win', { bet_amount: 10000, won_amount: 30000 }, 'Casino', 8300), { pointsPrice: null });
    expect(win.event?.cashCategory).toBe('casino_win');
    expect(must(win.event).posts).toEqual([
      { kind: 'cash', dir: 'out', amount: 10000 },
      { kind: 'cash', dir: 'in', amount: 30000 },
    ]);
  });

  it('官方索引标注的物品流入：地上捡到物品按数量记', () => {
    const r = parseLogEntry(log('City item find', { item: 56 }, 'City finds', 7011), { pointsPrice: null });
    expect(must(r.event).posts[0]).toMatchObject({ kind: 'item', dir: 'in', itemId: 56, qty: 1 });
  });

  it('圣诞镇物品：items 为对象字典或纯 id 列表也记成物品流入', () => {
    // 该类型在官方目录里是 itemsIn（4），此前 payload 不是 items[] 导致兜底层取不到物品
    const dict = parseLogEntry(log('Christmas town items', { items: { 1080: 2, 206: 1 } }, 'Christmas town'), { pointsPrice: null });
    expect(dict.event?.ruleId).toBe('catalog');
    expect(must(dict.event).posts.map((p) => [p.itemId, p.qty, p.dir, p.reason]).sort((a, b) => Number(a[0]) - Number(b[0])))
      .toEqual([[206, 1, 'in', 'gift'], [1080, 2, 'in', 'gift']]);

    const ids = parseLogEntry(log('Christmas town items', { items: [1080, 206] }, 'Christmas town'), { pointsPrice: null });
    expect(must(ids.event).posts.map((p) => [p.itemId, p.qty]).sort((a, b) => Number(a[0]) - Number(b[0])))
      .toEqual([[206, 1], [1080, 1]]);
  });

  it('宽松兜底只认容器：item_count / item_threshold 这类裸数字不当成物品 id', () => {
    // 裸数字更可能是计数 / 阈值；当成 item id 会凭空记一笔物品、污染账本
    const r = parseLogEntry(log('Christmas town items', { item_count: 5, item_threshold: 80 }, 'Christmas town'), { pointsPrice: null });
    const items = (r.event?.posts ?? []).filter((p) => p.kind === 'item');
    expect(items).toHaveLength(0);
  });

  it('过程条只认成交条：交易报价一律忽略', () => {
    expect(parseLogEntry(log('Trade money add', { money: 1345083 }, 'Trades', 4442), { pointsPrice: null })).toEqual({ event: null, ignored: true });
    expect(parseLogEntry(log('Trade items add', { items: [{ id: 1485, qty: 614 }] }, 'Trades', 4447), { pointsPrice: null })).toEqual({ event: null, ignored: true });
  });

  it('赌场下注条照记流出：注额与结算条成对才是净输赢', () => {
    const start = parseLogEntry(log('Casino blackjack start', { player_cards: '11,7', dealer_cards: 5, bet: 10000 }, 'Casino', 8350), { pointsPrice: null });
    expect(must(start.event).posts[0]).toMatchObject({ kind: 'cash', dir: 'out', amount: 10000 });
    const bet = parseLogEntry(log('Casino craps bet', { roll: '3,3', bets: [{ dontPass_13: 10000 }] }, 'Casino', 8330), { pointsPrice: null });
    expect(must(bet.event).posts[0]).toMatchObject({ kind: 'cash', dir: 'out', amount: 10000 });
    const win = parseLogEntry(log('Casino craps win', { roll: '6,1', winnings: [{ dontPass_13: 20000 }] }, 'Casino', 8331), { pointsPrice: null });
    expect(must(win.event).posts[0]).toMatchObject({ kind: 'cash', dir: 'in', amount: 20000 });
  });

  it('纯状态变更（官方归为物品但不分方向）：装备 / 卸下不算流动', () => {
    expect(parseLogEntry(log('Items equip', { item: [{ id: 242, uid: 1, qty: 1 }] }, 'Equipping', 4700), { pointsPrice: null })).toEqual({ event: null, ignored: true });
    expect(parseLogEntry(log('Items unequip', { item: [{ id: 242, uid: 1, qty: 1 }] }, 'Equipping', 4710), { pointsPrice: null })).toEqual({ event: null, ignored: true });
  });

  it('银行存取是自有资金换位置，按内部往来记', () => {
    const r = parseLogEntry(log('Bank invest', { amount: 2000000000, worth: 2356200000 }, 'Bank', 5450), { pointsPrice: null });
    expect(r.event).toMatchObject({ internal: true, cashCategory: 'internal' });
    expect(must(r.event).posts[0]).toMatchObject({ dir: 'out', amount: 2000000000 });
  });

  it('官方索引不认识、也没有金额的条目仍然进未识别池', () => {
    expect(parseLogEntry(log('Some unknown thing', { foo: 1 }, 'Mystery', 999999), { pointsPrice: null })).toEqual({ event: null, ignored: false });
  });

  it('官方目录里已知但无价值流动的类型（升级 / 荣誉 / 装备）直接忽略，不占未识别池', () => {
    expect(parseLogEntry(log('Level up', {}, 'Level up', 5200), { pointsPrice: null })).toEqual({ event: null, ignored: true });
    expect(parseLogEntry(log('Honor awarded', {}, 'Merits', 5110), { pointsPrice: null })).toEqual({ event: null, ignored: true });
  });
});

describe('并发补抓（切区间不再交替请求 / 覆盖表不互相吞）', () => {
  it('串行队列保证「读覆盖表 → 改 → 写回」不丢更新', async () => {
    // 模拟两个区间同时补抓：各自读一份旧快照再写回，不排队就会互相覆盖
    const queue = createSerialQueue();
    let table: { from: number; to: number; ts?: number }[] = [];
    const commit = (seg: { from: number; to: number; ts?: number }) => queue(async () => {
      const seen = table;                  // 读（IndexedDB 往返在此让出）
      await Promise.resolve();
      table = addCoverage(seen, seg);      // 改 + 写
    });
    await Promise.all([commit({ from: 300, to: 400, ts: 1 }), commit({ from: 100, to: 200, ts: 1 })]);

    expect(table).toEqual([{ from: 100, to: 200, ts: 1 }, { from: 300, to: 400, ts: 1 }]);
    expect(coverageGaps(table, { from: 100, to: 400 })).toEqual([{ from: 201, to: 299 }]);
  });

  it('同一条队列里任务严格串行，不会交错', async () => {
    const queue = createSerialQueue();
    const order: string[] = [];
    const task = (name: string) => queue(async () => {
      order.push(name + ':start');
      await new Promise((r) => setTimeout(r, 5));
      order.push(name + ':end');
    });
    await Promise.all([task('A'), task('B')]);
    expect(order).toEqual(['A:start', 'A:end', 'B:start', 'B:end']);
  });

  it('被打断的一轮只记「翻过的段」，不把没抓到的当成已覆盖', () => {
    const gap = { from: 1000, to: 2000 };
    // 翻到底 → 整段可信
    expect(fetchedSegment(gap, { entries: [], exhausted: true })).toMatchObject({ from: 1000, to: 2000 });
    // 取消 / 撞页数上限 → 只认「从最早一条往前」到 gap.to，更老的那半段必须留成缺口
    const partial = fetchedSegment(gap, { entries: [{ timestamp: 1600 }, { timestamp: 1900 }], exhausted: false });
    expect(partial).toMatchObject({ from: 1599, to: 2000 });
    expect(coverageGaps(normalizeCoverage([must(partial)]), gap)).toEqual([{ from: 1000, to: 1598 }]);
    // 一条都没拿到 → 什么都不记
    expect(fetchedSegment(gap, { entries: [], exhausted: false })).toBeNull();
  });
});

describe('包裹链路（Parcels，官方 logtypes 4000/4001/4002 实测 payload）', () => {
  it('装配包裹：内容物装箱（出，标「装箱」不是消耗），开箱那条再记回来', () => {
    const r = parseLogEntry(log('Parcel create', { parcel_id: 21274511592, items: [{ id: 1228, uid: 0, qty: 1 }] }, 'Parcels', 4000), { pointsPrice: null });
    const out = must(r.event).posts.filter((p) => p.kind === 'item');
    expect(out).toHaveLength(1);
    expect(out[0]).toMatchObject({ dir: 'out', itemId: 1228, qty: 1, reason: 'hold' });
    expect(must(r.event).posts.some((p) => p.kind === 'cash')).toBe(false);
  });

  it('换包装：只消耗一张包装纸（wrapping_paper），包裹与内容物都还在', () => {
    const r = parseLogEntry(log('Parcel wrap', { parcel_id: 21274511592, wrapping_paper: 379, parcel_type: 376 }, 'Parcels', 4002), { pointsPrice: null });
    expect(must(r.event).posts).toEqual([
      { kind: 'item', dir: 'out', amount: 0, itemId: 379, qty: 1, reason: 'consume' },
    ]);
  });

  it('打开包裹：内容物取回（入，标「开箱取回」）', () => {
    const r = parseLogEntry(log('Parcel open', { parcel_id: 9248198887, parcel_type: 374, items: [{ id: 412, uid: null, qty: 1 }] }, 'Parcels', 4001), { pointsPrice: null });
    const inn = must(r.event).posts.filter((p) => p.kind === 'item');
    expect(inn).toHaveLength(1);
    expect(inn[0]).toMatchObject({ dir: 'in', itemId: 412, qty: 1, reason: 'hold' });
  });

  it('装箱 → 开箱整轮净额为 0（同一物品进出各一次）', () => {
    const a = parseLogEntry(log('Parcel create', { parcel_id: 1, items: [{ id: 1228, uid: 0, qty: 2 }] }, 'Parcels', 4000), { pointsPrice: null });
    const b = parseLogEntry(log('Parcel open', { parcel_id: 1, parcel_type: 374, items: [{ id: 1228, uid: null, qty: 2 }] }, 'Parcels', 4001), { pointsPrice: null });
    const net = (r: typeof a) => must(r.event).posts
      .filter((p) => p.kind === 'item')
      .reduce((s, p) => s + (p.dir === 'in' ? (p.qty ?? 0) : -(p.qty ?? 0)), 0);
    expect(net(a) + net(b)).toBe(0);
  });

  it('伪装包裹是纯状态变更，官方索引兜底层忽略', () => {
    const r = parseLogEntry(log('Parcel disguise', { parcel_id: 1, parcel_type: 2 }, 'Parcels', 4003), { pointsPrice: null });
    expect(r.event).toBeNull();
    expect(r.ignored).toBeTruthy();
  });
});

describe('普查新发现的四类（400 天全量里剩下的 4 个未识别）', () => {
  it('复活节捡蛋：白捡的蛋算物品流入', () => {
    const r = parseLogEntry(log('Easter egg hunt pickup egg', { egg: 475 }, 'Easter egg hunt', 8980), { pointsPrice: null });
    expect(must(r.event).posts).toEqual([{ kind: 'item', dir: 'in', amount: 0, itemId: 475, qty: 1, reason: 'gift' }]);
  });

  it('赛车上场 / 退赛成对：车暂存 + 回补，净额 0', () => {
    const a = parseLogEntry(log('Racing enlist car', { car: 511 }, 'Racing', 8700), { pointsPrice: null });
    const b = parseLogEntry(log('Racing unenlist car', { car: 511 }, 'Racing', 8701), { pointsPrice: null });
    expect(must(a.event).posts[0]).toMatchObject({ dir: 'out', itemId: 511, reason: 'hold' });
    expect(must(b.event).posts[0]).toMatchObject({ dir: 'in', itemId: 511, reason: 'hold' });
  });

  it('改车名 / 拆升级是状态变更，不记账（官方把 rename car 也归进 itemsIn，不能照抄）', () => {
    for (const [title, id] of [['Racing rename car', 8702], ['Racing remove upgrade', 8706], ['Racing change car', 8725]] as const) {
      const r = parseLogEntry(log(title, { car: 511, upgrade: 65 }, 'Racing', id), { pointsPrice: null });
      expect(r.event).toBeNull();
      expect(r.ignored).toBe(true);
    }
  });

  it('赌场高低：提现底池记流入，下注记流出，中间的 win/lose 是底池快照不算钱', () => {
    const cash = parseLogEntry(log('Casino high-low cash in full', { round: 1, pot: 1250 }, 'Casino', 8314), { pointsPrice: null });
    expect(must(cash.event).posts[0]).toMatchObject({ kind: 'cash', dir: 'in', amount: 1250 });
    expect(must(cash.event).cashCategory).toBe('casino_win');
    const win = parseLogEntry(log('Casino high-low win', { round: 1, pot: 1250, pot_increase: 250 }, 'Casino', 8313), { pointsPrice: null });
    expect(win.event).toBeNull();
    expect(win.ignored).toBe(true);
  });

  it('借贷本金：还款记内部往来（不计支出），金额取 returned', () => {
    const r = parseLogEntry(log('Loan decrease', { returned: 258500, loan_balance: 0 }, 'Loan', 6201), { pointsPrice: null });
    expect(must(r.event).posts[0]).toMatchObject({ kind: 'cash', dir: 'out', amount: 258500 });
    expect(must(r.event).internal).toBe(true);
    expect(must(r.event).cashCategory).toBe('internal');
  });

  it('贷款利息金额取 fee_paid（旧规则读 cost/money 一直是 0）', () => {
    const r = parseLogEntry(log('Loan fees pay', { fee_paid: 6463, fee_balance: 0 }, 'Loan', 6204), { pointsPrice: null });
    expect(must(r.event).posts[0]).toMatchObject({ kind: 'cash', dir: 'out', amount: 6463 });
    expect(must(r.event).missingAmount).toBeFalsy();
  });
});

describe('明细重复行折叠（collapseDetails）', () => {
  it('标题 / 方向 / 金额 / 摘要都相同的行折成一条并记次数与时间跨度', () => {
    const rows = [
      { ts: 300, title: 'Casino lottery bet', raw: '彩票 Daily Dime · 花费 $100', amount: 100, dir: 'out' as const },
      { ts: 200, title: 'Casino lottery bet', raw: '彩票 Daily Dime · 花费 $100', amount: 100, dir: 'out' as const },
      { ts: 100, title: 'Casino lottery bet', raw: '彩票 Daily Dime · 花费 $100', amount: 100, dir: 'out' as const },
      { ts: 90, title: 'Casino lottery bet', raw: '彩票 Daily Dime · 花费 $200', amount: 200, dir: 'out' as const },
    ];
    const out = collapseDetails(rows);
    expect(out).toHaveLength(2);
    expect(out[0]).toMatchObject({ count: 3, ts: 300, lastTs: 100 });
    expect(out[1]).toMatchObject({ count: 1, amount: 200 });
  });
});

describe('现金账行展开（cashEventDetails）', () => {
  it('按科目列出逐笔流水，金额与现金账行口径一致', () => {
    const t1 = log('Trade money incoming', { user: 2893264, parsed_trade_id: 1, money: 92_261_974 }, 'Trades', 4441);
    const t2 = log('Money receive', { sender: 1, money: 500_000 }, 'Money');
    const d1 = cashEventDetails([t1, t2], 'trade_sell', { pointsPrice: null });
    expect(d1).toHaveLength(1);
    expect(d1[0]).toMatchObject({ title: 'Trade money incoming', dir: 'in', amount: 92_261_974 });
    expect(d1[0].raw).toContain('金额');
  });

  it('内部往来不进现金账明细；倒序排列', () => {
    const give = log('Faction give money receive', { sender: 1, faction: 9356, money_given: 14_300_000 }, 'Faction', 6736);
    const profit = log('Faction money balance change receive', { user: 1, faction: 9356, balance_before: 0, balance_after: 1_000_000 }, 'Faction', 6738);
    const rows = cashEventDetails([give, profit], 'faction_profit', { pointsPrice: null });
    expect(rows).toHaveLength(1);
    expect(rows[0].amount).toBe(1_000_000);
    expect(cashEventDetails([give], 'internal', { pointsPrice: null })).toHaveLength(0);
  });
});

describe('帮派资金 / 帮派收益（Faction money，实测 400 天 394 条）', () => {
  // 「帮派把钱挪给我」和「帮派把钱记在我名下」是两件事：前者是位置转移，后者才是收益
  it('别人替我从金库提出属于我的钱：内部转移，不进收支', () => {
    const r = parseLogEntry(log('Faction give money receive', { sender: 2807246, faction: 9356, money_given: 14300000 }, 'Faction', 6736), { pointsPrice: null });
    expect(r.event).toMatchObject({ ruleId: 'faction-give-money', cashCategory: 'internal', internal: true, note: '帮派资金' });
    expect(must(r.event).posts).toEqual([{ kind: 'cash', dir: 'in', amount: 14300000 }]);
  });

  it('名下帮派资金余额上涨＝rw / oc 收益，进收支', () => {
    const r = parseLogEntry(log('Faction money balance change receive', { user: 3871292, faction: 9356, balance_before: -2918406672, balance_after: -2797794098 }, 'Faction', 6738), { pointsPrice: null });
    expect(r.event).toMatchObject({ ruleId: 'faction-balance', cashCategory: 'faction_profit' });
    expect(must(r.event).internal).toBeFalsy();
    expect(must(r.event).posts).toEqual([{ kind: 'cash', dir: 'in', amount: 120612574 }]);
  });

  it('余额被扣回时方向跟着增减走', () => {
    const r = parseLogEntry(log('Faction money balance change receive', { user: 3871292, faction: 9356, balance_before: 267000, balance_after: 0 }, 'Faction', 6738), { pointsPrice: null });
    expect(must(r.event).posts).toEqual([{ kind: 'cash', dir: 'out', amount: 267000 }]);
  });

  it('data.user 是别人的 id 也照记：这条改的是我帮派账户里的存储', () => {
    // 实测 220 天 43 笔，user 是 3871292 / 2805659 / 2848822（帮派成员），但余额是我名下那本账
    const r = parseLogEntry(log('Faction money balance change receive', { user: 3871292, faction: 9356, balance_before: -2918406672, balance_after: -2797794098 }, 'Faction', 6738), { pointsPrice: null });
    expect(must(r.event).posts).toEqual([{ kind: 'cash', dir: 'in', amount: 120612574 }]);
  });

  it('两件事必须落在不同科目上（曾经取回记成收入、收益记成内部）', () => {
    const give = parseLogEntry(log('Faction give money receive', { sender: 1, faction: 9356, money_given: 1 }, 'Faction', 6736), { pointsPrice: null });
    const bal = parseLogEntry(log('Faction money balance change receive', { user: 1, faction: 9356, balance_before: 0, balance_after: 1 }, 'Faction', 6738), { pointsPrice: null });
    expect(must(give.event).cashCategory).toBe('internal');
    expect(must(bal.event).cashCategory).toBe('faction_profit');
    expect(must(give.event).internal).toBe(true);
    expect(must(bal.event).internal).toBeFalsy();
  });
});

describe('悬赏（Bounties 家族：只有领取和挂出动钱）', () => {
  it('我领了别人的悬赏：钱进钱包', () => {
    const r = parseLogEntry(log('Bounty claim', { lister: 4491838, anonymous: 0, target: 284143, bounty_reward: 300000 }, 'Bounties', 6710), { pointsPrice: null });
    expect(r.event).toMatchObject({ ruleId: 'bounty-claim', cashCategory: 'bounty' });
    expect(must(r.event).posts).toEqual([{ kind: 'cash', dir: 'in', amount: 300000 }]);
  });

  it('我挂出赏金：钱出钱包（含手续费）', () => {
    const r = parseLogEntry(log('Bounty place', { target: 3169669, quantity: 1, bounty_reward: 300000, cost: 450000 }, 'Bounties', 6700), { pointsPrice: null });
    expect(must(r.event).posts).toEqual([{ kind: 'cash', dir: 'out', amount: 450000 }]);
  });

  it('别人领走我挂的赏金：只是通知，不动钱', () => {
    // 官方索引 6711 是 0 位；我出的 450k 已经在 Bounty place 记过，再记一次就凭空多 300k 收入
    const r = parseLogEntry(log('Bounty claim lister', { claimer: 2080088, anonymous: 0, target: 3169669, bounty_reward: 300000 }, 'Bounties', 6711), { pointsPrice: null });
    expect(r.event).toBeNull();
    expect(r.ignored).toBe(true);
  });

  it('挂在我身上的赏金被领走 / 别人挂我：都不动钱', () => {
    for (const [title, id, data] of [
      ['Bounty claim target', 6712, { claimer: 0, anonymous: 1, lister: 0, bounty_reward: 300000 }],
      ['Bounty place receive', 6701, { user: 0, anonymous: true, quantity: 1, bounty_reward: 300000 }],
    ] as const) {
      const r = parseLogEntry(log(title, data, 'Bounties', id), { pointsPrice: null });
      expect(r.event).toBeNull();
      expect(r.ignored).toBe(true);
    }
  });

  it('四个方向只在账本里留两条：领取进、挂出出', () => {
    const entries = [
      log('Bounty claim', { lister: 1, bounty_reward: 100000 }, 'Bounties', 6710),
      log('Bounty claim lister', { claimer: 2, bounty_reward: 100000 }, 'Bounties', 6711),
      log('Bounty place', { target: 3, bounty_reward: 100000, cost: 150000 }, 'Bounties', 6700),
      log('Bounty place receive', { user: 0, bounty_reward: 100000 }, 'Bounties', 6701),
    ];
    const r = buildReport({ entries, quotes: new Map(), pointsPrice: null, from: 0, to: 10 ** 12 });
    expect(r.cashIn).toBe(100000);
    expect(r.cashOut).toBe(150000);
  });
});

describe('彩票奖金走支票（Checks 兑现条）', () => {
  it('兑现支票才进收入，科目是「支票兑现」而不是「银行利息」', () => {
    // 官方 /torn/logcategories 把 Cashiers check withdraw 归到 Bank + Money incoming，
    // 旧兜底会按类别落到「银行利息」，实际这是彩票奖金变现
    const r = parseLogEntry(log('Cashiers check withdraw', { amount: 9_819_190_000 }, 'Checks', 5460), { pointsPrice: null });
    expect(r.event).toMatchObject({ ruleId: 'catalog', cashCategory: 'check_cash' });
    expect(must(r.event).posts).toEqual([{ kind: 'cash', dir: 'in', amount: 9_819_190_000 }]);
  });

  it('中奖条本身不动钱包：官方 0 位，忽略', () => {
    // 8341 Casino lottery win：data 里的 cost 是奖金总额，但钱进的是支票不是钱包，
    // 记了它、再记兑现条就是双份
    const r = parseLogEntry(log('Casino lottery win', { lottery: 'Lucky Shot', cost: 9_819_190_000 }, 'Casino', 8341), { pointsPrice: null });
    expect(r.event).toBeNull();
    expect(r.ignored).toBe(true);
  });
});

describe('明细字段里的 HTML 实体（官方把中文编码成 &#NNNN;）', () => {
  it('留言里的中文还原成字，不再显示 &#26222;&#29031;', () => {
    const e = log('Money receive', { sender: 3982794, anonymous: 0, money: 7_140_000, message: '&#26222;&#29031; form paomian' }, 'Money sending', 4810);
    const r = parseLogEntry(e, { pointsPrice: null });
    expect(must(r.event).cashCategory).toBe('transfer_in');
    const raw = summarizeData(must(e.data));
    expect(raw).toContain('普照 form paomian');
    expect(raw).not.toContain('&#');
  });

  it('十六进制实体与常见命名实体一起还原，标签照旧剥掉', () => {
    expect(summarizeData({ message: '&#x666E;&#x7167; &amp; &lt;b&gt;ok&lt;/b&gt;' })).toBe('留言 普照 & <b>ok</b>');
  });

  it('日志里的攻击链接只留文字，不留 <a href>', () => {
    expect(summarizeData({ reason: '[<a href = "/page.php">view</a>]' })).toBe('reason [ view ]');
  });
});

describe('玩家交易（Trades 成交条，实测 payload）', () => {
  it('收钱那条记「玩家交易收款」', () => {
    const r = parseLogEntry(log('Trade money incoming', { user: 2893264, parsed_trade_id: 13901995, money: 92261974 }, 'Trades', 4441), { pointsPrice: null });
    expect(must(r.event).posts).toEqual([{ kind: 'cash', dir: 'in', amount: 92261974 }]);
    expect(must(r.event).cashCategory).toBe('trade_sell');
  });

  it('付钱那条记「玩家交易付款」', () => {
    const r = parseLogEntry(log('Trade money outgoing', { user: 4001525, parsed_trade_id: 13960721, money: 45112500 }, 'Trades', 4440), { pointsPrice: null });
    expect(must(r.event).posts[0]).toMatchObject({ kind: 'cash', dir: 'out', amount: 45112500 });
    expect(must(r.event).cashCategory).toBe('trade_buy');
  });

  it('出货算卖出（资产转出），不是消耗', () => {
    const r = parseLogEntry(log('Trade items outgoing', { user: 2893264, parsed_trade_id: 13901995, items: [{ id: 271, uid: null, qty: 590 }, { id: 273, uid: null, qty: 29 }] }, 'Trades', 4445), { pointsPrice: null });
    expect(must(r.event).posts.map((p) => [p.itemId, p.qty, p.reason])).toEqual([[271, 590, 'sale'], [273, 29, 'sale']]);
  });

  it('进货记物品流入', () => {
    const r = parseLogEntry(log('Trade items incoming', { user: 3839044, parsed_trade_id: 11729528, items: [{ id: 511, uid: 0, qty: 1 }] }, 'Trades', 4446), { pointsPrice: null });
    expect(must(r.event).posts[0]).toMatchObject({ kind: 'item', dir: 'in', itemId: 511, qty: 1 });
  });

  it('过程条仍然忽略：报价变更 / 交易完成 / 对方改单', () => {
    for (const [title, id, data] of [
      ['Trade money add', 4442, { money: 100 }],
      ['Trade items remove', 4448, { items: [{ id: 1, uid: null, qty: 1 }] }],
      ['Trade completed', 4430, { parsed_trade_id: 1 }],
      ['Trade items add other user', 4482, { items: [{ id: 1, uid: null, qty: 1 }] }],
    ] as const) {
      const r = parseLogEntry(log(title, data, 'Trades', id), { pointsPrice: null });
      expect(r.event).toBeNull();
      expect(r.ignored).toBe(true);
    }
  });
});

describe('手动科目：列表即真相', () => {
  it('保存时删掉库里有、列表里没有的行（否则删除的科目会复活）', () => {
    expect(staleManualKeys(['a', 'c'], ['a', 'b', 'c', 'd'])).toEqual(['b', 'd']);
  });

  it('全部保留时无删除项；数字主键按字符串比较', () => {
    expect(staleManualKeys(['x1', 'x2'], ['x1', 'x2'])).toEqual([]);
    expect(staleManualKeys([1, 2], [2, 3])).toEqual(['3']);
  });
});
