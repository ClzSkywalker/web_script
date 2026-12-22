// 飞花域纯函数单测（口径见 docs/飞花/需求文档.md §4 A2/A3/A4）
// 数据形状取自 2026-12-04 用真 token 实测的 /shop 与 /forecasts 响应
import { describe, expect, it } from 'vitest';
import {
  capacityFor, exportRows, groupByCountry, isStale, landingAt, marginPerItem, profitPerMinute, restockState,
  shopRows, unitSell, w3bItemUrl, STALE_SHELF_MS,
  type ForecastBatch, type Shop, type ShopItem, type TravelConfig,
} from '../lib/travel';

const CFG: TravelConfig = {
  capacity: 28, extraSlots: 4, extraType: 'Flower', sellTo: 'best', haircutPct: 5, travelType: 'airstrip',
};

const T = 1_796_350_000;            // 2026-12-04 02:26:40 UTC 附近
const NOW = T * 1000;

function item(patch: Partial<ShopItem> = {}): ShopItem {
  return {
    item_id: 206, name: 'Xanax', type: 'Drug', quantity: 97, cost: 788_162,
    market_value: 829_853, sell_price: null, observed_at: new Date(NOW - 30_000).toISOString(),
    restock_at: null, ...patch,
  };
}

function batch(patch: Partial<ForecastBatch> = {}): ForecastBatch {
  const landAt = new Date(NOW).toISOString();
  return {
    country: 'mex', horizon_hours: 24, land_at: landAt,
    forecasts: {
      '206': {
        item_id: 206, flight_minutes: 17, depart_at: new Date(NOW - 17 * 60_000).toISOString(),
        land_at: landAt, land_by: new Date(NOW + 6 * 3600_000).toISOString(), sellout_at: null,
        hit: 0.995, aimed: false, shelf: 95,
        upcoming: [{
          land_at: landAt, land_by: new Date(NOW + 6 * 3600_000).toISOString(), hit: 1, shelf: 97, wait: false,
          anchors: [
            { at: new Date(NOW - 30 * 60_000).toISOString(), hit: 1, shelf: 97.2 },
            { at: new Date(NOW).toISOString(), hit: 0.995, shelf: 95 },
            { at: new Date(NOW + 60 * 60_000).toISOString(), hit: 0.75, shelf: 74.2 },
          ],
        }],
      },
    },
    reasons: {},
    restocks: { '206': { from: new Date(NOW + 12 * 60_000).toISOString(), to: new Date(NOW + 40 * 60_000).toISOString() } },
    at_landing: { '206': { hit: 0.995, shelf: 95, wait: false } },
    ...patch,
  };
}

describe('利润口径', () => {
  it('players = 市价 × (1 − haircut)；city = 商店价；best 取高', () => {
    const row = item({ market_value: 1_000_000, sell_price: 600_000 });
    expect(unitSell({ ...CFG, sellTo: 'players' }, row)).toBe(950_000);
    expect(unitSell({ ...CFG, sellTo: 'city' }, row)).toBe(600_000);
    expect(unitSell({ ...CFG, sellTo: 'best' }, row)).toBe(950_000);
    // 商店价更高时 best 取商店价
    expect(unitSell({ ...CFG, sellTo: 'best' }, item({ market_value: 100_000, sell_price: 600_000 }))).toBe(600_000);
  });

  it('城市商店不收（sell_price=null）时 city 口径没有价，best 退回玩家价', () => {
    const row = item({ market_value: 1_000_000, sell_price: null });
    expect(unitSell({ ...CFG, sellTo: 'city' }, row)).toBeNull();
    expect(unitSell({ ...CFG, sellTo: 'best' }, row)).toBe(950_000);
  });

  it('利润 = 卖价 − 买价；买价缺失/为 0 时返回 null，绝不猜', () => {
    expect(marginPerItem(CFG, item({ market_value: 1_000_000, cost: 600_000 }))).toBe(350_000);
    expect(marginPerItem(CFG, item({ cost: 0 }))).toBeNull();
  });

  it('每分钟利润 = 每件利润 × 件数 ÷ 往返分钟', () => {
    expect(profitPerMinute(10_000, 28, 17)).toBeCloseTo(10_000 * 28 / 34, 6);
    expect(profitPerMinute(null, 28, 17)).toBeNull();
    expect(profitPerMinute(10_000, 0, 17)).toBeNull();
  });

  it('额外格只加给 extra_type 那一类', () => {
    expect(capacityFor(CFG, item({ type: 'Flower' }))).toBe(32);
    expect(capacityFor(CFG, item({ type: 'Drug' }))).toBe(28);
    expect(capacityFor({ ...CFG, extraSlots: 0 }, item({ type: 'Flower' }))).toBe(28);
  });
});

describe('补货与落地', () => {
  it('restock 用 /forecasts 的区间；没有区间退回商店行的 restock_at；都没有 = 未记录', () => {
    const b = batch();
    const row = item();
    const s = restockState(b, row);
    expect(s.kind).toBe('window');
    expect(s.from).toBe(Date.parse(b.restocks['206'].from));
    expect(s.to).toBe(Date.parse(b.restocks['206'].to));

    const fallback = restockState(null, item({ restock_at: new Date(NOW + 5 * 60_000).toISOString() }));
    expect(fallback.from).toBe(NOW + 5 * 60_000);

    expect(restockState(null, item({ quantity: 0 })).kind).toBe('unseen');
    expect(restockState(null, item({ quantity: 3 })).kind).toBe('in-stock');
  });

  it('落地概率：服务端 at_landing 命中同一分钟时用服务端值（权威）', () => {
    const l = landingAt(batch(), 206, NOW + 5_000);
    expect(l.source).toBe('server');
    expect(l.hit).toBe(0.995);
    expect(l.shelf).toBe(95);
  });

  it('落地概率：别的分钟用 anchors 线性插值（不外推）', () => {
    const l = landingAt(batch(), 206, NOW + 30 * 60_000);
    expect(l.source).toBe('interpolated');
    expect(l.hit).toBeCloseTo(0.995 + 0.5 * (0.75 - 0.995), 6);
    expect(l.shelf).toBeCloseTo(95 + 0.5 * (74.2 - 95), 6);

    const outside = landingAt(batch(), 206, NOW + 3 * 3600_000);
    expect(outside.source).toBe('none');
    expect(outside.hit).toBe(0);
  });

  it('脚本口径：读数超过 4 分钟算旧', () => {
    expect(isStale(STALE_SHELF_MS - 1)).toBe(false);
    expect(isStale(STALE_SHELF_MS + 1)).toBe(true);
  });
});

describe('商店表与出口排行', () => {
  const shop: Shop = {
    country: 'mex', observed_at: new Date(NOW - 30_000).toISOString(), source: 'prometheus',
    items: [
      item({ item_id: 1, name: 'Alpha', type: 'Drug', quantity: 10, cost: 100_000, market_value: 150_000 }),
      item({ item_id: 2, name: 'Beta', type: 'Flower', quantity: 0, cost: 50_000, market_value: 40_000 }),
      item({ item_id: 3, name: 'Gamma', type: 'Weapon', quantity: 5, cost: 1_000_000, market_value: 2_000_000 }),
    ],
  };

  it('行内带上件数/利润/每分钟/补货/落地/读数年龄', () => {
    const rows = shopRows(shop, batch(), CFG, { flightMinutes: 17, landAt: NOW, now: NOW });
    expect(rows).toHaveLength(3);
    const alpha = rows.find((r) => r.item.name === 'Alpha');
    expect(alpha).toBeDefined();
    if (!alpha) return;
    expect(alpha.units).toBe(28);
    expect(alpha.margin).toBe(42_500);
    expect(alpha.total).toBe(42_500 * 28);
    expect(alpha.ppm).toBeCloseTo(42_500 * 28 / 34, 6);
    expect(alpha.age).toBe(30_000);
    // 这一批预测里只有 206 这一件，Alpha 没有预测 → none（不编造概率）
    expect(alpha.landing?.source).toBe('none');
  });

  it('默认按每件利润降序；也能按每分钟利润与名称排', () => {
    const byMargin = shopRows(shop, null, CFG, { flightMinutes: 17, now: NOW }).map((r) => r.item.name);
    expect(byMargin).toEqual(['Gamma', 'Alpha', 'Beta']);
    const byName = shopRows(shop, null, CFG, { flightMinutes: 17, now: NOW, sort: 'name' }).map((r) => r.item.name);
    expect(byName).toEqual(['Alpha', 'Beta', 'Gamma']);
    const byPpm = shopRows(shop, null, CFG, { flightMinutes: 17, now: NOW, sort: 'ppm' }).map((r) => r.item.name);
    expect(byPpm[0]).toBe('Gamma');
  });

  it('出口排行剔除非正利润，按每分钟利润排，并按容量折算满箱', () => {
    const rows = exportRows([
      { country: 'mex', item_id: 1, name: 'Alpha', type: 'Drug', pays: 1000, cost: 500, cost_source: 'bazaars',
        listed: 12, margin: 500, quantity: 30, black_market: false, observed_at: '' },
      { country: 'jap', item_id: 2, name: 'Beta', type: 'Flower', pays: 5000, cost: 500, cost_source: 'bazaars',
        listed: 3, margin: 4500, quantity: 30, black_market: false, observed_at: '' },
      { country: 'sou', item_id: 3, name: 'Zero', type: 'Drug', pays: 100, cost: 500, cost_source: 'market',
        listed: null, margin: -400, quantity: 1, black_market: false, observed_at: '' },
    ], CFG, { mex: 17, jap: 213 });
    expect(rows).toHaveLength(2);
    // Alpha（墨西哥 17 分钟）每分钟 411.8 > Beta（日本 213 分钟）295.8：飞行时间短的赢
    expect(rows[0].name).toBe('Alpha');
    expect(rows[0].total).toBe(500 * 28);
    expect(rows[0].ppm).toBeCloseTo(500 * 28 / 34, 6);
    expect(rows[1].name).toBe('Beta');
  });

  it('分组时下一站置顶，其余按该国最好一单的每分钟利润排', () => {
    const rows = [
      { country: 'mex', ppm: 100, total: 1000 },
      { country: 'jap', ppm: 900, total: 900 },
      { country: 'can', ppm: 400, total: 400 },
    ];
    expect(groupByCountry(rows, 'mex').map((g) => g.country)).toEqual(['mex', 'jap', 'can']);
    expect(groupByCountry(rows, null).map((g) => g.country)).toEqual(['jap', 'can', 'mex']);
  });
});

describe('weav3r 核价链接', () => {
  // 出口排行 / 商店表点物品名跳 weav3r 买盘（只跳转，不代买）
  it('拼成 /item/<id>?mode=buy&tab=all&timeframe=7d', () => {
    expect(w3bItemUrl(240)).toBe('https://weav3r.dev/item/240?mode=buy&tab=all&timeframe=7d');
    expect(w3bItemUrl(1042)).toBe('https://weav3r.dev/item/1042?mode=buy&tab=all&timeframe=7d');
  });

  it('解析出来的 host 就是 weav3r.dev：合规扫描按 host 认，模板串不能把域名拼歪', () => {
    const url = new URL(w3bItemUrl(413));
    expect(url.host).toBe('weav3r.dev');
    expect(url.pathname).toBe('/item/413');
    expect(url.searchParams.get('mode')).toBe('buy');
  });
});
