// 同行岗位基准 · 应用层编排（需求 §12.4）：队列 → 缓存命中/拉取 → 逐岗统计 → 共识编制
// Node 无 IndexedDB → fake-indexeddb；网络层用假 fetch + 假时钟（复用 tests/api.test.ts 的注入点）
import 'fake-indexeddb/auto';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { DB } from '../lib/core/db';
import { API } from '../lib/core/api';
import { surveyStaffing } from '../lib/app/staffing';
import { saveStaff } from '../lib/industry';
import type { CompanyStaff, IndustryCompany } from '../lib/industry';

const realDeps = { ...API._deps };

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
});
