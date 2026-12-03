// 资产账户（lib/economy/accounts.ts）的回归测试。
// 字段口径按官方 v2 实测（/user/networth 的 money·items·assets·points，/user/money 的 company·faction）。
import { describe, expect, it } from 'vitest';
import { buildAccounts } from '../lib/economy/accounts';
import { must } from './must';

const money = {
  money: {
    points: 61,
    wallet: 619_040,
    company: 365_805_707,
    vault: 0,
    cayman_bank: 0,
    city_bank: { amount: 2_356_200_000, profit: 356_200_000, duration: 90, interest_rate: 48.14, until: 1_801_582_390 },
    faction: { money: -2_811_603_300, points: 0 },
  },
};

const networth = {
  networth: {
    money: {
      pending: 0, wallet: 619_040, vault: 0, bookie: 0, city_bank: 2_356_200_000,
      cayman_bank: 0, piggy_bank: 0, loans: 0, unpaid_fees: 0,
    },
    items: {
      inventory: 1_022_451_106, display_case: 0, bazaar: 22_273_958, trades: 0,
      item_market: 0, auction_house: 0, enlisted_cars: 44_944_423,
    },
    assets: { property: 6_585_000, stock_market: 4_657_263_500, company: 14_936_831_881 },
    points: 2_041_609,
    total: 23_049_210_517,
  },
};

const row = (key: string) => {
  const led = buildAccounts(money, networth);
  for (const g of must(led).groups) {
    const hit = g.rows.find((r) => r.key === key);
    if (hit) return hit;
  }
  throw new Error(`没有 $${key} 这一行`);
};

describe('资产账户 · 分组与口径', () => {
  const led = must(buildAccounts(money, networth, '2026-12-03'));

  it('净资产取官方 total，不自己求和', () => {
    expect(led.total).toBe(23_049_210_517);
    expect(led.date).toBe('2026-12-03');
  });

  it('三组齐备：现金与存款 / 物品与投资 / 外部账户', () => {
    expect(led.groups.map((g) => g.key)).toEqual(['cash', 'holdings', 'external']);
    expect(led.groups.find((g) => g.key === 'external')?.counted).toBe(false);
  });

  it('现金、保险箱、开曼、存钱罐、点数、借出、欠费都在现金组', () => {
    expect(row('wallet').value).toBe(619_040);
    expect(row('city_bank').value).toBe(2_356_200_000);
    expect(row('cayman_bank').value).toBe(0);
    expect(row('piggy_bank').value).toBe(0);
    expect(row('points').value).toBe(2_041_609);
    expect(row('points').hint).toContain('当前 61 点');
    expect(row('loans').value).toBe(0);
    expect(row('unpaid_fees').value).toBe(0);
  });

  it('每个零碎账户按官方说明起名，方向不猜错', () => {
    expect(row('vault').label).toBe('房产保险箱');
    expect(row('vault').hint).toContain('property vault');
    expect(row('piggy_bank').label).toBe('存钱罐');
    expect(row('pending').label).toBe('交易中现金');
    expect(row('pending').hint).toContain('Money put in trades');
    expect(row('loans').label).toBe('贷款未还');
    expect(row('loans').hint).toContain('这是你欠的钱');
    expect(row('bookie').label).toBe('博彩未结');
    expect(row('bookie').hint).toContain('Casino');
    expect(row('unpaid_fees').label).toBe('欠缴房租');
    expect(row('unpaid_fees').hint).toContain('Unpaid property rent');
    expect(row('trades').label).toBe('交易中物品');
    expect(row('enlisted_cars').label).toBe('赛车报名车辆');
  });

  it('每个账户都带一句中文释义（卡上每行标签后的 ? 按钮就显示它）', () => {
    const all = led.groups.flatMap((g) => g.rows);
    expect(all.length).toBe(22);
    for (const r of all) {
      expect(r.hint, `${r.label} 缺释义`).toBeTruthy();
      expect(must(r.hint).length).toBeGreaterThan(10);
    }
  });

  it('定存利息与到期日写进 hint，不混进余额', () => {
    const bank = row('city_bank');
    expect(bank.hint).toContain('利率 48.14%');
    expect(bank.hint).toContain('到期利息 356.20m');
    expect(bank.hint).toContain('2027-02-02 到期');
  });

  it('物品与投资按官方 items / assets 拆行', () => {
    expect(row('inventory').value).toBe(1_022_451_106);
    expect(row('bazaar').value).toBe(22_273_958);
    expect(row('enlisted_cars').value).toBe(44_944_423);
    expect(row('stock_market').value).toBe(4_657_263_500);
    expect(row('company_value').value).toBe(14_936_831_881);
  });

  it('公司资金 / 帮派资金进外部组，帮派欠款给解释', () => {
    expect(row('company_funds').value).toBe(365_805_707);
    expect(row('faction_funds').value).toBe(-2_811_603_300);
    expect(row('faction_funds').hint).toContain('帮派欠款');
  });

  it('分组金额之和等于官方 total（说明没有漏账户也没重复计）', () => {
    const counted = led.groups.filter((g) => g.counted)
      .flatMap((g) => g.rows)
      .reduce((s, r) => s + r.value, 0);
    expect(counted).toBe(led.total);
  });
});

describe('资产账户 · 缺数据时的降级', () => {
  it('只有 /user/money 时：现金组照出，资产组为 0，净资产不猜', () => {
    const led = must(buildAccounts(money, undefined));
    expect(led.total).toBeNull();
    const holdings = must(led.groups.find((g) => g.key === 'holdings'));
    expect(holdings.rows.every((r) => r.value === 0)).toBe(true);
    expect(must(must(led.groups.find((g) => g.key === 'cash')).rows.find((r) => r.key === 'wallet')).value)
      .toBe(619_040);
  });

  it('快照存的是内层对象（老数据）也能读', () => {
    const led = must(buildAccounts(money.money, networth.networth));
    expect(led.total).toBe(23_049_210_517);
    expect(must(must(led.groups.find((g) => g.key === 'cash')).rows.find((r) => r.key === 'city_bank')).value)
      .toBe(2_356_200_000);
  });

  it('两个接口都没有：返回 null，交给空态文案', () => {
    expect(buildAccounts(undefined, undefined)).toBeNull();
  });
});
