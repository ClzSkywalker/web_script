// 扫货域 · 阈值判定单测（D8：$/% 任一满足 + 最低收益额 AND 底线；A7 覆盖合并；A8 估算基准）
import { describe, expect, it } from 'vitest';
import {
  DEFAULT_SETTINGS, PROFILE_DEFAULTS,
  aggregateRows, effectiveThresholds, estimateBase, evaluate, evaluateGroup, groupBySeller, pickBase,
  marketQuote, recycleQuote,
  type DealsItem, type DealsSettings,
} from '../lib/deals';

const S = (): DealsSettings => JSON.parse(JSON.stringify(DEFAULT_SETTINGS)) as DealsSettings;

function item(patch: Partial<DealsItem> = {}): DealsItem {
  return {
    itemId: 206, profileId: 'B', notify: 'inherit', ovOn: false, ignoredSellers: [], addedAt: 0,
    ...patch,
  };
}

describe('evaluate（D8 阈值形态）', () => {
  const t = effectiveThresholds(item(), S());   // B：展示 $1万/5% · 通知 $2万/15% · 最低赚 $5000

  it('$ 或 % 任一满足即达标', () => {
    // base 1,000,000：profit $10,000 = 1%（$ 达标，% 未达）→ shown
    expect(evaluate(990_000, 1, 1_000_000, t).shown).toBe(true);
    // $ 未达 $1万、% 达标：base 150,000 → profit $8,000（< $1万）= 5.33%（≥ 5%）→ shown
    expect(evaluate(142_000, 1, 150_000, t).shown).toBe(true);
    // profit $4,000 = 0.4%（双未达）→ 不展示
    expect(evaluate(996_000, 1, 1_000_000, t).shown).toBe(false);
  });

  it('最低收益额是 AND 底线：百分比达标但绝对利润不足不算机会', () => {
    // $900 物品 +40% 只赚 $360：< 最低赚 $5000 → 不算（原型评审采纳的口径）
    const small = effectiveThresholds(item(), S());
    expect(evaluate(540, 1, 900, small).shown).toBe(false);
    expect(evaluate(540, 1, 900, small).notify).toBe(false);
  });

  it('展示与通知门槛分层', () => {
    // profit $15,000 = 1.5%（达展示、未达通知）
    const r = evaluate(985_000, 1, 1_000_000, t);
    expect(r.shown).toBe(true);
    expect(r.notify).toBe(false);
    // profit $20,000 = 2%（双达标）
    expect(evaluate(980_000, 1, 1_000_000, t).notify).toBe(true);
  });

  it('数量门槛（qtyMin）：不满足则 visible 但不算机会', () => {
    const t2 = { ...t, qtyMin: 5 };
    expect(evaluate(900_000, 1, 1_000_000, t2)).toMatchObject({ shown: false, qtyShort: true });
    expect(evaluate(900_000, 10, 1_000_000, t2)).toMatchObject({ shown: true, qtyShort: false });
  });

  it('基准缺失（null/0）一律不算机会（A 物品「基准待补」不参与触发）', () => {
    expect(evaluate(100, 1, null, t)).toMatchObject({ shown: false, notify: false });
    expect(evaluate(100, 1, 0, t)).toMatchObject({ shown: false, notify: false });
  });
});

describe('展示层两栏全 0 → 退化为仅按最低收益额筛（v0.6，实机静默陷阱回归）', () => {
  // 用户口径：只配最低收益额 $1000（展示 $/% 两栏清零）→ profit ≥ 1000 即展示
  const t = { ...effectiveThresholds(item({ profileId: 'A' }), S()), showAmt: 0, showPct: 0, notifyAmt: 0, notifyPct: 0, minProfit: 1000 };

  it('profit ≥ 最低收益额 → 展示；不足 → 不展示', () => {
    expect(evaluate(8_999_000, 1, 9_000_000, t).shown).toBe(true);    // profit $1000
    expect(evaluate(8_999_001, 1, 9_000_000, t).shown).toBe(false);   // profit $999
  });

  it('通知层两栏全 0 不退化：展示但不弹通知（只入列表与流水）', () => {
    const r = evaluate(8_999_000, 1, 9_000_000, t);
    expect(r.shown).toBe(true);
    expect(r.notify).toBe(false);
  });

  it('展示 $/% 与最低收益额三值全 0 = 该配置不展示任何物品（显式关闭）', () => {
    const off = { ...t, minProfit: 0 };
    expect(evaluate(1, 1, 9_000_000, off).shown).toBe(false);
  });

  it('任一栏 > 0 时不触发退化（原语义不变）', () => {
    const onlyPct = { ...t, showAmt: 0, showPct: 3 };
    // profit $200 = 0.002%（< 3%）且 $ 关 → 不展示，即使 ≥ minProfit（退化不触发）
    expect(evaluate(8_999_800, 1, 9_000_000, onlyPct).shown).toBe(false);
    // 5% 达标 → 展示
    expect(evaluate(8_550_000, 1, 9_000_000, onlyPct).shown).toBe(true);
  });
});

describe('卖家合计判定（D21 全买口径）', () => {
  const t = effectiveThresholds(item(), S());   // B：展示 $1万/5% · 通知 $2万/15% · 最低赚 $5000

  it('不可堆叠：10 条 qty=1 单条不达标、合计达标', () => {
    const base = 1_000_000;
    // 单条：总利润 $1,000（未达展示 $1万、未达最低赚 $5000）
    expect(evaluate(999_000, 1, base, t).shown).toBe(false);
    const ev = evaluateGroup(aggregateRows(Array.from({ length: 10 }, () => ({ price: 999_000, qty: 1 }))), base, t);
    expect(ev).toMatchObject({ qty: 10, profit: 10_000, shown: true, notify: false });
    expect(ev.pct).toBeCloseTo(0.1, 6);
  });

  it('总利润 = 基准 × 合计数量 − Σ(单价 × 数量)；点位按合计收入算', () => {
    const m = aggregateRows([{ price: 900_000, qty: 2 }, { price: 950_000, qty: 3 }]);
    expect(m).toEqual({ qty: 5, cost: 4_650_000, minPrice: 900_000, rows: 2 });
    const ev = evaluateGroup(m, 1_000_000, t);
    expect(ev.profit).toBe(350_000);
    expect(ev.pct).toBeCloseTo(7, 6);
  });

  it('合计里含亏本行会拉低总利润：全买不赚就不展示', () => {
    const m = aggregateRows([{ price: 900_000, qty: 1 }, { price: 1_200_000, qty: 9 }]);
    const ev = evaluateGroup(m, 1_000_000, t);
    expect(ev.profit).toBe(-1_700_000);
    expect(ev.shown).toBe(false);
  });

  it('数量门槛按卖家合计数量判定', () => {
    const t2 = { ...t, qtyMin: 10 };
    const ten = aggregateRows(Array.from({ length: 10 }, () => ({ price: 900_000, qty: 1 })));
    expect(evaluateGroup(ten, 1_000_000, t2)).toMatchObject({ shown: true, qtyShort: false });
    const nine = aggregateRows(Array.from({ length: 9 }, () => ({ price: 900_000, qty: 1 })));
    expect(evaluateGroup(nine, 1_000_000, t2)).toMatchObject({ shown: false, qtyShort: true });
  });

  it('groupBySeller：同卖家合并；sellerId 缺失的行各自成组', () => {
    const groups = groupBySeller([
      { sellerId: 1, sellerName: 'a', price: 100, qty: 1, checkedAt: 10 },
      { sellerId: 1, sellerName: 'a', price: 90, qty: 2, checkedAt: 20 },
      { sellerId: null, sellerName: null, price: 80, qty: 1, checkedAt: 30 },
      { sellerId: null, sellerName: null, price: 80, qty: 1, checkedAt: 30 },
    ]);
    expect(groups).toHaveLength(3);
    expect(groups[0]).toMatchObject({ sellerId: 1, checkedAt: 20, oldestCheckedAt: 10 });
    expect(groups[0].metrics).toEqual({ qty: 3, cost: 280, minPrice: 90, rows: 2 });
    expect(groups[1].sellerId).toBeNull();
    expect(groups[2].rows).toHaveLength(1);
  });
});

describe('特殊价值过滤（special · 方案 §3）', () => {
  /** 把利润门槛抬到不可能命中，隔离出「只有特殊规则能触发」 */
  const isolate = (sp: NonNullable<DealsItem['special']>) => {
    const base = effectiveThresholds(item({ special: sp }), S());
    return { ...base, showAmt: 9e9, showPct: 99, notifyAmt: 9e9, notifyPct: 99, minProfit: 9e9 };
  };

  it('priceBelow：严格小于目标价才命中', () => {
    const t = isolate({ mode: 'priceBelow', value: 7000, notify: true });
    expect(evaluate(6999, 1, 7000, t).shown).toBe(true);
    expect(evaluate(7000, 1, 7000, t).shown).toBe(false);   // 等于不算「低于」
    expect(evaluate(7001, 1, 7000, t).shown).toBe(false);
    expect(evaluate(6999, 1, 7000, t).specialHit).toBe(true);
  });

  it('priceBelow 无基准也命中，且绕过 minProfit / qtyMin', () => {
    const t = { ...isolate({ mode: 'priceBelow', value: 7000, notify: true }), qtyMin: 5 };
    // 基准 null（配置 A 待补）仍应命中；数量 1 < qtyMin 5 也应命中（特殊规则不受门槛约束）
    expect(evaluateGroup(aggregateRows([{ price: 6000, qty: 1 }]), null, t).shown).toBe(true);
  });

  it('discountVsBase：差额含等号；只认回收价基准 specialBase（不退回配置基准）；基准缺失不命中', () => {
    const t = isolate({ mode: 'discountVsBase', value: 40000, notify: true });
    expect(evaluate(785_000, 1, 825_000, t, 825_000).shown).toBe(true);     // 825000-785000 = 40000（含等号）
    expect(evaluate(785_001, 1, 825_000, t, 825_000).shown).toBe(false);    // 差 39999
    expect(evaluate(780_000, 1, null, t, null).shown).toBe(false);          // 无基准不命中
    // 配置基准（配置 B 市场价）不能冒充回收价基准：只传 base、不传 specialBase → 不命中
    expect(evaluate(785_000, 1, 825_000, t).shown).toBe(false);
    // 配置基准缺失，但 specialBase（回收价含 vendor）有值 → 命中
    expect(evaluate(785_000, 1, null, t, 825_000).shown).toBe(true);
  });

  it('特殊命中与利润门槛 OR 合并；notify 跟随 special.notify', () => {
    const tOff = isolate({ mode: 'priceBelow', value: 7000, notify: false });
    const ev = evaluate(6000, 1, 6100, tOff);
    expect(ev.specialHit).toBe(true);
    expect(ev.shown).toBe(true);
    expect(ev.notify).toBe(false);          // special.notify=false
    const tOn = isolate({ mode: 'priceBelow', value: 7000, notify: true });
    expect(evaluate(6000, 1, 6100, tOn).notify).toBe(true);
  });
});

describe('effectiveThresholds（A7 覆盖合并）', () => {
  it('默认跟随配置；覆盖只作用于所属配置', () => {
    const s = S();
    const it1 = item({ ovOn: true, ov: { showAmt: 500, showPct: 2, notifyAmt: 900, notifyPct: 7, qtyMin: 3 } });
    const t1 = effectiveThresholds(it1, s);
    expect(t1).toMatchObject({ showAmt: 500, showPct: 2, notifyAmt: 900, notifyPct: 7, qtyMin: 3, minProfit: 5000, profileId: 'B' });
    // minProfit 无物品级覆盖（D8）
    expect(t1.minProfit).toBe(s.profiles.B.minProfit);
  });

  it('两套配置默认值互不串扰（O5）', () => {
    const s = S();
    expect(s.profiles.A).toMatchObject(PROFILE_DEFAULTS.A);
    expect(s.profiles.B).toMatchObject(PROFILE_DEFAULTS.B);
    expect(s.profiles.A.minProfit).not.toBe(s.profiles.B.minProfit);
  });
});

describe('pickBase / estimateBase（价格体系分层：显式选体系、零跨体系兜底）', () => {
  const book = (recycle: number | null, marketPrice: number | null, bazaarAverage: number | null) => ({
    recycle: recycleQuote(recycle, 'catalog', 0),
    market: marketQuote(marketPrice ?? bazaarAverage, marketPrice != null ? 'market_price' : 'bazaar_average', 0),
  });

  it('A 配置基准 = 回收价体系', () => {
    expect(pickBase('sellPrice', book(4200, 5200, 5100))).toEqual({ value: 4200, source: 'sellPrice' });
    // Sell:N/A → value:null，即使市场价有值也绝不补位（架构铁律）
    expect(pickBase('sellPrice', book(null, 5200, 5100))).toBeNull();
  });

  it('B 配置按细分基准取市场价体系，口径不匹配不换用另一口径', () => {
    expect(pickBase('market_price', book(4200, 5200, null))).toEqual({ value: 5200, source: 'market_price' });
    expect(pickBase('bazaar_average', book(4200, null, 5100))).toEqual({ value: 5100, source: 'bazaar_average' });
    // 缓存只有 market_price，配置要 bazaar_average → null（不退回 market_price，更不拿回收价补）
    expect(pickBase('bazaar_average', book(4200, 5200, null))).toBeNull();
    // 市场价无数据，回收价有值 → 仍为 null
    expect(pickBase('market_price', book(4200, null, null))).toBeNull();
  });

  it('estimateBase：从 priceBook 选体系；旧 lastKnownBase 按 source 迁移到对应体系', () => {
    const s = S();
    const a = item({ profileId: 'A', priceBook: book(4200, null, null) });
    expect(estimateBase(a, s)).toEqual({ value: 4200, source: 'sellPrice' });
    const b = item({ profileId: 'B' });
    expect(estimateBase(b, s)).toBeNull();
    const bCached = item({ profileId: 'B', priceBook: book(4200, 828_875, null) });
    expect(estimateBase(bCached, s)).toEqual({ value: 828_875, source: 'market_price' });
    // 旧格式迁移：source 决定归位到哪套体系，不混用
    const legacy = item({ profileId: 'B', lastKnownBase: { value: 828_875, source: 'market_price', at: 0 } });
    expect(estimateBase(legacy, s)).toEqual({ value: 828_875, source: 'market_price' });
    const legacyA = item({ profileId: 'A', lastKnownBase: { value: 4200, source: 'sellPrice', at: 0 } });
    expect(estimateBase(legacyA, s)).toEqual({ value: 4200, source: 'sellPrice' });
    // 配置口径变了：缓存是 market_price，要 bazaar_average → null
    const bWrong = item({ profileId: 'B', priceBook: book(4200, 828_875, null) });
    s.profiles.B.subBase = 'bazaar_average';
    expect(estimateBase(bWrong, s)).toBeNull();
  });
});
