// 回收国家白名单（需求 D23）· 纯函数 + 配置 A 准入 + 与国家表漂移护栏
import 'fake-indexeddb/auto';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { DB } from '../lib/core/db';
import {
  EMPTY_META, basisIn, buildBasis, effectiveCountries, runDealsTick, sellableIn, type SellBasis,
} from '../lib/deals';
import { TORN_REGIONS } from '../lib/catalog';
import { RECYCLE_COUNTRIES } from '../lib/recycle/model';

function basisOf(entries: Record<number, Array<[string, number]>>): SellBasis {
  const m = new Map<number, { country: string; sell: number }[]>();
  for (const [id, list] of Object.entries(entries)) {
    m.set(Number(id), list.map(([country, sell]) => ({ country, sell })));
  }
  return m;
}

describe('effectiveCountries（空 = 只认主城）', () => {
  it('undefined / 空数组 → [Torn]', () => {
    expect(effectiveCountries(undefined)).toEqual(['Torn']);
    expect(effectiveCountries([])).toEqual(['Torn']);
  });
  it('非空原样保留', () => {
    expect(effectiveCountries(['Torn', 'Hawaii'])).toEqual(['Torn', 'Hawaii']);
  });
});

describe('buildBasis（按国取最高，忽略空国家 / 非正价）', () => {
  it('同国多店取最高，忽略 null 国家与 0 / 负价；保留最高价店名', () => {
    const basis = buildBasis([1], () => [
      { country: 'Torn', shop: 'Recycling Center', sell: 100 },
      { country: 'Torn', shop: 'Big Al\'s Gun Shop', sell: 150 },
      { country: 'Hawaii', shop: 'General Store', sell: 200 },
      { country: 'Hawaii', shop: 'Black Market', sell: 0 },
      { country: null, sell: 999 },
      { country: 'Mexico', sell: -5 },
    ]);
    const rows = basis.get(1) ?? [];
    const by = Object.fromEntries(rows.map((r) => [r.country, r]));
    expect(by.Torn).toEqual({ country: 'Torn', shop: "Big Al's Gun Shop", sell: 150 });
    expect(by.Hawaii).toEqual({ country: 'Hawaii', shop: 'General Store', sell: 200 });
    expect(by.Mexico).toBeUndefined();
  });
});

describe('basisIn / sellableIn（多国择优 · 同价优先主城）', () => {
  const basis = basisOf({ 240: [['Torn', 17_000_000], ['Hawaii', 18_750_000]] });

  it('白名单内取最高：Torn+夏威夷 → 夏威夷价', () => {
    expect(basisIn(basis, 240, ['Torn', 'Hawaii'])).toEqual({ value: 18_750_000, country: 'Hawaii', shop: null });
  });
  it('只选主城 → 主城价', () => {
    expect(basisIn(basis, 240, ['Torn'])).toEqual({ value: 17_000_000, country: 'Torn', shop: null });
  });
  it('白名单为空按 [Torn] 处理', () => {
    expect(basisIn(basis, 240, [])).toEqual({ value: 17_000_000, country: 'Torn', shop: null });
  });
  it('同价优先 Torn（省一趟飞行）', () => {
    const tie = basisOf({ 1: [['Hawaii', 500], ['Torn', 500]] });
    expect(basisIn(tie, 1, ['Hawaii', 'Torn'])).toEqual({ value: 500, country: 'Torn', shop: null });
  });
  it('胜出国家带上该店店名（最高价卖点）', () => {
    const withShop = buildBasis([240], () => [
      { country: 'Torn', shop: "Big Al's Gun Shop", sell: 17_000_000 },
      { country: 'Hawaii', shop: 'Arms Dealer', sell: 18_750_000 },
    ]);
    expect(basisIn(withShop, 240, ['Torn', 'Hawaii'])).toEqual({ value: 18_750_000, country: 'Hawaii', shop: 'Arms Dealer' });
    expect(basisIn(withShop, 240, ['Torn'])).toEqual({ value: 17_000_000, country: 'Torn', shop: "Big Al's Gun Shop" });
  });
  it('白名单不含该物品的回收国 → null（准入不通过）', () => {
    const mex = basisOf({ 7: [['Mexico', 100]] });
    expect(basisIn(mex, 7, ['Torn', 'Hawaii'])).toBeNull();
    expect(sellableIn(mex, 7, ['Torn', 'Hawaii'])).toBe(false);
    expect(sellableIn(mex, 7, ['Mexico'])).toBe(true);
  });
});

describe('国家表漂移护栏：TORN_REGIONS 海外子集 === recycle.RECYCLE_COUNTRIES', () => {
  it('逐项一致（含顺序）', () => {
    const overseas = TORN_REGIONS.filter((r) => r.name !== 'Torn');
    expect(overseas).toHaveLength(RECYCLE_COUNTRIES.length);
    overseas.forEach((r, i) => {
      const c = RECYCLE_COUNTRIES[i];
      expect({ code: r.code, name: r.name, zh: r.zh, flag: r.flag, flightMinutes: r.flightMinutes })
        .toEqual({ code: c.code, name: c.name, zh: c.zh, flag: c.flag, flightMinutes: c.flightMinutes });
    });
  });
});

describe('配置 A 准入：白名单内无国可回收 → 不扫描', () => {
  afterEach(() => vi.unstubAllGlobals());

  async function seedOneAItem(): Promise<void> {
    await DB.init();
    await DB.clearAll();
    const old = Date.now() - 60_000;
    await DB.put('deals_items', {
      itemId: 999, profileId: 'A', notify: 'inherit', ovOn: false, ignoredSellers: [], addedAt: old,
    });
    await DB.put('deals_meta', { ...EMPTY_META, lastScannedAt: { 999: old } });
  }

  it('只在墨西哥回收、白名单=Torn → 零 marketplace 请求', async () => {
    await seedOneAItem();
    const calls: string[] = [];
    vi.stubGlobal('fetch', vi.fn((input: RequestInfo | URL) => {
      calls.push(String(input));
      return new Response(JSON.stringify({ listings: [] }), { status: 200 });
    }));
    const r = await runDealsTick({ fromPage: true, targets: [999], basis: basisOf({ 999: [['Mexico', 100]] }) });
    expect(calls.some((u) => u.includes('marketplace/999'))).toBe(false);
    expect(r.scanned).toBe(0);
  });

  it('白名单含回收国 → 正常发 filler', async () => {
    await seedOneAItem();
    const calls: string[] = [];
    vi.stubGlobal('fetch', vi.fn((input: RequestInfo | URL) => {
      calls.push(String(input));
      return new Response(JSON.stringify({ listings: [] }), { status: 200 });
    }));
    const r = await runDealsTick({ fromPage: true, targets: [999], basis: basisOf({ 999: [['Torn', 100]] }) });
    expect(calls.some((u) => u.includes('marketplace/999') && u.includes('filler=1'))).toBe(true);
    expect(r.scanned).toBe(1);
  });
});
