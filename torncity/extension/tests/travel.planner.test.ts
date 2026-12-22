// 飞花域 · 单趟推荐规划器单测（口径见 docs/飞花/需求文档.md §5 B 档）
//
// v0.20.0 起只覆盖「单趟推荐」这条路：全日行程（planDay / cashFor / 候选对照）随「行程」模块删除，
// 对应的 16 条测试一并删掉——它们测的代码已经不存在了，留着只会让 `npm run check` 红。
import { describe, expect, it } from 'vitest';
import {
  DEFAULT_DOSE_GRACE_MS, MAX_TRIP_OPTIONS, MAX_TRIP_POOL, MIN_HIT, TRIP_SORTS, bagFor,
  poolFromShops, rankCandidates, roundTripMs, sampleAt, tripOptions, unitsFor,
  type ForecastBatch, type PoolItem, type Shop, type TripCfg, type TripSort,
} from '../lib/travel';

const NOW = 1_796_350_000_000;          // 与实测样本同一时刻附近
const FLIGHT = 17 * 60_000;

function prep(patch: Partial<PoolItem> = {}): PoolItem {
  const start = NOW + 10 * 60_000;      // 10 分钟后补货
  return {
    country: 'mex', itemId: 206, name: 'Xanax', type: 'Drug', cost: 788_162,
    cityPrice: null, marketPrice: 830_000, margin: 41_691,
    stockQty: 0, inStockNow: false, flightMs: FLIGHT,
    windows: [{
      start, end: start + 6 * 3600_000, wait: false,
      anchors: [
        { at: start, hit: 1, shelf: 96 },
        { at: start + 60 * 60_000, hit: 0.75, shelf: 80 },
      ],
    }],
    selloutAt: null,
    ...patch,
  };
}

function cfg(patch: Partial<TripCfg> = {}): TripCfg {
  return {
    now: NOW, cash: null, capacity: 28, extraSlots: 0, extraType: 'Flower',
    deadlineMs: NOW + 8 * 3600_000, maxWaitMs: 30 * 60_000,
    doseClearAt: null, maxDrugWaitMs: 30 * 60_000,
    ...patch,
  };
}

/** 英国 Heather：商店买 5,000 / 市场 35,286 / 商店只收 4,000 —— 取高口径下单件 $28,522 */
function heather(): { shop: Shop; batch: ForecastBatch } {
  const at = (m: number) => new Date(NOW + m * 60_000).toISOString();
  const shop: Shop = {
    country: 'uni', observed_at: at(0), source: null,
    items: [{
      item_id: 267, name: 'Heather', type: 'Flower', quantity: 9656,
      cost: 5000, market_value: 35286, sell_price: 4000, observed_at: at(0), restock_at: null,
    }],
  };
  const batch: ForecastBatch = {
    country: 'uni', horizon_hours: 24, land_at: null,
    forecasts: {
      '267': {
        item_id: 267, flight_minutes: 106, depart_at: at(0), land_at: at(106), land_by: at(120),
        sellout_at: null, hit: 1, aimed: false, shelf: 7927,
        upcoming: [{
          land_at: at(10), land_by: at(480), hit: 1, shelf: 7927, wait: false,
          anchors: [
            { at: at(10), hit: 1, shelf: 7927 },
            { at: at(480), hit: 1, shelf: 7000 },
          ],
        }],
      },
    },
    reasons: {}, restocks: {}, at_landing: {},
  };
  return { shop, batch };
}

/** A：墨西哥现成货，一小时来回 $3,537（$59/分）——不等的话它永远是能飞的 */
function inStockNowA(): PoolItem {
  return prep({
    country: 'mex', itemId: 205, name: 'Vicodin', margin: 131, flightMs: 30 * 60_000,
    inStockNow: true, stockQty: 2400, selloutAt: null,
    windows: [{
      start: NOW, end: NOW + 8 * 3600_000, wait: false,
      anchors: [{ at: NOW, hit: 1, shelf: 2400 }],
    }],
  });
}

/**
 * B：英国 Heather，起飞前要等 idleMin 分钟（窗口在 idle + 17 分钟后开，且只开 spanMin 分钟）。
 * 窗口窄是故意的：先飞一趟 A（60 分钟来回）就赶不上它，所以「等」是唯一能拿到它的方式。
 */
function waitsForB(idleMin: number, margin = 28_522, spanMin = 20): PoolItem {
  const start = NOW + (idleMin + 17) * 60_000;
  return prep({
    country: 'uni', itemId: 267, name: 'Heather', type: 'Flower', margin,
    inStockNow: false, stockQty: 0, selloutAt: null,
    windows: [{
      start, end: start + spanMin * 60_000, wait: false,
      anchors: [{ at: start, hit: 1, shelf: 7927 }],
    }],
  });
}

/** 在售货：现在就走、落地全量买到（容量 28），每件利润 = margin */
const stock = (country: string, itemId: number, name: string, margin: number, flightMin: number): PoolItem => prep({
  country, itemId, name, margin, flightMs: flightMin * 60_000,
  inStockNow: true, stockQty: 5000, selloutAt: null,
  windows: [{ start: NOW, end: NOW + 8 * 3600_000, wait: false, anchors: [{ at: NOW, hit: 1, shelf: 5000 }] }],
});

describe('插值与容量', () => {
  it('sampleAt 线性插值，两端外夹取', () => {
    const w = prep().windows[0];
    expect(sampleAt(w, w.start - 1000)?.hit).toBe(1);
    expect(sampleAt(w, w.start + 30 * 60_000)?.hit).toBeCloseTo(0.875, 6);
    expect(sampleAt(w, w.start + 99 * 3600_000)?.hit).toBe(0.75);
  });

  it('额外格只给 extra_type 那一类', () => {
    const c = cfg({ extraSlots: 4, extraType: 'Flower' });
    expect(bagFor(prep({ type: 'Drug' }), c)).toBe(28);
    expect(bagFor(prep({ type: 'Flower' }), c)).toBe(32);
  });

  it('件数同时受库存与现金限制', () => {
    const p = prep({ cost: 100_000 });
    expect(unitsFor(p, cfg(), null, null)).toBe(28);
    expect(unitsFor(p, cfg(), null, 5)).toBe(5);
    expect(unitsFor(p, cfg({ cash: 250_000 }), 250_000, null)).toBe(2);
  });
});

describe('这一趟的合法性（TripCfg 收窄后）', () => {
  it('有补货窗口时出一趟，落地在窗口内、按 hit 折算利润', () => {
    const opts = tripOptions([prep()], cfg());
    expect(opts.length).toBeGreaterThan(0);
    const first = opts[0];
    expect(first.country).toBe('mex');
    expect(first.land).toBeGreaterThanOrEqual(prep().windows[0].start);
    expect(first.units).toBe(28);
    expect(first.profit).toBeCloseTo(first.hit * 28 * 41_691, 6);
    expect(first.ppm).toBeGreaterThan(0);
  });

  it('回城晚于「只看 N 小时内能回城」就不排', () => {
    const p = prep({ windows: [{ ...prep().windows[0], start: NOW + 20 * 3600_000 }] });
    expect(tripOptions([p], cfg())).toEqual([]);
  });

  it('hit 低于 5% 的窗口不排', () => {
    const w = prep().windows[0];
    const p = prep({ windows: [{ ...w, anchors: w.anchors.map((a) => ({ ...a, hit: MIN_HIT - 0.01 })) }] });
    expect(tripOptions([p], cfg())).toEqual([]);
  });

  it('药品冷却不会被「落在这一趟里」浪费：容差 0 时没有任何一趟跨过冷却点', () => {
    const clearAt = NOW + 5 * 60_000;
    const opts = tripOptions([prep()], cfg({ doseClearAt: clearAt, doseGraceMs: 0 }));
    expect(opts.length).toBeGreaterThan(0);
    for (const o of opts) {
      const straddles = o.depart < clearAt && clearAt < o.homeAgain;
      expect(straddles, '出发早于冷却、回城晚于冷却 = 白等一场药效').toBe(false);
    }
  });

  it('冷却超时容差默认 30 分钟：回城只比冷却结束晚一点点，这趟照排', () => {
    const clearAt = NOW + 40 * 60_000;
    const opts = tripOptions([prep()], cfg({ doseClearAt: clearAt }));
    expect(opts.length).toBeGreaterThan(0);
    const o = opts[0];
    expect(o.depart, '出发确实在冷却结束之前').toBeLessThan(clearAt);
    expect(o.homeAgain - clearAt).toBeLessThanOrEqual(DEFAULT_DOSE_GRACE_MS);
  });

  it('每趟的 ppm = 利润 ÷ 这趟占用的分钟（不含等待）', () => {
    const o = tripOptions([prep()], cfg())[0];
    const minutes = (o.homeAgain - o.depart) / 60_000;
    expect(o.ppm).toBeCloseTo(o.profit / minutes, 6);
    expect(o.idleMs).toBeGreaterThanOrEqual(0);
  });

  it('这一趟不看后续连锁：出发窗里按口径排第 1 的就是推荐', () => {
    const a = inStockNowA();                        // 现在就走 $3,537
    const b = waitsForB(10);                        // 等 10 分钟 $770,094
    const byProfit: { sort: TripSort } = { sort: 'profit' };
    expect(tripOptions([a], cfg(), byProfit)).toHaveLength(1);

    const wait = tripOptions([a, b], cfg({ maxWaitMs: 30 * 60_000 }), byProfit);
    expect(wait[0].country).toBe('uni');            // 出发窗 30 分钟里利润最高的那趟
    expect(wait[0].idleMs).toBeGreaterThan(0);

    const strict = tripOptions([a, b], cfg({ maxWaitMs: 0 }), byProfit);   // 0 = 立即出发，不等
    expect(strict.map((o) => o.country)).toEqual(['mex']);                 // 要等 10 分钟的那趟不在出发窗里
    expect(strict[0].idleMs).toBe(0);
  });

  it('药品冷却严格口径一条都排不出时，整轮放宽一次', () => {
    const clearAt = NOW + 10 * 60_000;
    const strict = tripOptions([inStockNowA()], cfg({ doseClearAt: clearAt, doseGraceMs: 0, maxWaitMs: 0 }));
    expect(strict).toHaveLength(1);                                // 兜底放开，还剩这一趟
    expect(strict[0].country).toBe('mex');
  });
});

describe('候选池：来自商店在售物品', () => {
  it('poolFromShops：单件利润按取高口径算', () => {
    const { shop, batch } = heather();
    const items = poolFromShops([shop], [batch], { sellTo: 'best', haircutPct: 5, itemTypes: ['Flower'] });
    expect(items).toHaveLength(1);
    expect(Math.round(items[0].margin)).toBe(28522);        // 35,286 × 0.95 − 5,000
    expect(items[0].name).toBe('Heather');
    expect(items[0].inStockNow).toBe(true);
    expect(items[0].flightMs).toBe(106 * 60_000);
  });

  it('口径真的生效：改成「卖给商店」时 Heather 直接亏本，一件都不进候选', () => {
    const { shop, batch } = heather();
    const items = poolFromShops([shop], [batch], { sellTo: 'city', haircutPct: 5 });
    expect(items).toHaveLength(0);                          // 商店只收 4,000 < 买价 5,000
  });

  it('回归：市场价 ≫ 商店价的货不能被埋掉——单趟就做到百万级', () => {
    const { shop, batch } = heather();
    const items = poolFromShops([shop], [batch], { sellTo: 'best', haircutPct: 5 });
    const opts = tripOptions(items, cfg({ capacity: 27, deadlineMs: NOW + 8 * 3600_000 }));
    expect(opts[0].profit).toBeGreaterThan(500_000);        // 27 × 28,522 ≈ $770k
  });
});

describe('这一趟的全部选项（D25）', () => {
  /** 同一国两件货：贵的赚得多、便宜的买得起；再有第三国一件货当参照 */
  function shelfOf(country: string, itemId: number, name: string, cost: number, margin: number) {
    return prep({
      country, itemId, name, cost, cityPrice: Math.round(cost * 0.8), marketPrice: Math.round(margin * 1.6 + cost),
      margin, inStockNow: true, stockQty: 500,
      windows: [{
        start: NOW, end: NOW + 8 * 3600_000, wait: false,
        anchors: [{ at: NOW, hit: 1, shelf: 500 }],
      }],
    });
  }

  it('不按国家收敛：同一国不同物品各算一条', () => {
    const pricey = shelfOf('arg', 206, 'Meteorite Fragment', 441_685, 29_393);
    const cheap = shelfOf('arg', 267, 'Heather', 5_000, 3_000);
    const opts = tripOptions([pricey, cheap], cfg({ maxWaitMs: 0 }));
    expect(opts.map((o) => o.name)).toEqual(['Meteorite Fragment', 'Heather']);
    expect(new Set(opts.map((o) => o.country)).size).toBe(1);      // 同一个国家两条
    expect(opts[0].profit).toBeGreaterThan(opts[1].profit);        // 先比利润
  });

  it('买不起最贵那件时，便宜的照样在列（钱不够就往下挑）', () => {
    const pricey = shelfOf('arg', 206, 'Meteorite Fragment', 441_685, 29_393);
    const cheap = shelfOf('arg', 267, 'Heather', 5_000, 3_000);
    const opts = tripOptions([pricey, cheap], cfg({ maxWaitMs: 0, cash: 100_000 }));
    expect(opts.map((o) => o.name)).toEqual(['Heather']);          // 441,685 > 100,000，一件都买不起
    expect(opts[0].cost).toBe(20 * 5_000);                          // 现金 100,000 只够 20 件，件数被现金压住
  });

  it('最多 10 条，按利润降序，每条都带三档单价与要带现金', () => {
    const many: PoolItem[] = [];
    for (let i = 0; i < 14; i += 1) {
      many.push(shelfOf('c' + i, 900 + i, 'I' + i, 10_000 * (i + 1), 5_000 - i * 100));
    }
    const opts = tripOptions(many, cfg({ maxWaitMs: 0 }), { sort: 'profit' });
    expect(opts).toHaveLength(MAX_TRIP_OPTIONS);
    const profits = opts.map((o) => o.profit);
    expect(profits).toEqual([...profits].sort((a, b) => b - a));
    for (const o of opts) {
      expect(o.cost).toBe(o.units * o.buyPrice);
      expect(o.buyPrice).toBeGreaterThan(0);
      expect(o.marketPrice).toBeGreaterThan(0);
      expect(o.itemId).toBeGreaterThan(0);
    }
  });

  it('同一件货只在落地时刻里留排最前的一次，不在列表里重复出现', () => {
    const one = prep({
      country: 'uni', itemId: 267, name: 'Heather', cost: 5_000, cityPrice: 4_000, marketPrice: 35_286,
      margin: 28_522, inStockNow: false, stockQty: 0,
      windows: [{
        start: NOW + 10 * 60_000, end: NOW + 8 * 3600_000, wait: false,
        anchors: [
          { at: NOW + 10 * 60_000, hit: 1, shelf: 7927 },
          { at: NOW + 120 * 60_000, hit: 0.9, shelf: 7000 },
        ],
      }],
    });
    const opts = tripOptions([one], cfg({ maxWaitMs: 30 * 60_000 }));
    expect(opts).toHaveLength(1);
    expect(opts[0].ppm).toBeGreaterThan(0);
  });

  it('单趟：本金 = 件数 × 商店买价，就是这个要带的钱', () => {
    const { shop, batch } = heather();
    const items = poolFromShops([shop], [batch], { sellTo: 'best', haircutPct: 5 });
    const [top, ...rest] = tripOptions(items, cfg({ maxWaitMs: 0 }));
    expect(rest).toHaveLength(0);
    expect(top.cost).toBe(top.units * 5000);        // Heather 商店买价 5,000
  });
});

describe('单趟推荐的排序口径（D28）', () => {
  /**
   * 两条候选，五个口径各选不同的一条：
   *   fast —— 飞 30 分、买 20 分钟后开窗（立刻能走）、利润低但 $/分 高、把握 0.55
   *   fat  —— 飞 150 分、再等 20 分钟开窗、利润高但 $/分 低、把握 0.95
   */
  function cand(country: string, itemId: number, margin: number, flightMin: number,
                openMin: number, hit: number): PoolItem {
    const flight = flightMin * 60_000;
    const open = NOW + openMin * 60_000;
    const land = Math.max(open, NOW + flight);
    return prep({
      country, itemId, name: 'I' + itemId, margin, flightMs: flight,
      inStockNow: false, stockQty: 0, selloutAt: null,
      windows: [{
        start: open, end: NOW + 8 * 3600_000, wait: false,
        anchors: [{ at: land, hit, shelf: 5000 }],
      }],
    });
  }

  // fast 的补货窗比航程晚 10 分钟 → 它得先等一会儿才动身；fat 立刻走
  const fast = cand('mex', 205, 4_000, 30, 40, 0.55);
  const fat = cand('arg', 206, 10_000, 150, 0, 0.95);
  const base = () => cfg({ maxWaitMs: 30 * 60_000, minHit: 0.05 });

  it('默认按每分钟收益排，不按单趟利润（钱不够时才往下挑）', () => {
    const opts = tripOptions([fat, fast], base());
    expect(opts.map((o) => o.country)).toEqual(['mex', 'arg']);
    expect(opts[0].profit).toBeLessThan(opts[1].profit);            // 利润确实是低的那条排前面
    expect(opts[0].ppm).toBeGreaterThan(opts[1].ppm);
  });

  it('改成单趟利润就按利润排（同一批候选，不重新取数）', () => {
    const opts = tripOptions([fat, fast], base(), { sort: 'profit' });
    expect(opts.map((o) => o.country)).toEqual(['arg', 'mex']);
    expect(opts[0].profit).toBeGreaterThan(opts[1].profit);
  });

  it('往返最短 / 最早起飞 / 把握 各有各的排头', () => {
    expect(tripOptions([fat, fast], base(), { sort: 'short' })[0].country).toBe('mex');     // 60 分 < 300 分
    expect(tripOptions([fat, fast], base(), { sort: 'soon' })[0].country).toBe('arg');      // fat 立刻走，fast 等到开窗
    const byHit = tripOptions([fat, fast], base(), { sort: 'hit' });
    expect(byHit[0].country).toBe('arg');                                                   // 0.95 > 0.55
    expect(byHit[0].hit).toBeGreaterThan(byHit[1].hit);
  });

  it('每条都带 homeAgain：往返 = 回城 − 起飞', () => {
    const go = cand('mex', 205, 4_000, 30, 0, 1);      // 立刻能走的现成货
    const [leg] = tripOptions([go], cfg({ maxWaitMs: 0 }));
    expect(leg.homeAgain).toBe(leg.land + 30 * 60_000);             // 去 30 分 + 回 30 分
    expect(roundTripMs(leg)).toBe(60 * 60_000);
  });

  it('池子存得比前十多：前端换排序才真的换出别的货', () => {
    // 利润一条条往上走，但飞得越来越慢 → 「$/分 前十」和「利润前十」是不同的货
    const many: PoolItem[] = [];
    for (let i = 0; i < 24; i += 1) many.push(cand('c' + i, 900 + i, 4_000 + i * 500, 30 + i * 6, 0, 1));
    const pool = tripOptions(many, cfg({ maxWaitMs: 0 }), { limit: MAX_TRIP_POOL });
    expect(pool.length).toBeGreaterThan(MAX_TRIP_OPTIONS);

    const topByPpm = rankCandidates(pool, 'ppm').slice(0, MAX_TRIP_OPTIONS);
    const topByProfit = rankCandidates(pool, 'profit').slice(0, MAX_TRIP_OPTIONS);
    expect(topByPpm).toHaveLength(MAX_TRIP_OPTIONS);
    expect(topByPpm[0].ppm).toBeGreaterThanOrEqual(topByPpm[MAX_TRIP_OPTIONS - 1].ppm);
    expect(topByProfit[0].profit).toBeGreaterThanOrEqual(topByProfit[MAX_TRIP_OPTIONS - 1].profit);
    expect(topByProfit.map((x) => x.itemId)).not.toEqual(topByPpm.map((x) => x.itemId));
  });

  it('候选不按利润预截断：$/分 最高但利润垫底的那趟不能在排序前被挤掉', () => {
    // 慢趟塞满「每步候选上限」（96 条）：每趟 $2.8m 但来回 300 分钟（$9,333/分）；
    // 快趟利润只有它的 2/5，来回 60 分钟（$18,667/分）——按利润截断它正好是被扔掉的那一条
    const STEP_CAP = 96;
    const slow: PoolItem[] = [];
    for (let i = 0; i < STEP_CAP; i += 1) slow.push(stock('c' + i, 900 + i, 'I' + i, 100_000, 150));
    const quick = stock('ky', 812, 'Bear Bond', 40_000, 30);
    expect(quick.margin * 28).toBeLessThan(slow[0].margin * 28);   // 利润确实垫底
    const list = tripOptions([...slow, quick], cfg({ maxWaitMs: 0 }));
    expect(list).toHaveLength(MAX_TRIP_OPTIONS);
    expect(list[0].country).toBe('ky');
    expect(list[0].ppm).toBeGreaterThan(list[1].ppm);
  });

  it('回归（D30）：利润最高 ≠ $/分 最高时，默认口径的榜首是 $/分 最高的那趟', () => {
    // 2026-12-05 用户截图：开曼 Bear Bond 往返 46 分 $514,164（$11,177/分），
    // 阿根廷 Ceibo Flower 往返 222 分 $802,886（$3,617/分）才是利润冠军，$/分 只排第 3
    const bear = stock('ky', 812, 'Bear Bond', 18_363, 23);
    const ceibo = stock('arg', 268, 'Ceibo Flower', 28_674.5, 111);
    const heatherItem = stock('uni', 267, 'Heather', 28_570.15, 106);
    const list = tripOptions([ceibo, heatherItem, bear], cfg({ maxWaitMs: 0 }));
    expect(list.map((o) => o.name)).toEqual(['Bear Bond', 'Heather', 'Ceibo Flower']);
    expect(tripOptions([ceibo, heatherItem, bear], cfg({ maxWaitMs: 0 }), { sort: 'profit' })[0].name).toBe('Ceibo Flower');
  });

  it('五种排序都在 TRIP_SORTS 里，默认第一个就是每分钟收益', () => {
    expect(TRIP_SORTS.map((x) => x.id)).toEqual(['ppm', 'profit', 'hit', 'soon', 'short'] as TripSort[]);
    expect(TRIP_SORTS[0].label).toBe('每分钟收益');
    // rankCandidates 不改原数组
    const list = tripOptions([fat, fast], base());
    const before = list.map((x) => x.itemId);
    rankCandidates(list, 'profit');
    expect(list.map((x) => x.itemId)).toEqual(before);
  });
});
