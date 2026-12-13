// 同行排班调研 · 应用层编排（需求 §13.4）：队列 → 名单 → 逐人属性总量 → 司内强弱档 → 逐岗强人率 → 优先岗
// Node 无 IndexedDB → fake-indexeddb；名单走假 fetch + 假时钟（复用 tests/employees.survey.test.ts 的注入点）；
// 「取他司员工属性总量」用注入的假实现；真实端点（/user/{id}/hof）另由 fetchWorkTotal 的用例单独核对 URL 与解析。
import 'fake-indexeddb/auto';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { DB } from '../lib/core/db';
import { API, ApiError } from '../lib/core/api';
import { API_ERROR_KINDS, CONFIG } from '../lib/core/config';
import { surveySeating } from '../lib/app/peerSeating';
import { fetchWorkTotal, normalizeSeats, normalizeWorkTotal, saveStaff } from '../lib/industry';
import type { CompanyStaff, IndustryCompany } from '../lib/industry';

const realDeps = { ...API._deps };
const CAP = 10;

const company = (id: number, weekly: number, rating = 8): IndustryCompany => ({
  key: `38:${id}`, typeId: 38, id, name: `C${id}`, rating,
  incomeDaily: Math.round(weekly / 7), incomeWeekly: weekly,
  customersDaily: 2_000 + id, customersWeekly: 14_000, hired: CAP, capacity: CAP, daysOld: 500,
  directorId: 1, directorName: 'D', applicationsAllowed: true, syncedAt: Date.now(),
});

interface Seat { id: number; position: string; total: number | null }

/**
 * 公司 c 的名单（员工 id = c × 100 + k）：Site ×1、Sales ×2、Mill ×7。
 * 10 个人 → 强 4 / 中 2 / 弱 4。公司 1 有一个销售是弱者（20k）：
 *   公司 1   降序 300(Site) 280(Sales) 270(Mill) 260(Mill) | 250(Mill) 40(Mill) | 30 20 20(Sales) 10 → 强 4 · 中 2 · 弱 4
 *   公司 2–5 降序 300(Site) 290(Sales) 280(Sales) 270(Mill) | 260 250 | 40 30 20 10（全是 Mill）
 */
function rosterOf(c: number): Seat[] {
  const base = c * 100;
  return [
    { id: base, position: 'Site Manager', total: 300_000 },
    { id: base + 1, position: 'Sales Executive', total: c === 1 ? 20_000 : 290_000 },
    { id: base + 2, position: 'Sales Executive', total: 280_000 },
    { id: base + 3, position: 'Mill Operator', total: 270_000 },
    { id: base + 4, position: 'Mill Operator', total: 260_000 },
    { id: base + 5, position: 'Mill Operator', total: 250_000 },
    { id: base + 6, position: 'Mill Operator', total: 40_000 },
    { id: base + 7, position: 'Mill Operator', total: 30_000 },
    { id: base + 8, position: 'Mill Operator', total: 20_000 },
    { id: base + 9, position: 'Mill Operator', total: 10_000 },
  ];
}
const payloadOf = (seats: Seat[]) => ({ employees: seats.map((s) => ({ id: s.id, name: `E${s.id}`, position: { id: 1, name: s.position } })) });

/** 假网络（名单）+ 假时钟；返回收到的公司 id 列表 */
function online(): number[] {
  let now = 1_700_000_000_000;
  API._deps = { sleep: (ms: number) => { now += ms; return Promise.resolve(); }, now: () => now };
  API._key = 'test-key';
  const seen: number[] = [];
  vi.stubGlobal('fetch', vi.fn((url: string) => {
    const id = Number(String(url).match(/\/company\/(\d+)\/employees/)?.[1]);
    seen.push(id);
    return Promise.resolve({ ok: true, json: () => Promise.resolve(payloadOf(rosterOf(id))) });
  }));
  return seen;
}
const totalFor = (id: number): number | null => {
  const seat = rosterOf(Math.floor(id / 100)).find((s) => s.id === id);
  return seat ? seat.total : null;
};
const fakeDeps = () => {
  const fetchTotal = vi.fn((id: number) => Promise.resolve(totalFor(id)));
  return { deps: { fetchTotal }, fetchTotal };
};

async function seedCompanies(list: IndustryCompany[]): Promise<void> {
  await DB.putMany('industry_company', list);
}
const FIVE = [1, 2, 3, 4, 5].map((i) => company(i, 500 - i));

beforeAll(async () => {
  await DB.init();
});

afterEach(async () => {
  API._deps = { ...realDeps };
  API._key = null;
  API._lastCall = 0;
  API._window = [];
  API._gateQueue = Promise.resolve();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  const [companies, staff] = await Promise.all([
    DB.getAll<IndustryCompany>('industry_company'),
    DB.getAll<CompanyStaff>('industry_company_staff'),
  ]);
  await DB.removeMany('industry_company', companies.map((r) => r.key));
  await DB.removeMany('industry_company_staff', staff.map((r) => r.key));
});

describe('surveySeating', () => {
  it('名录未同步 → needSync，不发请求', async () => {
    const { deps, fetchTotal } = fakeDeps();
    const res = await surveySeating({ typeId: 38, capacity: CAP }, deps);
    expect(res.needSync).toBe(true);
    expect(res.requests).toBe(0);
    expect(fetchTotal).not.toHaveBeenCalled();
  });

  it('轻量版 5 家：每家名单 1 次 + 每人属性总量 1 次 = 55 次；强弱档 / 强人率 / 优先岗算对；样本落盘', async () => {
    await seedCompanies(FIVE);
    const seen = online();
    const { deps, fetchTotal } = fakeDeps();
    const progress: { done: number; total: number }[] = [];

    const res = await surveySeating({ typeId: 38, capacity: CAP, rating: 8, onProgress: (p) => progress.push(p) }, deps);
    expect(seen).toEqual([1, 2, 3, 4, 5]);                       // 周收入降序（收入 = 500 − id），5 家各 1 次
    expect(fetchTotal).toHaveBeenCalledTimes(50);                 // 5 家 × 10 人
    expect(res.requests).toBe(55);
    expect(res.sample.map((s) => s.id)).toEqual([1, 2, 3, 4, 5]);
    expect(res.companies).toBe(5);
    expect(res.truncated).toBe(false);
    expect(res.failed).toBe(0);
    expect(res.level).toBe('standard');
    expect(progress.at(-1)).toEqual({ done: 55, total: 55 });
    expect(res.sample[0]?.customersDaily).toBe(2_001);           // 名录字段随行（表里并列展示）

    // 公司 1：强 = Site · Sales(280) · Mill(270) · Mill(260)；弱里有那个 20k 的销售
    const c1 = res.sample[0]?.seats ?? [];
    expect(c1.filter((s) => s.strength === 'high').map((s) => s.position)).toEqual(['Site Manager', 'Sales Executive', 'Mill Operator', 'Mill Operator']);
    expect(c1.filter((s) => s.strength === 'mid').map((s) => s.position)).toEqual(['Mill Operator', 'Mill Operator']);
    expect(c1.find((s) => s.total === 20_000)).toMatchObject({ position: 'Sales Executive', strength: 'low' });

    const byName = Object.fromEntries(res.stats.map((s) => [s.name, s]));
    expect(byName['Site Manager']).toMatchObject({ seats: 5, companies: 5, high: 5, short: 0 });
    expect(byName['Site Manager'].highRate).toBe(1);
    expect(byName['Site Manager'].medianTotal).toBe(300_000);
    expect(byName['Sales Executive']).toMatchObject({ seats: 10, high: 9, low: 1, short: 1 });    // 弱者 20k 也必然不足（要求 124.5k）
    expect(byName['Sales Executive'].highRate).toBe(0.9);
    expect(byName['Mill Operator']).toMatchObject({ seats: 35, high: 6, mid: 10, low: 19, short: 20 });   // 20 个低于 112.5k
    expect(byName['Mill Operator'].highRate).toBeCloseTo(6 / 35, 10);
    expect(res.baseRate).toBeCloseTo(20 / 50, 10);               // 10 人公司 → 强 4 人 → 基准 0.4
    expect(res.priority.map((p) => [p.name, p.tier])).toEqual([['Site Manager', 1], ['Sales Executive', 2]]);

    const saved = await DB.getAll<CompanyStaff>('industry_company_staff');
    expect(saved).toHaveLength(5);
    expect(saved.every((r) => r.seats?.length === CAP && r.seats.every((s) => s.total != null && s.at > 0))).toBe(true);
    expect(saved[0]?.hired).toBe(CAP);                            // 岗位构成与名单来自同一次响应，保持一致
  });

  it('名单 + 属性总量都在 7 天内 → 零请求，结果一致；判定宽严随入参', async () => {
    await seedCompanies(FIVE);
    const now = Date.now();
    await saveStaff(FIVE.map((c) => ({
      key: `38:${c.id}`, typeId: 38, companyId: c.id, ts: now, capacity: CAP, hired: CAP,
      positions: { 'Site Manager': 1, 'Sales Executive': 2, 'Mill Operator': 7 },
      seats: rosterOf(c.id).map((s) => ({ id: s.id, position: s.position, total: s.total, at: now })),
    })));
    const fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);
    const { deps, fetchTotal } = fakeDeps();

    const res = await surveySeating({ typeId: 38, capacity: CAP, rating: 8 }, deps);
    expect(fetchMock).not.toHaveBeenCalled();
    expect(fetchTotal).not.toHaveBeenCalled();
    expect(res.requests).toBe(0);
    expect(res.companies).toBe(5);
    expect(res.priority.map((p) => p.name)).toEqual(['Site Manager', 'Sales Executive']);

    // 同一份数据换成「严格」：判定线抬高（0 请求重算同一份缓存），优先岗随线变化
    const strict = await surveySeating({ typeId: 38, capacity: CAP, rating: 8, level: 'strict' }, deps);
    expect(strict.level).toBe('strict');
    expect(strict.priority.map((p) => p.name)).toEqual(['Site Manager', 'Sales Executive']);   // 1.0 与 0.9 仍在线上
    expect(strict.priority[0]?.cut).toBeCloseTo(0.4 + 2.33 * Math.sqrt(0.24 / 5), 10);        // 基准 0.4 · 5 座 → ≈ 91%
    expect(strict.priority[1]?.cut).toBeCloseTo(0.4 + 2.33 * Math.sqrt(0.24 / 10), 10);       // 10 座 → ≈ 76%
  });

  it('名单过期重拉时，同一个人仍新鲜的属性总量沿用，不重复请求', async () => {
    await seedCompanies(FIVE.slice(0, 1));
    const now = Date.now();
    await saveStaff([{
      key: '38:1', typeId: 38, companyId: 1, ts: now - 8 * 86_400_000, capacity: CAP, hired: CAP,   // 名单已过期（8 天）
      positions: { 'Site Manager': 1, 'Sales Executive': 2, 'Mill Operator': 7 },
      seats: rosterOf(1).map((s) => ({ id: s.id, position: s.position, total: s.total, at: now - 86_400_000 })),   // 属性总量 1 天前
    }]);
    const seen = online();
    const { deps, fetchTotal } = fakeDeps();

    const res = await surveySeating({ typeId: 38, capacity: CAP, rating: 8 }, deps);
    expect(seen).toEqual([1]);                                    // 名单重拉 1 次
    expect(fetchTotal).not.toHaveBeenCalled();                   // 属性总量全部沿用
    expect(res.requests).toBe(1);
    expect(res.companies).toBe(1);
  });

  it('cacheOnly：没有带名单的缓存就空着，0 请求', async () => {
    await seedCompanies(FIVE);
    const fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);
    const { deps, fetchTotal } = fakeDeps();
    const res = await surveySeating({ typeId: 38, capacity: CAP, rating: 8, cacheOnly: true }, deps);
    expect(fetchMock).not.toHaveBeenCalled();
    expect(fetchTotal).not.toHaveBeenCalled();
    expect(res.sample).toEqual([]);
    expect(res.scope.pool).toBe(5);
  });

  it('单次上限：触到就停并说明原因；已采完的公司与采到一半的属性总量都保留', async () => {
    await seedCompanies(FIVE);
    online();
    const { deps } = fakeDeps();

    const res = await surveySeating({ typeId: 38, capacity: CAP, rating: 8, maxRequests: 15 }, deps);
    expect(res.requests).toBe(15);                                // 第 1 家 11 次 + 第 2 家名单 1 次 + 3 人属性
    expect(res.truncated).toBe(true);
    expect(res.stopReason).toContain('上限 15');
    expect(res.sample.map((s) => s.id)).toEqual([1]);             // 采完的那家照常出结果
    const saved = await DB.getAll<CompanyStaff>('industry_company_staff');
    const half = saved.find((r) => r.companyId === 2);
    expect(half?.seats?.filter((s) => s.total != null).length).toBe(3);   // 采到一半的也落盘了
  });

  it('权限被拒 → 立刻停，不再发请求', async () => {
    await seedCompanies(FIVE);
    online();
    const fetchTotal = vi.fn(() => Promise.reject(new ApiError(API_ERROR_KINDS.NO_ACCESS, 7, 'key 权限不足')));

    const res = await surveySeating({ typeId: 38, capacity: CAP, rating: 8 }, { fetchTotal });
    expect(fetchTotal).toHaveBeenCalledTimes(1);
    expect(res.requests).toBe(2);
    expect(res.truncated).toBe(true);
    expect(res.stopReason).toContain('被拒');
  });

  it('连续取不到 → 连续 5 次后停（接口对他人不开放时只浪费 5 次）；零散失败只计数、不进强弱档分母', async () => {
    await seedCompanies(FIVE);
    online();
    const allNull = vi.fn(() => Promise.resolve(null));
    const res = await surveySeating({ typeId: 38, capacity: CAP, rating: 8 }, { fetchTotal: allNull });
    expect(allNull).toHaveBeenCalledTimes(5);
    expect(res.requests).toBe(6);
    expect(res.failed).toBe(5);
    expect(res.truncated).toBe(true);
    expect(res.stopReason).toContain('连续 5 次');
    expect(res.companies).toBe(0);
    expect(res.priority).toEqual([]);

    await DB.removeMany('industry_company_staff', (await DB.getAll<CompanyStaff>('industry_company_staff')).map((r) => r.key));
    const sparse = vi.fn((id: number) => Promise.resolve(id % 2 === 0 ? null : totalFor(id)));   // 一半人取不到
    const res2 = await surveySeating({ typeId: 38, capacity: CAP, rating: 8, maxRequests: 11 }, { fetchTotal: sparse });
    expect(res2.requests).toBe(11);
    expect(res2.sample[0]?.seats.filter((s) => s.total == null && s.strength == null)).toHaveLength(5);   // 没总量 = 没数据
    expect(res2.sample[0]?.seats.filter((s) => s.total != null)).toHaveLength(5);
    expect(res2.stats.find((s) => s.name === 'Site Manager')?.seats).toBe(0);            // 没总量的座位不进分母
    expect(res2.companies).toBe(1);
  });

  it('中断：已补到的属性总量保留并落盘', async () => {
    await seedCompanies(FIVE);
    online();
    const controller = new AbortController();
    const fetchTotal = vi.fn((id: number) => { controller.abort(); return Promise.resolve(totalFor(id)); });

    const res = await surveySeating({ typeId: 38, capacity: CAP, rating: 8, signal: controller.signal }, { fetchTotal });
    expect(fetchTotal).toHaveBeenCalledTimes(1);
    expect(res.truncated).toBe(true);
    expect(res.stopReason).toBe('已中断');
    const saved = await DB.getAll<CompanyStaff>('industry_company_staff');
    expect(saved).toHaveLength(1);
    expect(saved[0]?.seats?.filter((s) => s.total != null).length).toBe(1);
  });

  it('星级口径与排除我司和岗位分布基准同一份', async () => {
    await seedCompanies([...FIVE, company(9, 9_999, 10), company(8, 9_998, 10)]);
    online();
    const { deps } = fakeDeps();

    const res = await surveySeating({ typeId: 38, capacity: CAP, rating: 8, excludeId: 5, level: 'loose' }, deps);
    expect(res.scope).toEqual({ rating: 8, widen: 0, excludeId: 5, widened: false, sameStar: 4, pool: 4 });   // 相邻星没有 → 不算放宽
    expect(res.sample.map((s) => s.id)).toEqual([1, 2, 3, 4]);
    expect(res.level).toBe('loose');
    expect(res.priority.map((p) => p.name)).toEqual(['Site Manager', 'Sales Executive']);
    // 10★ 的两家隔 2 星，不进队列
    expect(res.requests).toBe(44);                                // 4 家 × 11
  });
});

describe('normalizeSeats', () => {
  it('保留逐人 id 与岗位；缺 id / 缺岗位名的条目跳过；属性总量待补', () => {
    const row = normalizeSeats({
      employees: [
        { id: 11, name: 'A', position: { name: 'Mill Operator' } },
        { id: 12, name: 'B', position: 'Sales Executive' },
        { player_id: 13, name: 'C', position: { name: 'Mill Operator' } },
        { id: 0, name: 'D', position: { name: 'Mill Operator' } },
        { id: 15, name: 'E', position: { name: '' } },
      ],
    }, { typeId: 38, companyId: 1, capacity: 10, ts: 123 });
    // 岗位构成按「有岗位名的人」计（与岗位构成调研同口径）：id 无效的那条也算一个人；
    // 排班明细只收得下有 id 的（没 id 没法取属性）
    expect(row.hired).toBe(4);
    expect(row.positions).toEqual({ 'Mill Operator': 3, 'Sales Executive': 1 });
    // D8（公司详情）：名单骨架的 name 落进可选字段；其余可选字段官方未下发时不写入
    expect(row.seats).toEqual([
      { id: 11, position: 'Mill Operator', total: null, at: 0, name: 'A' },
      { id: 12, position: 'Sales Executive', total: null, at: 0, name: 'B' },
      { id: 13, position: 'Mill Operator', total: null, at: 0, name: 'C' },
    ]);
  });
});

describe('属性总量的来源（官方 v2 /user/{id}/hof）', () => {
  it('normalizeWorkTotal：hof.working_stats.value → 数值；字段缺失 / 为空 / 负数 / 非数值 → null；0 是有效数据', () => {
    expect(normalizeWorkTotal({ hof: { working_stats: { value: 123_456, rank: 789 } } })).toBe(123_456);
    expect(normalizeWorkTotal({ hof: { working_stats: { value: '123456', rank: 1 } } })).toBe(123_456);
    expect(normalizeWorkTotal({ hof: { working_stats: { value: 0, rank: null } } })).toBe(0);
    expect(normalizeWorkTotal({ hof: { working_stats: { value: null, rank: null } } })).toBeNull();
    expect(normalizeWorkTotal({ hof: { working_stats: {} } })).toBeNull();
    expect(normalizeWorkTotal({ hof: {} })).toBeNull();
    expect(normalizeWorkTotal({})).toBeNull();
    expect(normalizeWorkTotal({ hof: { working_stats: { value: '', rank: null } } })).toBeNull();
    expect(normalizeWorkTotal({ hof: { working_stats: { value: -5, rank: null } } })).toBeNull();
    expect(normalizeWorkTotal({ hof: { working_stats: { value: 'abc', rank: null } } })).toBeNull();
  });

  it('fetchWorkTotal：走官方 v2 /user/{id}/hof（同一把 key、同一个 comment）；对他人为空时返回 null 不抛', async () => {
    let now = 1_700_000_000_000;
    API._deps = { sleep: (ms: number) => { now += ms; return Promise.resolve(); }, now: () => now };
    API._key = 'test-key';
    const urls: string[] = [];
    vi.stubGlobal('fetch', vi.fn((url: string) => {
      urls.push(url);
      const id = Number(String(url).match(/\/v2\/user\/(\d+)\/hof/)?.[1]);
      const value = id === 42 ? 987_654 : null;                  // 42 号能读到；别人（自己除外）读不到
      return Promise.resolve({ ok: true, json: () => Promise.resolve({ hof: { working_stats: { value, rank: value == null ? null : 3 } } }) });
    }));

    expect(await fetchWorkTotal(42)).toBe(987_654);
    expect(await fetchWorkTotal(777)).toBeNull();                // 规范与线上不一致时不抛，交给编排层计数即停
    expect(await fetchWorkTotal(0)).toBeNull();                  // 非法 id 不发请求
    expect(urls).toHaveLength(2);
    expect(urls[0]).toBe(`${CONFIG.API_BASE}/v2/user/42/hof?key=test-key&comment=TornCompanyHelper`);
    expect(urls[1]).toBe(`${CONFIG.API_BASE}/v2/user/777/hof?key=test-key&comment=TornCompanyHelper`);
  });

  it('接口报错（权限 / key）照常向上抛 ApiError——编排层据此立刻停，不当成「这个人没数据」', async () => {
    let now = 1_700_000_000_000;
    API._deps = { sleep: (ms: number) => { now += ms; return Promise.resolve(); }, now: () => now };
    API._key = 'test-key';
    vi.stubGlobal('fetch', vi.fn(() => Promise.resolve({ ok: true, json: () => Promise.resolve({ error: { code: 7, error: 'Incorrect ID' } }) })));
    await expect(fetchWorkTotal(42)).rejects.toBeInstanceOf(ApiError);
  });
});
