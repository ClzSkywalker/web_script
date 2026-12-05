import { describe, expect, it } from 'vitest';
import { buildReport } from '../lib/economy/aggregate';
import { buildFlows, cashFlowKey, composeSlices, dailyCashFlow, dailyItemFlow, groupCashRows, groupDuplicates, groupItemRows, rowsOnDay } from '../lib/economy/flows';
import { parseLogEntries, parseLogEntry } from '../lib/economy/parse';
import { CASH_LABEL, type ItemQuote, type RawLogEntry } from '../lib/economy/types';

// 方案 docs/经济收益/收支构成与交易明细-方案.md §3.2：闭合恒等式是本模块的硬性验收项。
// 这里用同一份日志同时跑 buildReport（分类汇总）与 buildFlows（时间序明细），
// 断言「明细逐笔合计 + 区间摊派 === 报表的四个总数」，任何一边改了规则都会立刻红。

let seq = 0;
const BASE = 1_700_000_000;
function log(title: string, data: Record<string, unknown>, category = 'Test'): RawLogEntry {
  seq += 1;
  return { id: 'F' + seq, timestamp: BASE + seq * 60, details: { id: 0, title, category }, data };
}

const quotes = (prices: Record<number, number>): Map<number, ItemQuote> => {
  const m = new Map<number, ItemQuote>();
  for (const [id, price] of Object.entries(prices)) {
    const itemId = Number(id);
    m.set(itemId, { itemId, name: 'item' + itemId, official: price, market: price, unitPrice: price });
  }
  return m;
};

const PRICE = { 94: 60, 206: 1000, 370: 250 };
const FROM = BASE;
const TO = BASE + 30 * 86400;

function fixture() {
  seq = 0;
  const entries: RawLogEntry[] = [
    log('Bazaar sell', { items: [{ id: 94, qty: 2 }], cost_each: 50, cost_total: 100 }),
    log('Item use xanax', { item: 206 }, 'Drugs'),
    log('Bazaar buy', { items: [{ id: 206, qty: 3 }], cost_total: 30 }),
    log('Item use drug pack', { item: 370, item2: 206, quantity: 10 }, 'Item use'),
    log('Faction deposit money', { money: 500 }),            // 内部往来：两边都不进
    log('Bazaar sell', { items: [{ id: 94, qty: 1 }], cost_each: 60, cost_total: 60 }),
  ];
  const factionUse = log('Item use xanax', { item: 206 }, 'Drugs');   // 人工改判为帮派物资
  entries.push(factionUse);
  return { entries, factionUseId: factionUse.id };
}

const COMPANY_INCOME = 500;

function build() {
  const { entries, factionUseId } = fixture();
  const ctx = { pointsPrice: null, memoOverrides: { [factionUseId]: 'faction' as const } };
  const parsed = parseLogEntries(entries, ctx);
  const input = {
    entries, parsed, quotes: quotes(PRICE), pointsPrice: null, companyIncome: COMPANY_INCOME,
    includeCasino: true, from: FROM, to: TO,
  };
  const report = buildReport({ ...input, principalXids: [], companyMode: 'director' as const, memoOverrides: ctx.memoOverrides });
  const flows = buildFlows(input);
  return { entries, parsed, report, flows, factionUseId };
}

describe('交易明细 · 与分类账的闭合恒等式', () => {
  it('现金：逐笔合计 === cashIn / cashOut（手动项不进明细，公司利润单列）', () => {
    const { report, flows } = build();
    const inRows = flows.cash.filter((r) => r.dir === 'in').reduce((s, r) => s + r.amount, 0);
    const outRows = flows.cash.filter((r) => r.dir === 'out').reduce((s, r) => s + r.amount, 0);

    // 收入侧多出来的只有公司利润（来自经营数据，没有日志行）
    expect(inRows + COMPANY_INCOME).toBeCloseTo(report.cashIn, 6);
    expect(outRows).toBeCloseTo(report.cashOut, 6);
  });

  it('物品：流入 === itemIn，「卖出 + 消耗」=== itemTransfer + itemConsume', () => {
    const { report, flows } = build();
    const inSum = groupItemRows(report.itemRows, 'in').reduce((s, g) => s + g.value, 0);
    const outSum = flows.item.filter((r) => r.kind !== 'in').reduce((s, r) => s + r.amount, 0);
    expect(inSum).toBeCloseTo(report.itemIn, 6);
    expect(outSum).toBeCloseTo(report.itemTransfer + report.itemConsume, 6);
  });

  it('内部往来与帮派物资都不进明细表', () => {
    const { flows, factionUseId } = build();
    expect(flows.cash.some((r) => r.category === 'faction_deposit')).toBe(false);
    // 被改判为帮派物资的那一笔「使用」，物品侧一行都不该有
    const factionRows = flows.item.filter((r) => r.id === factionUseId);
    expect(factionRows).toHaveLength(0);
  });

  it('手动项（贷款利息 / 月薪）不进明细，也不进报表的现金科目', () => {
    const { report, flows } = build();
    expect(flows.cash.some((r) => r.category === 'loan_interest')).toBe(false);
    expect(flows.cash.some((r) => r.category === 'labor')).toBe(false);
    expect(report.cashRows.some((r) => r.category === 'loan_interest')).toBe(false);
    // 手动项只喂「经常性覆盖」那张卡（见 economy.recurring.test.ts）
    expect(report.cashOut).toBeCloseTo(flows.cash.filter((r) => r.dir === 'out').reduce((s, r) => s + r.amount, 0), 6);
  });

  it('一条日志动现金 + 物品时，两张表各自成行（同一 id）', () => {
    const { flows } = build();
    const sell = flows.cash.filter((r) => r.label === '集市卖出');
    expect(sell.length).toBe(2);
    const itemSale = flows.item.filter((r) => r.kind === 'sale');
    expect(itemSale.length).toBe(2);
    expect(itemSale.every((r) => r.unitPrice === 60)).toBe(true);
    expect(itemSale[0].amount).toBe(60);
  });
});

describe('按日折叠', () => {
  it('日期降序，累计净额从区间首日累加到头', () => {
    const rows = [
      { id: 'a', ts: Date.parse('2023-11-03T10:00:00Z') / 1000, dir: 'in' as const, amount: 100 },
      { id: 'b', ts: Date.parse('2023-11-03T12:00:00Z') / 1000, dir: 'out' as const, amount: 40 },
      { id: 'c', ts: Date.parse('2023-11-02T09:00:00Z') / 1000, dir: 'in' as const, amount: 30 },
    ] as unknown as Parameters<typeof dailyCashFlow>[0];
    const daily = dailyCashFlow(rows);
    expect(daily.map((d) => d.date)).toEqual(['2023-11-03', '2023-11-02']);
    expect(daily[0]).toMatchObject({ income: 100, expense: 40, net: 60, count: 2 });
    expect(daily[0].cumulative).toBe(90);   // 11-02 的 +30 先累加
    expect(daily[1].cumulative).toBe(30);
    expect(daily.reduce((s, d) => s + d.net, 0)).toBe(90);
  });
});

describe('物品按日折叠', () => {
  const row = (id: string, iso: string, kind: 'in' | 'sale' | 'use', qty: number, amount: number) =>
    ({ id, ts: Date.parse(iso) / 1000, itemId: 94, name: 'Xanax', kind, qty, unitPrice: 60, amount });

  it('逐性质折件数与市值，库存变动 = 流入 − 卖出 − 消耗，累计从区间首日累加', () => {
    const rows = [
      row('a', '2023-11-03T10:00:00Z', 'in', 2, 120),
      row('b', '2023-11-03T12:00:00Z', 'sale', 1, 60),
      row('c', '2023-11-03T23:59:59Z', 'use', 3, 180),
      row('d', '2023-11-02T09:00:00Z', 'in', 5, 300),
    ] as unknown as Parameters<typeof dailyItemFlow>[0];
    const daily = dailyItemFlow(rows);
    expect(daily.map((d) => d.date)).toEqual(['2023-11-03', '2023-11-02']);
    expect(daily[0]).toMatchObject({
      qtyIn: 2, valueIn: 120, qtySale: 1, valueSale: 60, qtyConsume: 3, valueConsume: 180,
      net: -120, count: 3,
    });
    expect(daily[0].cumulative).toBe(180);   // 11-02 的 +300 先累加
    expect(daily[1].cumulative).toBe(300);
    expect(daily.reduce((s, d) => s + d.net, 0)).toBe(180);
  });

  it('没有流水的日子不造行，跨日的同一笔只落一天', () => {
    const rows = [
      row('a', '2023-11-01T00:00:00Z', 'in', 1, 60),
      row('b', '2023-11-04T23:59:59Z', 'in', 1, 60),
    ] as unknown as Parameters<typeof dailyItemFlow>[0];
    const daily = dailyItemFlow(rows);
    expect(daily.map((d) => d.date)).toEqual(['2023-11-04', '2023-11-01']);
    expect(daily.every((d) => d.count === 1)).toBe(true);
  });
});

describe('某一天的流水（下钻用）', () => {
  it('含当天 00:00:00 与 23:59:59，隔壁日不算', () => {
    const rows = [
      { id: 'a', ts: Date.parse('2023-11-03T00:00:00Z') / 1000 },
      { id: 'b', ts: Date.parse('2023-11-03T23:59:59Z') / 1000 },
      { id: 'c', ts: Date.parse('2023-11-04T00:00:00Z') / 1000 },
      { id: 'd', ts: Date.parse('2023-11-02T23:59:59Z') / 1000 },
    ];
    expect(rowsOnDay(rows, '2023-11-03').map((r) => r.id)).toEqual(['a', 'b']);
  });
});

describe('收支构成 · Top N + 其他', () => {
  const groups = [
    { key: 'a', name: 'A', value: 600, count: 1 },
    { key: 'b', name: 'B', value: 300, count: 1 },
    { key: 'c', name: 'C', value: 60, count: 1 },
    { key: 'd', name: 'D', value: 30, count: 1 },
    { key: 'e', name: 'E', value: 10, count: 1 },
  ];

  it('默认 Top 6：不足 6 项时全部保留、没有「其他」', () => {
    const { slices, total } = composeSlices(groups);
    expect(total).toBe(1000);
    expect(slices.map((s) => s.key)).toEqual(['a', 'b', 'c', 'd', 'e']);
    expect(slices.some((s) => s.key === '__other')).toBe(false);
  });

  it('超出 Top 的并进「其他」，并保留可展开的明细', () => {
    const { slices } = composeSlices(groups, { top: 2 });
    expect(slices.map((s) => s.name)).toEqual(['A', 'B', '其他']);
    expect(slices[2].value).toBe(100);
    expect(slices[2].rest?.map((r) => r.key)).toEqual(['c', 'd', 'e']);
    expect(slices[0].share).toBeCloseTo(0.6, 6);
  });

  it('占比 < 0.5% 的即使没超 Top 也并进「其他」', () => {
    const { slices } = composeSlices([
      { key: 'a', name: 'A', value: 99_600, count: 1 },
      { key: 'tiny', name: 'tiny', value: 400, count: 1 },
    ]);
    expect(slices.map((s) => s.name)).toEqual(['A', '其他']);
  });

  it('分组沿用科目中文名 / 物品名，且合计与报表一致', () => {
    const { report } = build();
    const cashOut = groupCashRows(report.cashRows, 'out');
    expect(cashOut.map((g) => g.name)).toContain('集市买入');
    expect(cashOut.reduce((s, g) => s + g.value, 0)).toBeCloseTo(report.cashOut, 6);

    const itemOut = groupItemRows(report.itemRows, 'out');
    expect(itemOut.every((g) => g.name.startsWith('item'))).toBe(true);
    expect(itemOut.reduce((s, g) => s + g.value, 0)).toBeCloseTo(report.itemTransfer + report.itemConsume, 6);

    // 只看消耗：合计退化为 itemConsume（刻意小于结论带的支出）
    const consumeOnly = groupItemRows(report.itemRows, 'out', true);
    expect(consumeOnly.reduce((s, g) => s + g.value, 0)).toBeCloseTo(report.itemConsume, 6);
  });
});

describe('重复流水折叠（除时间外完全相同 → 一条 ×N）', () => {
  const bet = (ts: number, amount = 100) => ({ ts, label: '赌场', dir: 'out' as const, amount, rule: 'r', title: 'Casino lottery bet' });

  it('间隔出现的相同流水也合并，保留时间跨度与首次出现顺序', () => {
    const groups = groupDuplicates(
      [bet(500), bet(400, 200), bet(300), bet(200), bet(100, 200)],
      (r) => [r.label, r.dir, r.amount, r.rule, r.title].join('|'),
    );
    // 100 的三笔（500 / 300 / 200）先出现 → 第一组；200 的两笔（400 / 100）→ 第二组
    expect(groups.map((g) => g.count)).toEqual([3, 2]);
    expect(groups[0]).toMatchObject({ from: 200, to: 500 });
    expect(groups[1].row.amount).toBe(200);
    expect(groups[1]).toMatchObject({ from: 100, to: 400 });
    // 合计不受折叠影响
    expect(groups.reduce((s, g) => s + g.row.amount * g.count, 0)).toBe(700);
  });

  it('金额 / 科目 / 说明任一不同就不合并', () => {
    const base = { label: '赌场', dir: 'out' as const, amount: 100, rule: 'r', title: 'Casino lottery bet' };
    const groups = groupDuplicates(
      [{ ...base, ts: 3 }, { ...base, ts: 2, amount: 200 }, { ...base, ts: 1, label: '集市买入' }, { ...base, ts: 0 }],
      (r) => [r.label, r.dir, r.amount, r.rule, r.title].join('|'),
    );
    expect(groups.map((g) => g.count)).toEqual([2, 1, 1]);
  });

  it('现金流水的折叠键把标题也纳入（同科目同金额、来源不同不合并）', () => {
    const a = { label: '赌场', dir: 'out' as const, amount: 100, ruleId: 'r', title: 'Casino lottery bet' };
    const b = { ...a, title: 'Casino spin the wheel start' };
    expect(cashFlowKey({ ...a, ts: 1 } as never)).not.toBe(cashFlowKey({ ...b, ts: 1 } as never));
  });
});

describe('赛车日志的科目（不再落兜底的「其他」）', () => {
  it('Racing upgrade car → 赛车改装（支出）', () => {
    const entry = log('Racing upgrade car', { car: 12, upgrade: 3, cost: 1_500_000 }, 'Racing');
    const r = parseLogEntry(entry, { pointsPrice: null });
    expect(r.event?.cashCategory).toBe('racing');
    expect(CASH_LABEL.racing).toMatchObject({ label: '赛车改装', dir: 'out' });
  });

  it('Racing pay join fee → 赛车报名费（与改装分开记）', () => {
    const entry = log('Racing pay join fee', { race: 7, cost: 250_000 }, 'Racing');
    const r = parseLogEntry(entry, { pointsPrice: null });
    expect(r.event?.cashCategory).toBe('racing_fee');
    expect(CASH_LABEL.racing_fee).toMatchObject({ label: '赛车报名费', dir: 'out' });
  });

  it('赛车退款与奖金是两个科目（不合并成一个名字）', () => {
    const refund = parseLogEntry(log('Racing receive refund', { car: 12, cost: 250_000 }, 'Racing'), { pointsPrice: null });
    expect(refund.event?.cashCategory).toBe('racing_refund');
    expect(CASH_LABEL.racing_refund).toMatchObject({ label: '赛车退款', dir: 'in' });
    // `Racing receive winnings` 官方位标记是 0（不记现金），所以这里只锁「奖金」这个科目另有其名，
    // 一旦官方真把它记成现金，族规则 /^racing / 会把它接到这里，而不是混进退款
    expect(CASH_LABEL.racing_win).toMatchObject({ label: '赛车奖金', dir: 'in' });
  });
});
