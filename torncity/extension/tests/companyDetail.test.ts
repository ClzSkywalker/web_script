import { describe, expect, it, vi } from 'vitest';
import {
  buildDetailRows, detailDiff, detailRank, fillCompanyWorkStats, loadCompanyDetail,
  lowerMedian, type CompanyDetailDeps,
} from '../lib/app/companyDetail';
import { normalizeCompanyProfile, normalizeSeats, normalizeWorkStats } from '../lib/industry';
import type { CompanyStaff, IndustryCompany } from '../lib/industry';
import { must } from './must';

const profileRaw = (extended = false) => ({
  id: 120095, name: 'DeepCore Mining', image: '', type: { id: 38, name: 'Mining Corporation' },
  rating: 10, days_old: 612, created_at: 1744329600,
  employees: { hired: 18, capacity: 18 }, income: { daily: 86100000, weekly: 602700000 },
  customers: { daily: 601, weekly: 4203 }, applications_allowed: false,
  director: { id: 1, name: 'Graystone', status: 'Online', last_action: { timestamp: 1760000000 } },
  ...(extended ? { funds: 564800000, popularity: 57, efficiency: 92, environment: 92, value: 15160000000, trains: 3 } : {}),
});

const localRow = (id: number, weekly: number): IndustryCompany => ({
  key: `38:${id}`, typeId: 38, id, name: `Co ${id}`, rating: 8,
  incomeDaily: weekly / 7, incomeWeekly: weekly, customersDaily: 10, customersWeekly: 70,
  hired: 18, capacity: 18, daysOld: 100, directorId: 1, directorName: 'D',
  applicationsAllowed: false, syncedAt: Date.now(),
});

describe('公司详情 · 字段映射（需求 §3.5 V1 / V6 / V7）', () => {
  it('他司 profile 没有 Extended 块，Extended 字段为 null 不猜值', () => {
    const p = must(normalizeCompanyProfile(profileRaw(false), 1000));
    expect(p.extended).toBeNull();
    expect(p.incomeWeekly).toBe(602700000);
    expect(p.director?.name).toBe('Graystone');
  });

  it('真实 v2 响应包了一层 { profile: {...} }；director.status 是对象不是字符串', () => {
    const p = must(normalizeCompanyProfile({ profile: {
      ...profileRaw(false), director: { id: 1, name: 'D', status: { state: 'Okay', description: 'Fine', color: 'green' },
        last_action: { timestamp: 1760000000 } },
    } }, 1000));
    expect(p.id).toBe(120095);
    expect(p.incomeWeekly).toBe(602700000);
    expect(p.director?.status).toBe('Okay');
    expect(p.director?.lastAction).toBe(1760000000);
  });

  it('我司同一端点自动带出 Extended，走同一份映射', () => {
    const p = must(normalizeCompanyProfile(profileRaw(true), 1000));
    expect(must(p.extended).funds).toBe(564800000);
    expect(p.extended?.efficiency).toBe(92);
    expect(p.extended?.upgrades).toBeNull();
  });

  it('名单骨架只有 days/last/state，Full 才有 stats/eff/wage/负分量', () => {
    const base = { typeId: 38, companyId: 120095, capacity: 18, ts: 1000 };
    const other = normalizeSeats({ employees: [
      { id: 1, name: 'A', position: { name: 'Mill Operator' }, days_in_company: 21,
        last_action: { timestamp: 1700000000 }, status: { state: 'Hospital', description: 'In hospital' } },
    ] }, base);
    expect(must(other.seats)[0]).toMatchObject({ name: 'A', days: 21, last: 1700000000, state: 'Hospital', total: null, at: 0 });
    expect(other.seats?.[0].stats).toBeUndefined();

    const mine = normalizeSeats({ employees: [
      { id: 2, name: 'B', position: { name: 'Secretary' }, days_in_company: 400,
        status: { state: 'Online' }, stats: { manual_labor: 154504, intelligence: 278853, endurance: 303424 },
        effectiveness: { total: 264, inactive: 5 }, wage: 12400, value: 0 },
    ] }, base);
    const seat = must(mine.seats)[0];
    expect(seat.total).toBe(736781);
    expect(seat.at).toBe(1000);
    expect(seat.stats).toEqual({ manual_labor: 154504, intelligence: 278853, endurance: 303424 });
    expect(seat.neg).toEqual({ inactive: 5 });
    expect(seat.wage).toBe(12400);
    expect(seat.value).toBe(0);   // 0 由视图按「—」展示，映射层不吞掉
  });

  it('hof 的 value/rank 同时取出；映射层保留 0，公司详情层当无数据', () => {
    expect(normalizeWorkStats({ hof: { working_stats: { value: 740047, rank: 3213 } } })).toEqual({ total: 740047, rank: 3213 });
    expect(normalizeWorkStats({ hof: { working_stats: { value: 0, rank: null } } })).toEqual({ total: 0, rank: null });
    const { agg } = buildDetailRows([{ id: 1, position: 'A', total: 0, at: Date.now(), name: 'a' }], false);
    expect(agg.n).toBe(0);
  });
});

describe('公司详情 · 纯计算', () => {
  it('下中位数 / 强弱档 / 前 1/3 阈值与排班调研同口径', () => {
    expect(lowerMedian([700, 400, 600, 500])).toBe(500);
    const t = Date.now() / 1000;
    const seats = [
      { id: 1, position: 'A', total: 700, at: 1, name: 'a', days: 5, last: t - 100 },
      { id: 2, position: 'B', total: 600, at: 1, name: 'b', days: 40, last: t - 90000 },
      { id: 3, position: 'C', total: 500, at: 1, name: 'c', days: 20, last: t - 10 },
      { id: 4, position: 'D', total: 400, at: 1, name: 'd', days: 100, last: t - 100 },
      { id: 5, position: 'E', total: null, at: 0, name: 'e', days: 3, last: t - 100 },
    ];
    const { rows, agg } = buildDetailRows(seats, false);
    expect(agg.n).toBe(4);
    expect(agg.median).toBe(500);
    expect(agg.mean).toBe(550);
    expect(agg.threshold).toBe(600);
    expect(agg.inactive).toBe(1);
    expect(agg.newHires).toBe(3);
    expect(rows[0].tier).toBe('high');
    expect(rows[3].tier).toBe('low');
    expect(rows[4].tier).toBeNull();
  });

  it('他司行绝不外泄工资 / 效能 / 三项分项 / 公司价值（安全门控）', () => {
    const seat = {
      id: 1, position: 'A', total: 700, at: Date.now(), name: 'a',
      stats: { manual_labor: 100, intelligence: 200, endurance: 400 },
      eff: 264, neg: { inactive: 5 }, wage: 12400, value: 0,
    };
    const other = buildDetailRows([seat], false).rows[0];
    expect(other.stats).toBeNull();
    expect(other.eff).toBeNull();
    expect(other.neg).toEqual({});
    expect(other.wage).toBeNull();
    expect(other.value).toBeNull();

    const mine = buildDetailRows([seat], true).rows[0];
    expect(mine.eff).toBe(264);
    expect(mine.wage).toBe(12400);
    expect(mine.value).toBe(0);   // 0 保留，由视图按「—」展示
  });

  it('Δ = 我司目标 − 他司现员，配色语义与基准卡一致', () => {
    const diff = detailDiff({ 'Mill Operator': 8, 'Sales Executive': 2 }, { 'Mill Operator': 8, 'Sales Executive': 3 }, ['Mill Operator', 'Sales Executive']);
    expect(diff[0].delta).toBe(0);
    expect(diff[1].delta).toBe(1);
    expect(detailDiff({ A: 3 }, { A: 1 }, ['A'])[0].delta).toBe(-2);
  });

  it('行业排名 / 分位 / 环比只用本地名录', () => {
    const list = [localRow(1, 500), localRow(2, 300), localRow(3, 100)];
    const prev = [localRow(1, 400), localRow(2, 300), localRow(3, 100)];
    const rank = detailRank(2, list, prev, null);
    expect(rank).toEqual({ rank: 2, total: 3, pct: 34, incomeDelta: 0 });
    expect(detailRank(9, list, prev, null).rank).toBeNull();
  });
});

describe('公司详情 · 编排（可中断 / 缓存优先）', () => {
  it('逐人补 WS 可中断，连续 5 次取不到即停，已采保留并落盘', async () => {
    const staff: CompanyStaff = {
      key: '38:1', typeId: 38, companyId: 1, ts: Date.now(), capacity: 7, hired: 7,
      positions: {}, seats: [1, 2, 3, 4, 5, 6, 7].map((id) => ({ id, position: 'A', total: null, at: 0 })),
    };
    const save = vi.fn(() => Promise.resolve());
    const deps = {
      fetchStats: vi.fn((id: number) => Promise.resolve(id <= 2 ? { total: 100 * id, rank: id } : { total: null, rank: null })),
      save,
    } as unknown as CompanyDetailDeps;
    const res = await fillCompanyWorkStats({ staff, typeId: 38, signal: new AbortController().signal }, deps);
    expect(res.truncated).toBe(true);
    expect(res.stopReason).toContain('连续 5 次');
    expect(must(staff.seats)[0].total).toBe(100);
    expect(save).toHaveBeenCalled();
  });

  it('中断后不继续发请求', async () => {
    const ac = new AbortController();
    const staff: CompanyStaff = {
      key: '38:2', typeId: 38, companyId: 2, ts: Date.now(), capacity: 2, hired: 2, positions: {},
      seats: [{ id: 11, position: 'A', total: null, at: 0 }, { id: 12, position: 'B', total: null, at: 0 }],
    };
    const fetchStats = vi.fn(() => { ac.abort(); return Promise.resolve({ total: 100, rank: 1 }); });
    const deps = { fetchStats, save: vi.fn(() => Promise.resolve()) } as unknown as CompanyDetailDeps;
    const res = await fillCompanyWorkStats({ staff, typeId: 38, signal: ac.signal }, deps);
    expect(res.requests).toBe(1);
    expect(res.stopReason).toBe('已中断');
  });

  it('冷启动取档案 + 名单，缓存命中后 0 请求', async () => {
    let savedStaff: CompanyStaff | null = null;
    const deps = {
      fetchProfile: vi.fn(() => Promise.resolve(must(normalizeCompanyProfile(profileRaw(true), Date.now())))),
      fetchSeats: vi.fn((): Promise<CompanyStaff> => Promise.resolve({ key: '38:98594', typeId: 38, companyId: 98594, ts: Date.now(), capacity: 18, hired: 18, positions: {}, seats: [] })),
      fetchStats: vi.fn(() => Promise.resolve({ total: null, rank: null })),
      findLocal: vi.fn(() => Promise.resolve(null)),
      companies: vi.fn(() => Promise.resolve([])),
      prevCompanies: vi.fn(() => Promise.resolve([])),
      staffCache: vi.fn(() => Promise.resolve(savedStaff ? [savedStaff] : [])),
      save: vi.fn((rows: CompanyStaff[]) => { savedStaff = rows[0]; return Promise.resolve(); }),
      targets: vi.fn(() => Promise.resolve(null)),
      consensus: vi.fn(() => Promise.resolve(null)),
    } satisfies CompanyDetailDeps;
    const first = await loadCompanyDetail({ companyId: 98594 }, deps);
    expect(first.requests).toBe(2);
    expect(first.isMine).toBe(true);
    const second = await loadCompanyDetail({ companyId: 98594 }, deps);
    expect(second.requests).toBe(0);
    expect(second.isMine).toBe(true);
  });

  it('异行业不取编制目标、不出「与我司编制差异」；同行业才对比', async () => {
    const deps = {
      fetchProfile: vi.fn(() => Promise.resolve(must(normalizeCompanyProfile({ profile: profileRaw(false) }, Date.now())))),
      fetchSeats: vi.fn((): Promise<CompanyStaff> => Promise.resolve({ key: '38:128398', typeId: 38, companyId: 128398, ts: Date.now(), capacity: 15, hired: 1, positions: {}, seats: [] })),
      fetchStats: vi.fn(() => Promise.resolve({ total: null, rank: null })),
      findLocal: vi.fn(() => Promise.resolve(localRow(128398, 100))),
      companies: vi.fn(() => Promise.resolve([localRow(128398, 100)])),
      prevCompanies: vi.fn(() => Promise.resolve([localRow(128398, 90)])),
      staffCache: vi.fn(() => Promise.resolve([])),
      save: vi.fn(() => Promise.resolve()),
      targets: vi.fn(() => Promise.resolve({ 'Mill Operator': 8 })),
      consensus: vi.fn(() => Promise.resolve(null)),
    } satisfies CompanyDetailDeps;
    const other = await loadCompanyDetail({ companyId: 128398, myTypeId: 15 }, deps);
    expect(other.sameType).toBe(false);
    expect(other.targets).toBeNull();
    expect(deps.targets).not.toHaveBeenCalled();
    const same = await loadCompanyDetail({ companyId: 128398, myTypeId: 38 }, deps);
    expect(same.sameType).toBe(true);
    expect(same.targets).toEqual({ 'Mill Operator': 8 });
  });
});
