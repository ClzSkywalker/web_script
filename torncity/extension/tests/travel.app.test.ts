// 飞花 · 候选池取数（lib/app/travel.ts）单测：快照复用 / 参数签名 / 单国失败
//
// 覆盖 v0.20.0 新增的 app 层：force=false 之后「什么情况能复用旧快照」是这里唯一的新逻辑，
// 尤其是 /forecasts 的结果随旅行方式 / 落地下限 / 把握门槛 / 对齐模式变化——参数一变旧快照必须作废。
import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({ shop: vi.fn(), forecasts: vi.fn() }));

vi.mock('../lib/travel', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../lib/travel')>();
  return {
    ...actual,
    Oracle: { ...actual.Oracle, shop: mocks.shop, forecasts: mocks.forecasts },
  };
});

import {
  buildPool, ensurePool, FETCH_TARGET, POOL_BATCH_MS, POOL_SHOP_MS, poolSig,
  type PoolRequest, type PoolState,
} from '../lib/app/travel';
import { OracleError, type ForecastBatch, type Shop } from '../lib/travel';

const NOW = 1_796_350_000_000;
const at = (m: number) => new Date(NOW + m * 60_000).toISOString();

/** 任意国家的一件在售货：商店买 5,000 / 市场 35,286 / 商店只收 4,000 → 取高口径单件 $28,522 */
function shopOf(country: string): Shop {
  return {
    country, observed_at: at(0), source: null,
    items: [{
      item_id: 267, name: 'Heather', type: 'Flower', quantity: 9656,
      cost: 5000, market_value: 35286, sell_price: 4000, observed_at: at(0), restock_at: null,
    }],
  };
}

function batchOf(country: string): ForecastBatch {
  return {
    country, horizon_hours: 24, land_at: null,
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
}

function req(patch: Partial<PoolRequest> = {}): PoolRequest {
  return { codes: ['uni'], travelType: 'airstrip', floor: 0.25, target: 0.75, ...patch };
}

const emptyState = (): PoolState => ({ shops: {}, batches: {} });
const POOL_OPTS = { sellTo: 'best' as const, haircutPct: 5 };

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(NOW);
  mocks.shop.mockReset();
  mocks.forecasts.mockReset();
  mocks.shop.mockImplementation((code: string) => Promise.resolve(shopOf(code)));
  mocks.forecasts.mockImplementation((code: string) => Promise.resolve(batchOf(code)));
});

describe('ensurePool：快照复用与参数签名', () => {
  it('首次调用：逐国拉商店 + 预测，预测门槛压到 FETCH_TARGET，快照带参数签名', async () => {
    const out = await ensurePool(emptyState(), req({ codes: ['uni', 'mex'] }));
    expect(mocks.shop.mock.calls.map((c) => c[0])).toEqual(['uni', 'mex']);
    expect(mocks.forecasts).toHaveBeenCalledTimes(2);
    const [code, opts] = mocks.forecasts.mock.calls[0];
    expect(code).toBe('uni');
    expect(opts).toMatchObject({ travel: 'airstrip', floor: 0.25, target: FETCH_TARGET });
    expect(out.batches.uni.sig).toBe(poolSig(req({ codes: ['uni', 'mex'] })));
    expect(out.failed).toEqual([]);
    expect(out.error).toBeNull();
  });

  it('60 秒内再算一次：两个接口都不重拉', async () => {
    const first = await ensurePool(emptyState(), req());
    const before = { shop: mocks.shop.mock.calls.length, forecasts: mocks.forecasts.mock.calls.length };
    const second = await ensurePool({ shops: first.shops, batches: first.batches }, req());
    expect(mocks.shop.mock.calls.length).toBe(before.shop);
    expect(mocks.forecasts.mock.calls.length).toBe(before.forecasts);
    expect(second.failed).toEqual([]);
    expect(second.batches.uni.batch).toBe(first.batches.uni.batch);
  });

  it('参数变了旧预测作废：旅行方式 / 落地下限 / 把握门槛 / 对齐模式任一变化都要重拉预测', async () => {
    const variants: Partial<PoolRequest>[] = [
      { travelType: 'wlt' },
      { floor: 0.1 },
      { aim: '1' },
    ];
    for (const patch of variants) {
      const first = await ensurePool(emptyState(), req());
      const shopsBefore = mocks.shop.mock.calls.length;
      const forecastsBefore = mocks.forecasts.mock.calls.length;
      const second = await ensurePool({ shops: first.shops, batches: first.batches }, req(patch));
      expect(mocks.shop.mock.calls.length, `商店快照与 ${JSON.stringify(patch)} 无关，不该重拉`).toBe(shopsBefore);
      expect(mocks.forecasts.mock.calls.length, `${JSON.stringify(patch)} 变了必须重拉预测`).toBe(forecastsBefore + 1);
      expect(second.batches.uni.sig).not.toBe(first.batches.uni.sig);
    }
  });

  it('把握门槛高于取数门槛时签名不变：目标 75% 与 50% 都按 25% 去要数据，不该白重拉', async () => {
    expect(poolSig(req({ target: 0.75 }))).toBe(poolSig(req({ target: 0.5 })));
    expect(poolSig(req({ target: 0.75 }))).not.toBe(poolSig(req({ target: 0.1 })));
    const first = await ensurePool(emptyState(), req({ target: 0.75 }));
    const before = mocks.forecasts.mock.calls.length;
    await ensurePool({ shops: first.shops, batches: first.batches }, req({ target: 0.5 }));
    expect(mocks.forecasts.mock.calls.length).toBe(before);
  });

  it('过 60 秒才过期：商店与预测两个窗口同为 60 s，一起重拉', async () => {
    const first = await ensurePool(emptyState(), req());
    expect(POOL_SHOP_MS).toBe(POOL_BATCH_MS);
    vi.setSystemTime(NOW + POOL_BATCH_MS + 1);
    await ensurePool({ shops: first.shops, batches: first.batches }, req());
    expect(mocks.forecasts.mock.calls.length).toBe(2);
    expect(mocks.shop.mock.calls.length).toBe(2);
  });

  it('force=true：不看快照，两个接口都重拉', async () => {
    const first = await ensurePool(emptyState(), req());
    await ensurePool({ shops: first.shops, batches: first.batches }, req({ force: true }));
    expect(mocks.shop).toHaveBeenCalledTimes(2);
    expect(mocks.forecasts).toHaveBeenCalledTimes(2);
  });
});

describe('ensurePool：单国失败只跳过不中断', () => {
  it('商店失败：不拖累别国，也不给这个连商店都没有的国家白拉预测', async () => {
    mocks.shop.mockImplementation((code: string) => (
      code === 'bad' ? Promise.reject(new OracleError('bad_token', 'bad token', 401)) : Promise.resolve(shopOf(code))
    ));
    const out = await ensurePool(emptyState(), req({ codes: ['uni', 'bad'] }));
    expect(mocks.forecasts.mock.calls.map((c) => c[0])).toEqual(['uni']);
    expect(out.failed).toEqual(['bad']);
    expect(out.error).toMatch(/token/i);
    expect(out.shops.uni?.shop.country).toBe('uni');
    expect(out.shops.bad).toBeUndefined();

    const pool = buildPool({ shops: out.shops, batches: out.batches }, ['uni', 'bad'], POOL_OPTS);
    expect(pool.items).toHaveLength(1);
    expect(pool.missing).toEqual(['bad']);
  });

  it('商店失败但手里有旧快照：保留旧商店，预测照常重拉，失败国仍点名', async () => {
    const first = await ensurePool(emptyState(), req());
    vi.setSystemTime(NOW + POOL_BATCH_MS + 1);
    mocks.shop.mockImplementation(() => Promise.reject(new Error('boom')));
    const out = await ensurePool({ shops: first.shops, batches: first.batches }, req());
    expect(out.shops.uni?.shop).toBe(first.shops.uni.shop);
    expect(mocks.forecasts).toHaveBeenCalledTimes(2);
    expect(out.failed).toEqual(['uni']);
    expect(out.error).toBe('boom');
  });

  it('预测失败：不写快照，failed 点名，error 走中文文案', async () => {
    mocks.forecasts.mockImplementation(() => Promise.reject(new OracleError('rate_limited', '429', 429)));
    const out = await ensurePool(emptyState(), req());
    expect(out.batches.uni).toBeUndefined();
    expect(out.failed).toEqual(['uni']);
    expect(out.error).toMatch(/限速/);
    expect(buildPool({ shops: out.shops, batches: out.batches }, ['uni'], POOL_OPTS)).toEqual({ items: [], missing: ['uni'] });
  });

  it('全部失败：failed 覆盖全部国家且有 error（store 据此显示读取失败而不是「没有正利润的货」）', async () => {
    mocks.shop.mockImplementation(() => Promise.reject(new OracleError('network', 'net', null)));
    const out = await ensurePool(emptyState(), req({ codes: ['uni', 'mex'] }));
    expect(out.failed).toEqual(['uni', 'mex']);
    expect(out.failed.length).toBe(2);
    expect(out.error).toMatch(/代理|魔法/);
  });
});

describe('buildPool：组装候选池', () => {
  it('缺预测或缺商店的国家进 missing，有货的进 items', async () => {
    const out = await ensurePool(emptyState(), req({ codes: ['uni', 'mex'] }));
    const noForecast = { shops: out.shops, batches: { uni: out.batches.uni } };
    const pool = buildPool(noForecast, ['uni', 'mex'], POOL_OPTS);
    expect(pool.items).toHaveLength(1);
    expect(pool.items[0].country).toBe('uni');
    expect(pool.missing).toEqual(['mex']);
  });

  it('一个快照都没有：items 为空，missing 点名全部国家', () => {
    expect(buildPool(emptyState(), ['uni', 'mex'], POOL_OPTS)).toEqual({ items: [], missing: ['uni', 'mex'] });
  });
});
