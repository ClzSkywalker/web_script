// 同行岗位基准 · 应用层编排（需求 §12.4）：队列 → 缓存命中/拉取 → 逐岗统计 → 共识编制
// Node 无 IndexedDB → fake-indexeddb；网络层用假 fetch + 假时钟（复用 tests/api.test.ts 的注入点）
import 'fake-indexeddb/auto';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { DB } from '../lib/core/db';
import { API } from '../lib/core/api';
import { benchStarPools, surveyStaffing } from '../lib/app/staffing';
import { companyIdOf } from '../lib/employees';
import { saveStaff } from '../lib/industry';
import type { CompanyStaff, IndustryCompany } from '../lib/industry';

const realDeps = { ...API._deps };

describe('我司 id（需求 §13.3「我司不进自己的基准」的前提）', () => {
  it('v1 company 资料的公司 id：id / ID / company_id 三个字段名都认；都没有 → null', () => {
    expect(companyIdOf({ ID: '1427415', name: 'A' })).toBe(1_427_415);        // v1 多为字符串 + 大写 ID
    expect(companyIdOf({ id: 77, company_type: 38 })).toBe(77);
    expect(companyIdOf({ company_id: 88 })).toBe(88);
    expect(companyIdOf({ id: 0, ID: 5 })).toBe(5);                             // 0 / 负数 / 非整数跳过，继续找下一个字段
    expect(companyIdOf({ id: 'abc', ID: -1, company_id: 1.5 })).toBeNull();
    expect(companyIdOf({})).toBeNull();
    expect(companyIdOf(null)).toBeNull();
    expect(companyIdOf(undefined)).toBeNull();
  });
});

const company = (id: number, capacity: number, weekly: number, hired: number): IndustryCompany => ({
  key: `38:${id}`, typeId: 38, id, name: `C${id}`, rating: 10,
  incomeDaily: Math.round(weekly / 7), incomeWeekly: weekly,
  customersDaily: 0, customersWeekly: 0, hired, capacity, daysOld: 500,
  directorId: 1, directorName: 'D', applicationsAllowed: true, syncedAt: Date.now(),
});

const staffRow = (id: number, mill: number, sales: number, hired = 18): CompanyStaff => ({
  key: `38:${id}`, typeId: 38, companyId: id, ts: Date.now(), capacity: 18, hired,
  positions: {
    'Site Manager': 1, 'Safety Inspector': 1, 'Secretary': 2, 'Sales Executive': sales,
    'Mine Engineer': 1, 'Production Foreman': 1, 'Electrician': 1, 'Mill Operator': mill,
  },
});

/** 官方 /company/{id}/employees 形态（只用到 position.name） */
const empPayload = (positions: string[]) => ({
  employees: positions.map((name, i) => ({ id: 900 + i, name: `E${i}`, position: { id: i + 1, name } })),
});
const miningComposition = (mill: number) => [
  'Site Manager', 'Safety Inspector', 'Secretary', 'Secretary',
  'Sales Executive', 'Sales Executive', 'Sales Executive',
  'Mine Engineer', 'Production Foreman', 'Electrician',
  ...Array.from({ length: mill }, () => 'Mill Operator'),
];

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

describe('surveyStaffing', () => {
  it('名录未同步 → needSync，且不发请求', async () => {
    const res = await surveyStaffing({ typeId: 38, capacity: 18 });
    expect(res.needSync).toBe(true);
    expect(res.sample).toHaveLength(0);
  });

  it('7 天缓存命中时零请求，照样给出共识编制', async () => {
    await DB.putMany('industry_company', [company(1, 18, 300, 18), company(2, 18, 200, 18), company(3, 18, 100, 18)]);
    await saveStaff([staffRow(1, 8, 3), staffRow(2, 8, 3), staffRow(3, 9, 4)]);
    const fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);

    const res = await surveyStaffing({ typeId: 38, capacity: 18 });
    expect(fetchMock).not.toHaveBeenCalled();
    expect(res.sample).toHaveLength(3);
    expect(res.targets['Mill Operator']).toBe(8);          // 中位 8（8/8/9）
    expect(res.targets['Sales Executive']).toBe(3);        // 3/3/4 取中位 3，Σ 恰好 = 18，无余量
    expect(Object.values(res.targets).reduce((a, b) => a + b, 0)).toBe(18);
    expect(res.confidence.level).toBe('low');              // 3 家 < 5 家
  });

  it('没有缓存时逐家拉取（1 家 1 次请求）并落盘；未满编的公司不拉也不进队列', async () => {
    await DB.putMany('industry_company', [
      company(1, 18, 300, 18),
      company(2, 18, 200, 18),
      company(3, 18, 100, 17),        // 17/18：未满编 → 不进队列，也不发请求
    ]);
    let now = 1_700_000_000_000;
    API._deps = { sleep: (ms: number) => { now += ms; return Promise.resolve(); }, now: () => now };
    API._key = 'test-key';
    const calls: string[] = [];
    vi.stubGlobal('fetch', vi.fn((url: string) => {
      calls.push(String(url));
      return Promise.resolve({ ok: true, json: () => Promise.resolve(empPayload(miningComposition(8))) });
    }));

    const res = await surveyStaffing({ typeId: 38, capacity: 18, force: true });
    expect(calls).toHaveLength(2);                                   // 17/18 那家不进队列
    expect(res.sample.map((s) => s.id).sort()).toEqual([1, 2]);
    expect(res.unfilled).toBe(1);
    expect(res.pool).toBe(2);                                        // 合格池 = 2（先筛后取）
    expect(res.targets['Mill Operator']).toBe(8);
    expect(Object.values(res.targets).reduce((a, b) => a + b, 0)).toBe(18);

    const saved = await DB.getAll<CompanyStaff>('industry_company_staff');
    expect(saved.map((r) => r.companyId).sort()).toEqual([1, 2]);       // 采样落盘（下次零请求）
  });

  it('只取同容量：不同容量档的公司不进样本', async () => {
    await DB.putMany('industry_company', [company(1, 18, 300, 18), company(2, 20, 900, 20)]);
    await saveStaff([staffRow(1, 8, 3)]);
    const res = await surveyStaffing({ typeId: 38, capacity: 18 });
    expect(res.sample.map((s) => s.id)).toEqual([1]);
    expect(res.cohortSize).toBe(1);
  });

  it('名单过期重拉时，不抹掉排班调研已取到的属性总量（同一个人、7 天内仍新鲜的沿用）', async () => {
    await DB.putMany('industry_company', [company(1, 18, 300, 18)]);
    const now = Date.now();
    const day = 86_400_000;
    await saveStaff([{
      ...staffRow(1, 8, 3), ts: now - 8 * day,                      // 名单已过期 → 这次会重拉
      seats: Array.from({ length: 18 }, (_, i) => ({ id: 900 + i, position: 'Mill Operator', total: null, at: 0 })).map((s, i) => (
        i === 0 ? { ...s, total: 111_000, at: now - day }            // 900：1 天前取的 → 沿用
          : i === 2 ? { ...s, total: 333_000, at: now - 8 * day }    // 902：总量也过期了 → 不沿用
            : i === 5 ? { ...s, total: 222_000, at: now - day }      // 905：沿用
              : s)),
    }]);
    let clock = 1_700_000_000_000;
    API._deps = { sleep: (ms: number) => { clock += ms; return Promise.resolve(); }, now: () => clock };
    API._key = 'test-key';
    vi.stubGlobal('fetch', vi.fn(() => Promise.resolve({ ok: true, json: () => Promise.resolve(empPayload(miningComposition(8))) })));

    const res = await surveyStaffing({ typeId: 38, capacity: 18 });
    expect(res.sample).toHaveLength(1);
    expect(res.targets['Mill Operator']).toBe(8);
    const saved = (await DB.getAll<CompanyStaff>('industry_company_staff'))[0];
    expect(saved?.seats).toHaveLength(18);
    const byId = new Map(saved?.seats?.map((s) => [s.id, s]));
    expect(byId.get(900)).toMatchObject({ position: 'Site Manager', total: 111_000 });   // 岗位取自新名单，总量沿用旧的
    expect(byId.get(905)).toMatchObject({ total: 222_000 });
    expect(byId.get(902)).toMatchObject({ total: null });                                 // 过期的总量不当新鲜数据用
    expect(byId.get(901)).toMatchObject({ total: null });
  });
});

describe('surveyStaffing · 星级口径（需求 §13.3）', () => {
  const starred = (id: number, rating: number, weekly: number): IndustryCompany => ({ ...company(id, 18, weekly, 18), rating });

  /** 假时钟 + 假网络；返回收到的 URL 列表（每家 1 次请求） */
  function online(): string[] {
    let now = 1_700_000_000_000;
    API._deps = { sleep: (ms: number) => { now += ms; return Promise.resolve(); }, now: () => now };
    API._key = 'test-key';
    const calls: string[] = [];
    vi.stubGlobal('fetch', vi.fn((url: string) => {
      calls.push(String(url));
      return Promise.resolve({ ok: true, json: () => Promise.resolve(empPayload(miningComposition(8))) });
    }));
    return calls;
  }

  it('同星池够 5 家：只用同星；收入更高的别星公司不进样本、也不发请求', async () => {
    await DB.putMany('industry_company', [
      ...[1, 2, 3, 4, 5].map((i) => starred(i, 8, 500 - i)),
      ...[6, 7, 8].map((i) => starred(i, 10, 9000 - i)),
    ]);
    const calls = online();

    const res = await surveyStaffing({ typeId: 38, capacity: 18, rating: 8, force: true });
    expect(res.scope).toEqual({ rating: 8, widen: 0, excludeId: null, widened: false, sameStar: 5, pool: 5 });
    expect(res.sample.map((s) => s.id).sort()).toEqual([1, 2, 3, 4, 5]);
    expect(calls).toHaveLength(5);                                   // 10★ 的三家不拉
    expect(res.stars).toEqual([{ rating: 8, pool: 5 }, { rating: 10, pool: 3 }]);
    expect(res.pool).toBe(5);
  });

  it('同星池不足 5 家：放宽到相邻 1 星并标注；同星优先，再用相邻星按周收入补', async () => {
    await DB.putMany('industry_company', [
      starred(1, 8, 500), starred(2, 8, 400),
      starred(3, 9, 900), starred(4, 9, 800), starred(5, 7, 300),
      starred(6, 10, 9999),                                          // 隔 2 星：不在放宽范围
    ]);
    const calls = online();

    const res = await surveyStaffing({ typeId: 38, capacity: 18, rating: 8, force: true });
    expect(res.scope).toEqual({ rating: 8, widen: 1, excludeId: null, widened: true, sameStar: 2, pool: 5 });
    expect(res.sample.map((s) => s.id)).toEqual([1, 2, 3, 4, 5]);    // 同星两家先，再 9★ / 7★ 按周收入
    expect(calls).toHaveLength(5);
  });

  it('我司不进自己的基准：池、星级档计数、样本都不含我司', async () => {
    await DB.putMany('industry_company', [starred(1, 8, 500), starred(2, 8, 400)]);
    const calls = online();

    const res = await surveyStaffing({ typeId: 38, capacity: 18, rating: 8, excludeId: 1, force: true });
    expect(res.scope).toEqual({ rating: 8, widen: 0, excludeId: 1, widened: false, sameStar: 1, pool: 1 });   // 相邻星也没有 → 不算放宽
    expect(res.sample.map((s) => s.id)).toEqual([2]);
    expect(calls).toHaveLength(1);
    expect(res.stars).toEqual([{ rating: 8, pool: 1 }]);             // 星级档的「池」同样不含我司
  });

  it('逐公司缓存跨星级档复用：换到相邻档只补没采过的公司', async () => {
    await DB.putMany('industry_company', [
      ...[1, 2, 3, 4, 5].map((i) => starred(i, 8, 500 - i)),
      ...[6, 7, 8].map((i) => starred(i, 9, 900 - i)),
    ]);
    await saveStaff([1, 2, 3, 4, 5].map((i) => staffRow(i, 8, 3)));   // 8★ 五家已有 7 天内缓存
    const calls = online();

    const same = await surveyStaffing({ typeId: 38, capacity: 18, rating: 8 });     // 不 force：全部命中缓存
    expect(calls).toHaveLength(0);
    expect(same.scope).toMatchObject({ rating: 8, widened: false });

    const next = await surveyStaffing({ typeId: 38, capacity: 18, rating: 9 });     // 9★ 只有 3 家 → 放宽到 8–10★
    expect(calls).toHaveLength(3);                                  // 只拉 3 家 9★；8★ 五家吃缓存
    expect(next.scope).toMatchObject({ rating: 9, widened: true, sameStar: 3, pool: 8 });
    expect(next.sample.map((s) => s.id)).toEqual([6, 7, 8, 1, 2, 3, 4, 5]);         // 同星三家先，再相邻星按周收入
  });

  it('benchStarPools：0 请求给出每档池子与口径；名录未同步返回 null', async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);
    expect(await benchStarPools(38, 18)).toBeNull();

    await DB.putMany('industry_company', [starred(1, 8, 500), starred(2, 8, 400), starred(3, 9, 50), starred(4, 10, 9999), starred(5, 10, 9998)]);
    const eight = await benchStarPools(38, 18, { rating: 8 });
    expect(eight?.stars).toEqual([{ rating: 8, pool: 2 }, { rating: 9, pool: 1 }, { rating: 10, pool: 2 }]);
    expect(eight?.scope).toEqual({ rating: 8, widen: 1, excludeId: null, widened: true, sameStar: 2, pool: 3 });   // 只放宽到 9★；10★ 隔 2 星不进
    expect((await benchStarPools(38, 18))?.scope).toEqual({ rating: null, widen: 0, excludeId: null, widened: false, sameStar: 5, pool: 5 });
    expect(fetchMock).not.toHaveBeenCalled();
  });
});
