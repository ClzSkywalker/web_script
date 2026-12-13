// 挖人模块单测：条件序列化 / 自定义谓词 / job 分类 / 排序 / 预估 / 扫描状态机
// 依据 docs/挖人/技术文档.md §12
// 测试替身按接口返回 Promise，方法体里没有 await：require-await 在此文件不适用
/* eslint-disable @typescript-eslint/require-await */
import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import {
  buildFilters, buildSearchPath, classifyJob, isSysEmpty, needsJob, needsProfile, normalizeIcons, parseIdQuery, passCustom,
  chooseFlag, passSysLocal,
  coverage, estimateScan, tenureDays, sortCompanyCandidates, sortRows, toCsv, buildPitch, pagesScanned,
  ICON_SPRITE_PITCH, iconLevel, iconOffset, pickMessageSends, fetchRecentSends, lastRatingSettlement,
  diffRuns, fmtDelta, filterCompanies,
  dayStartMs, prunePitched,
  passCompanyFree, runScan,
  type Candidate, type CustomFilter, type PoolRow, type ResultRow, type ScanDeps, type SysFilter,
} from '../lib/headhunt';
import { emptyCompanyFilter, emptyCustom, emptySys, type Employee, type SearchUser } from '../lib/headhunt';
import { API } from '../lib/core/api';

const sys = (patch: Partial<SysFilter> = {}): SysFilter => ({ ...emptySys(), ...patch });
const custom = (patch: Partial<CustomFilter> = {}): CustomFilter => ({ ...emptyCustom(), ...patch });

describe('buildFilters', () => {
  it('空条件返回空数组（用于拦截全空搜索）', () => {
    expect(buildFilters(sys())).toEqual([]);
    expect(isSysEmpty(sys())).toBe(true);
    expect(isSysEmpty(sys({ name: 'abc' }))).toBe(false);
  });

  it('在职三种语义都落到 notInCompany，能表达的才下推', () => {
    expect(buildFilters(sys({ company: 'not' }))).toContain('notInCompany');
    expect(buildFilters(sys({ company: 'none' }))).toContain('notInCompany');
    expect(buildFilters(sys({ company: 'job' }))).toContain('notInCompany');
    expect(buildFilters(sys({ company: 'in' }))).toContain('inCompany');
  });

  it('区间与动态比较按官方 pattern 生成', () => {
    const f = buildFilters(sys({ levelMin: 20, levelMax: 90, ageMin: 300, ageMax: 1000, offencesMin: 5, offencesMax: 50 }));
    expect(f).toContain('level:>=:20');
    expect(f).toContain('level:<=:90');
    expect(f).toContain('daysOld:>=:300');
    expect(f).toContain('daysOld:<=:1000');
    expect(f).toContain('offences:>=:5');
    expect(f).toContain('offences:<=:50');
  });

  it('旅行占掉唯一旗标名额时，帮派与婚姻都由本地判', () => {
    const s = sys({ faction: 'ids', factionIds: [1, 2, 3], married: 'yes', travel: 'yes', gender: 'male', active: 'day' });
    const f = buildFilters(s);
    expect(f).toContain('traveling');
    expect(f).toContain('male');
    expect(f).toContain('lastActionDayAgo');
    expect(f).not.toContain('factions:1;2;3');
    expect(f).not.toContain('married');
    expect(passSysLocal({ icons: [{ id: 8, title: 'Married' }], factionId: 2 }, s)).toBe(true);
    expect(passSysLocal({ icons: [{ id: 6, title: 'Male' }], factionId: 2 }, s)).toBe(false);
    expect(passSysLocal({ icons: [{ id: 8, title: 'Married' }], factionId: 9 }, s)).toBe(false);
  });
});

describe('buildSearchPath', () => {
  it('无名搜索用 cursor，有名字用 offset', () => {
    expect(buildSearchPath(sys({ company: 'not' }), 'abc')).toContain('cursor=abc');
    const named = buildSearchPath(sys({ name: 'kwan' }), 'abc', 25);
    expect(named).toContain('name=kwan');
    expect(named).toContain('offset=25');
    expect(named).not.toContain('cursor=');
  });
});

describe('lastRatingSettlement（星级结算点）', () => {
  it('周二 → 取上一个周日 18:10 UTC', () => {
    const tue = Date.UTC(2026, 11, 1, 3, 0, 0);            // 2026-12-01 周二
    expect(new Date(lastRatingSettlement(tue)).toISOString()).toBe('2026-11-29T18:10:00.000Z');
  });

  it('周日 17:00（结算前）→ 仍是上一个周日', () => {
    const sun = Date.UTC(2026, 11, 6, 17, 0, 0);
    expect(new Date(lastRatingSettlement(sun)).toISOString()).toBe('2026-11-29T18:10:00.000Z');
  });

  it('周日 18:30（结算后）→ 就是今天这个点', () => {
    const sun = Date.UTC(2026, 11, 6, 18, 30, 0);
    expect(new Date(lastRatingSettlement(sun)).toISOString()).toBe('2026-12-06T18:10:00.000Z');
  });
});

describe('parseIdQuery', () => {
  it('只认数字串：任意分隔符，去重保序', () => {
    expect(parseIdQuery('4033481, 1234567 4033481\n99')).toEqual([4033481, 1234567, 99]);
    expect(parseIdQuery('abc')).toEqual([]);
    expect(parseIdQuery('0 0 -5')).toEqual([]);
  });

  it('填了 UID 就不算「系统条件全空」（否则会被拦截条挡住）', () => {
    expect(isSysEmpty(sys({ ids: '4033481' }))).toBe(false);
    expect(isSysEmpty(sys())).toBe(true);
  });
});

describe('passCustom', () => {
  const ctx = { mine: new Set([7]), seen: new Set([8]) };

  it('缺失字段判不过，不猜', () => {
    expect(passCustom({ playerId: 1 }, custom({ wsMin: 1000 }), ctx)).toBe(false);
    expect(passCustom({ playerId: 1 }, custom({ xanMax: 1 }), ctx)).toBe(false);
  });

  it('排除「最近 N 天联系过」：默认 3 天，边界按 24h 算', () => {
    const day = 86_400_000;
    const now = 1_700_000_000_000;
    const c = { mine: new Set<number>(), seen: new Set<number>(), now };
    const f = custom();                                   // 不传 = 默认值（3 天）
    expect(f.contactedWithinDays).toBe(3);
    expect(passCustom({ playerId: 1, contactedAt: now - 2 * day }, f, c)).toBe(false);
    expect(passCustom({ playerId: 1, contactedAt: now - 3 * day }, f, c)).toBe(true);
    expect(passCustom({ playerId: 1, contactedAt: now - 10 * day }, f, c)).toBe(true);
    expect(passCustom({ playerId: 1, contactedAt: null }, f, c)).toBe(true);
    expect(passCustom({ playerId: 1 }, f, c)).toBe(true);  // 老池子没有这个字段也算没联系过
    // 关掉 = 不限
    expect(passCustom({ playerId: 1, contactedAt: now - 1000 }, custom({ contactedWithinDays: null }), c)).toBe(true);
    // 改成 7 天：2 天前与 5 天前都挡，8 天前放行
    expect(passCustom({ playerId: 1, contactedAt: now - 2 * day }, custom({ contactedWithinDays: 7 }), c)).toBe(false);
    expect(passCustom({ playerId: 1, contactedAt: now - 5 * day }, custom({ contactedWithinDays: 7 }), c)).toBe(false);
    expect(passCustom({ playerId: 1, contactedAt: now - 8 * day }, custom({ contactedWithinDays: 7 }), c)).toBe(true);
  });

  it('WS 上下限、屏蔽职业、排除项', () => {
    const ok = { playerId: 1, ws: 50000, jobKind: 'system' as const, jobName: 'Education' };
    expect(passCustom(ok, custom({ wsMin: 40000, wsMax: 60000 }), ctx)).toBe(true);
    expect(passCustom(ok, custom({ banJobs: ['Education'] }), ctx)).toBe(false);
    expect(passCustom({ playerId: 7, ws: 1, jobKind: 'none', jobName: '' }, custom({ excludeMine: true }), ctx)).toBe(false);
    expect(passCustom({ playerId: 8, ws: 1, jobKind: 'none', jobName: '' }, custom({ excludeHistory: true }), ctx)).toBe(false);
  });

  it('日均 Xan 区间由池子的 xantaken/age 推出', () => {
    const xan = 1.5;
    expect(passCustom({ playerId: 2, ws: 1, xan }, custom({ xanMax: 2 }), ctx)).toBe(true);
    expect(passCustom({ playerId: 2, ws: 1, xan }, custom({ xanMax: 1 }), ctx)).toBe(false);
    expect(passCustom({ playerId: 2, ws: 1, xan }, custom({ xanMin: 2 }), ctx)).toBe(false);
    expect(passCustom({ playerId: 2, ws: 1, xan }, custom({ xanMin: 1, xanMax: 2 }), ctx)).toBe(true);
    expect(passCustom({ playerId: 3, ws: 1, xan: 0 }, custom({ xanMax: 0.5 }), ctx)).toBe(true);
  });

  it('连续活跃区间（含上限）：直接用官方 activestreak 读数，不做二次处理', () => {
    expect(passCustom({ playerId: 4, ws: 1, streak: 30 }, custom({ streakMin: 20 }), ctx)).toBe(true);
    expect(passCustom({ playerId: 4, ws: 1, streak: 30 }, custom({ streakMax: 10 }), ctx)).toBe(false);
    expect(passCustom({ playerId: 4, ws: 1, streak: 30 }, custom({ streakMin: 10, streakMax: 40 }), ctx)).toBe(true);
    expect(passCustom({ playerId: 4, ws: 1 }, custom({ streakMax: 40 }), ctx)).toBe(false);
    // 边界就是读数本身：30 ≥ 30 过，30 < 31 不过（没有「今天不算」的一减）
    expect(passCustom({ playerId: 4, ws: 1, streak: 30 }, custom({ streakMin: 30 }), ctx)).toBe(true);
    expect(passCustom({ playerId: 4, ws: 1, streak: 30 }, custom({ streakMin: 31 }), ctx)).toBe(false);
  });
});

describe('classifyJob / needs*', () => {
  it('null → none，type:job → system，type:company → company', () => {
    expect(classifyJob(null).kind).toBe('none');
    expect(classifyJob({ type: 'job', name: 'Army', position: 'Private' })).toMatchObject({ kind: 'system', name: 'Army' });
    expect(classifyJob({ type: 'company', id: 9, name: 'Ore', position: 'Miner', days_in_company: 12 }))
      .toMatchObject({ kind: 'company', companyId: 9, daysInCompany: 12 });
  });

  it('只有设了屏蔽才需要 job；只有 Xan/连活/未下推的旅行才需要 profile', () => {
    expect(needsJob(sys(), custom())).toBe(false);
    expect(needsJob(sys(), custom({ banJobs: ['Army'] }))).toBe(true);
    // 「仅无业 / 仅系统职业」仍要 job 才能显示具体职业名（1 请求/人）
    expect(needsJob(sys({ company: 'none' }), custom())).toBe(true);
    expect(needsProfile(custom())).toBe(false);
    expect(needsProfile(custom({ streakMin: 10 }))).toBe(true);
    // 状态条件不额外要 profile：旅行占旗标位，住院/监狱走 icons
    expect(needsProfile(custom())).toBe(false);
  });

  it('图标取 id/title/description，坏数据丢弃', () => {
    expect(normalizeIcons([{ id: 1, title: 'Male', description: null }, { title: 'x' }, null]))
      .toEqual([{ id: 1, title: 'Male', description: null }]);
    expect(normalizeIcons([{ id: 8, title: 'Married', description: 'To Kitty' }])[0].description).toBe('To Kitty');
  });

  it('旗标组一次只下推一个，其余的本地判', () => {
    // 三个「不在」：旅行优先下推（只有它需要 profile），住院/监狱走 icons
    const t1 = buildFilters(sys({ travel: 'no', hospital: 'no', jail: 'no' }));
    expect(t1).toContain('notTraveling');
    expect(t1.filter((x) => ['traveling', 'notTraveling', 'inHospital', 'notInHospital', 'inJail', 'notInJail'].includes(x))).toHaveLength(1);
    // 用户实际报错的组合：不在玩家公司 + 三个「不在」→ 只带 notTraveling
    const t2 = buildFilters(sys({ company: 'not', travel: 'no', hospital: 'no', jail: 'no' }));
    expect(t2).toEqual(['notTraveling']);
    expect(chooseFlag(sys({ company: 'not', travel: 'no' }))).toBe('travel');
    // 没有旅行条件时，公司在场就下推公司
    expect(buildFilters(sys({ company: 'in', married: 'yes', jail: 'no' }))).toEqual(['inCompany']);
    // 只有单身/已婚这种单一旗标时直接下推
    expect(buildFilters(sys({ married: 'yes' }))).toEqual(['married']);
    // 本地判：非旗标条件不占名额
    expect(buildFilters(sys({ company: 'in', gender: 'male', active: 'day', levelMin: 20 })))
      .toEqual(['inCompany', 'male', 'lastActionDayAgo', 'level:>=:20']);
  });

  it('未下推的公司/帮派/住院/监狱在本地判', () => {
    const s = sys({ company: 'not', travel: 'no', faction: 'out', hospital: 'no', jail: 'no' });
    const free = { icons: [{ id: 6, title: 'Male' }], factionId: 0 };
    expect(passSysLocal(free, s)).toBe(true);
    expect(passSysLocal({ icons: [{ id: 27, title: 'Company' }], factionId: 0 }, s)).toBe(false);
    expect(passSysLocal({ icons: [], factionId: 99 }, s)).toBe(false);
    expect(passSysLocal({ icons: [{ id: 12, title: 'Hospital' }], factionId: 0 }, s)).toBe(false);
    // 系统职业（Job 图标）算「不在玩家公司」，但不是「无业」
    const sysJobOnly = sys({ company: 'none', travel: 'no' });
    expect(passSysLocal({ icons: [{ id: 26, title: 'Job' }] }, sysJobOnly)).toBe(false);
  });

  it('图标取 id/title/description，坏数据丢弃', () => {
    expect(normalizeIcons([{ id: 1, title: 'Male', description: null }, { title: 'x' }, null]))
      .toEqual([{ id: 1, title: 'Male', description: null }]);
    expect(normalizeIcons([{ id: 8, title: 'Married', description: 'To Kitty' }])[0].description).toBe('To Kitty');
  });

  it('旗标组一次只下推一个，其余的本地判', () => {
    // 三个「不在」：旅行优先下推（只有它需要 profile），住院/监狱走 icons
    const t1 = buildFilters(sys({ travel: 'no', hospital: 'no', jail: 'no' }));
    expect(t1).toContain('notTraveling');
    expect(t1.filter((x) => ['traveling', 'notTraveling', 'inHospital', 'notInHospital', 'inJail', 'notInJail'].includes(x))).toHaveLength(1);
    // 用户实际报错的组合：不在玩家公司 + 三个「不在」→ 只带 notTraveling
    const t2 = buildFilters(sys({ company: 'not', travel: 'no', hospital: 'no', jail: 'no' }));
    expect(t2).toEqual(['notTraveling']);
    expect(chooseFlag(sys({ company: 'not', travel: 'no' }))).toBe('travel');
    // 没有旅行条件时，公司在场就下推公司
    expect(buildFilters(sys({ company: 'in', married: 'yes', jail: 'no' }))).toEqual(['inCompany']);
    // 只有单身/已婚这种单一旗标时直接下推
    expect(buildFilters(sys({ married: 'yes' }))).toEqual(['married']);
    // 本地判：非旗标条件不占名额
    expect(buildFilters(sys({ company: 'in', gender: 'male', active: 'day', levelMin: 20 })))
      .toEqual(['inCompany', 'male', 'lastActionDayAgo', 'level:>=:20']);
  });

  it('未下推的公司/帮派/住院/监狱在本地判', () => {
    const s = sys({ company: 'not', travel: 'no', faction: 'out', hospital: 'no', jail: 'no' });
    const free = { icons: [{ id: 6, title: 'Male' }], factionId: 0 };
    expect(passSysLocal(free, s)).toBe(true);
    expect(passSysLocal({ icons: [{ id: 27, title: 'Company' }], factionId: 0 }, s)).toBe(false);
    expect(passSysLocal({ icons: [], factionId: 99 }, s)).toBe(false);
    expect(passSysLocal({ icons: [{ id: 12, title: 'Hospital' }], factionId: 0 }, s)).toBe(false);
    // 系统职业（Job 图标）算「不在玩家公司」，但不是「无业」
    const sysJobOnly = sys({ company: 'none', travel: 'no' });
    expect(passSysLocal({ icons: [{ id: 26, title: 'Job' }] }, sysJobOnly)).toBe(false);
  });

});

describe('model', () => {
  it('任职天数用本地时间换算（缓存多旧都准）', () => {
    const day = 86_400_000;
    expect(tenureDays(10, Date.now() - 7 * day)).toBe(17);
    expect(tenureDays(null, Date.now())).toBeNull();
  });

  it('覆盖率不除零', () => {
    expect(coverage(5, 0)).toBe(0);
    expect(coverage(5, 10)).toBe(0.5);
    expect(coverage(20, 10)).toBe(1);
  });

  it('预估：凑够命中数与时长上限取小', () => {
    const e = estimateScan({ total: 2000, pooledCount: 0, perPerson: 1, maxResults: 10, maxDurationMs: 600_000, companies: 60 });
    expect(e.requests).toBeGreaterThanOrEqual(60);
    expect(e.people).toBeGreaterThan(0);
    expect(e.minutes).toBeGreaterThanOrEqual(1);
    const capped = estimateScan({ total: 100000, pooledCount: 0, perPerson: 3, maxResults: 10, maxDurationMs: 60_000, companies: 0 });
    expect(capped.requests).toBeLessThanOrEqual(60);
  });

  it('公司档排序：星级 → 任职 → 活跃', () => {
    const list: Candidate[] = [
      { playerId: 1, name: 'a', source: 'company', rating: 9, tenureDays: 100, lastActive: 10, inPool: false },
      { playerId: 2, name: 'b', source: 'company', rating: 10, tenureDays: 10, lastActive: 10, inPool: false },
      { playerId: 3, name: 'c', source: 'company', rating: 9, tenureDays: 300, lastActive: 10, inPool: false },
    ];
    expect(sortCompanyCandidates(list).map((x) => x.playerId)).toEqual([2, 3, 1]);
  });

  it('结果排序缺失值永远在最后', () => {
    const rows = [
      { playerId: 1, ws: 100, tenure: null },
      { playerId: 2, ws: 300, tenure: 5 },
      { playerId: 3, ws: 200, tenure: null },
    ] as unknown as ResultRow[];
    expect(sortRows(rows, 'tenure', -1).map((r) => r.playerId)).toEqual([2, 1, 3]);
    expect(sortRows(rows, 'ws', -1).map((r) => r.playerId)).toEqual([2, 3, 1]);
  });

  it('结果排序：lastActive 列 key 映射到 lastActiveTs 字段（此前点「最后活跃」表头是 NaN 原序空转）', () => {
    const rows = [
      { playerId: 1, lastActiveTs: 1_700_000_000 },
      { playerId: 2, lastActiveTs: 1_700_000_840 },
      { playerId: 3, lastActiveTs: null },
    ] as unknown as ResultRow[];
    expect(sortRows(rows, 'lastActive', -1).map((r) => r.playerId)).toEqual([2, 1, 3]);   // 最近活跃在前，缺失最后
    expect(sortRows(rows, 'lastActive', 1).map((r) => r.playerId)).toEqual([1, 2, 3]);
  });

  it('已点私信标记 · 当天有效：零点前的条目丢弃，非法 id / NaN 时刻一律丢', () => {
    const floor = dayStartMs(new Date(2026, 11, 13, 10, 0, 0).getTime());   // 2026-12-13 00:00 本地
    const out = prunePitched({ 1: floor - 1, 2: floor, 3: floor + 100, 0: floor + 5, [-2]: floor + 5, 6: Number.NaN }, floor);
    expect(Object.keys(out).map(Number).sort((a, b) => a - b)).toEqual([2, 3]);
  });

  it('已点私信标记 · 容量上限按最旧淘汰', () => {
    const floor = 0;
    const m: Record<number, number> = {};
    for (let i = 1; i <= 600; i++) m[i] = i;          // ts 升序 = id 升序
    const out = prunePitched(m, floor, 500);
    expect(Object.keys(out).length).toBe(500);
    expect(out[1]).toBeUndefined();                   // 最旧的被淘汰
    expect(out[600]).toBe(600);                       // 最新的保留
  });

  it('CSV 与文案', () => {
    const row = {
      playerId: 1, name: 'A, B', ws: 1000, wsAt: 0, icons: [], jobKind: 'system', jobName: 'Army',
      companyId: null, companyName: null, position: null, tenure: null, level: null, age: null,
      xan: null, streak: null, lastActiveTs: null, lastActiveAt: null, online: null, note: 'x"y',
    } as unknown as ResultRow;
    const csv = toCsv([row]);
    expect(csv.split('\n')[0]).toContain('id,name,ws');
    expect(csv).toContain('"A, B"');
    expect(csv).toContain('"x""y"');
    expect(buildPitch(row)).toContain('Army');
  });

  it('页数换算', () => {
    expect(pagesScanned(50, 0)).toBe(2);
    expect(pagesScanned(10, 40)).toBe(0);
  });
});

// ── 扫描状态机（假 API）──
function fakeDeps(opts: { wsOf: (id: number) => number; jobOf?: (id: number) => 'none' | 'system' | 'company'; total?: number }) {
  const calls = { employees: 0, hof: 0, job: 0, profile: 0, search: 0, icons: 0 };
  const pool = new Map<number, PoolRow>();
  const employees: Employee[] = Array.from({ length: 30 }, (_, i) => ({
    id: 100 + i, name: `P${i}`, positionName: 'Miner', daysInCompany: 100 + i,
    lastActionTs: Math.floor(Date.now() / 1000) - 300, lastStatus: 'Online', statusState: 'Okay',
  }));
  const users: SearchUser[] = Array.from({ length: 30 }, (_, i) => ({
    id: 500 + i, name: `S${i}`, level: 40, online: 'Online', factionId: 0, icons: [{ id: 1, title: 'Male' }],
  }));

  const deps: ScanDeps = {
    pool: {
      get: async (id) => pool.get(id),
      upsert: async (patch) => {
        const prev = pool.get(patch.playerId);
        const now = Date.now();
        const next = {
          name: patch.name ?? prev?.name ?? '',
          companyId: null, companyName: null, rating: null, position: null, tenureDaysAtFetch: null,
          jobKind: null, jobName: null, listAt: 0, ws: null, wsAt: 0, age: null, xantaken: null,
          activestreak: null, profileAt: null, icons: null, lastActiveTs: null,
          lastStat: null, createdAt: now, updatedAt: now,
          ...prev, ...patch,
        };
        pool.set(next.playerId, next);
        return next;
      },
      setStat: async (id, stat) => {
        const row = pool.get(id);
        if (row) pool.set(id, { ...row, lastStat: stat });
      },
      wsFresh: (row) => row.ws != null && Date.now() - row.wsAt < 7 * 86_400_000,
      listFresh: (row) => Date.now() - row.listAt < 7 * 86_400_000,
    },
    fetchEmployees: async () => { calls.employees++; return { data: employees, requests: 1 }; },
    fetchHof: async (id) => { calls.hof++; return { data: { ws: opts.wsOf(id), at: Date.now() }, requests: 1 }; },
    fetchJob: async (id) => {
      calls.job++;
      const kind = opts.jobOf?.(id) ?? 'none';
      return { data: { kind, name: kind === 'system' ? 'Army' : '', companyId: null, position: null, daysInCompany: null }, requests: 1 };
    },
    fetchProfile: async () => {
      calls.profile++;
      return {
        data: {
          name: null, level: null,
          age: 1000, xantaken: 500, activestreak: 30, at: Date.now(),
          job: { kind: 'none', name: '', companyId: null, position: null, daysInCompany: null },
          icons: [{ id: 6, title: 'Male' }], lastActiveTs: null, status: 'Okay',
        },
        requests: 1,
      };
    },
    fetchIcons: async (id) => {
      calls.icons++;
      return { data: [{ id: 6, title: 'Male' }], requests: 1 };
    },
    search: async (_sys, cursor, offset = 0) => {
      calls.search++;
      // 带名字的搜索走 offset 翻页（官方不给名字搜索发 cursor）
      if (offset > 0) return { data: { users: users.slice(offset), total: opts.total ?? users.length, nextCursor: null }, requests: 1 };
      return { data: { users: cursor ? [] : users, total: opts.total ?? users.length, nextCursor: cursor ? null : 'c1' }, requests: 1 };
    },
  };
  return { deps, calls, pool };
}

describe('图标：官方 sprite 定位 + 等级徽章', () => {
  it('sprite 资源在包里，尺寸与 18px 间距对得上', () => {
    const svg = readFileSync(new URL('../public/icons/torn-status.svg', import.meta.url), 'utf8');
    expect(svg).toMatch(/width="1636"/);
    expect(svg).toMatch(/height="16"/);
    // 1636 = 18*90+16：91 格，id 1..91，一格 18px、图标 16px
    expect(1636).toBe(ICON_SPRITE_PITCH * 90 + 16);
  });

  it('id → x 偏移（实测：id1 Online 在 0，id62 Idle 在 1098，id13 Bounty 在 216）', () => {
    expect(iconOffset(1)).toBe(0);
    expect(iconOffset(13)).toBe(216);
    expect(iconOffset(62)).toBe(1098);
    expect(iconOffset(91)).toBe(1620);
    expect(iconOffset(0)).toBe(0); // 脏数据不炸
    expect(iconOffset(NaN)).toBe(0);
  });

  it('等级格子里写死的是 100，所以等级要自己取数字画', () => {
    expect(iconLevel({ title: 'Level 39' })).toBe(39);
    expect(iconLevel({ title: 'Level 100' })).toBe(100);
    expect(iconLevel({ title: 'Male' })).toBeNull();
    expect(iconLevel({})).toBeNull();
  });
});

describe('runScan', () => {
  it('公司档：命中数达标即停，且每人只花 1 次 hof', async () => {
    const { deps, calls } = fakeDeps({ wsOf: (id) => 100_000 + id });
    const out = await runScan(
      {
        source: 'company', sys: sys(), custom: custom({ wsMin: 50_000 }),
        company: emptyCompanyFilter(), limits: { maxResults: 5, maxDurationMs: 60_000 },
        companies: [{ id: 1, name: 'Ore', rating: 10, hired: 30 }], mine: [], history: [],
      },
      deps,
    );
    expect(out.stats.stopReason).toBe('hit');
    expect(out.results).toHaveLength(5);
    expect(calls.hof).toBe(5);
    expect(calls.job).toBe(0);
    // D17：命中行刷一次 profile（活跃 / 连续活跃 / 图标都要当轮的），图标随之拿到，不再单打 /icons
    expect(calls.profile).toBe(5);
    expect(calls.icons).toBe(0);
    expect(out.stats.requests).toBe(11); // 名单 1 + hof 5 + profile 5
  });

  it('命中即回调 onHit：边扫边出表，回调时整轮还没结束', async () => {
    const { deps } = fakeDeps({ wsOf: (id) => 100_000 + id });
    const streamed: string[] = [];
    let resolved = false;
    const p = runScan(
      {
        source: 'company', sys: sys(), custom: custom({ wsMin: 50_000 }),
        company: emptyCompanyFilter(), limits: { maxResults: 5, maxDurationMs: 60_000 },
        companies: [{ id: 1, name: 'Ore', rating: 10, hired: 30 }], mine: [], history: [],
      },
      deps,
      { onHit: (row) => { streamed.push(row.name); expect(resolved).toBe(false); } },
    );
    const out = await p;
    resolved = true;
    // 流出来的顺序和内容与最终结果完全一致（不能只给一半，也不能重复）
    expect(streamed).toEqual(out.results.map((r) => r.name));
    expect(streamed).toHaveLength(5);
  });

  it('图标只为命中者补：没过筛的人不花这 1 次请求', async () => {
    const { deps, calls } = fakeDeps({ wsOf: () => 10_000 });   // WS 全不达标
    const out = await runScan(
      {
        source: 'company', sys: sys(), custom: custom({ wsMin: 50_000 }),
        company: emptyCompanyFilter(), limits: { maxResults: 5, maxDurationMs: 60_000 },
        companies: [{ id: 1, name: 'Ore', rating: 10, hired: 30 }], mine: [], history: [],
      },
      deps,
    );
    expect(out.results).toHaveLength(0);
    expect(calls.icons).toBe(0);        // 全员核验过（hof 30 次），但没人过筛 → 图标一次都没打
    expect(calls.hof).toBe(30);
  });

  it('池内已核验的人 0 请求（断点续扫）', async () => {
    const { deps, calls, pool } = fakeDeps({ wsOf: (id) => 100_000 + id });
    const now = Date.now();
    for (let i = 0; i < 30; i++) {
      pool.set(100 + i, {
        playerId: 100 + i, name: `P${i}`, companyId: 1, companyName: 'Ore', rating: 10, position: 'Miner',
        tenureDaysAtFetch: 100, jobKind: 'company', jobName: 'Ore', listAt: now, ws: 90_000, wsAt: now,
        age: null, xantaken: null, activestreak: null, profileAt: null,
        icons: null, lastActiveTs: null, lastStat: null,
        createdAt: now, updatedAt: now,
      });
    }
    const out = await runScan(
      {
        source: 'company', sys: sys(), custom: custom(),
        company: emptyCompanyFilter(), limits: { maxResults: 3, maxDurationMs: 60_000 },
        companies: [{ id: 1, name: 'Ore', rating: 10, hired: 30 }], mine: [], history: [],
      },
      deps,
    );
    expect(calls.hof).toBe(0);
    // 只有一次名单请求 + 3 个命中者的图标（池内事实 0 请求，图标不进池子）
    expect(out.stats.requests).toBe(4);
    expect(out.results).toHaveLength(3);
  });

  it('搜索档命中者：图标用搜索结果的，另花 1 枪 profile 把活跃/连续活跃刷新到当轮（D17）', async () => {
    const { deps, calls } = fakeDeps({ wsOf: () => 500_000 });
    const out = await runScan(
      {
        source: 'search', sys: sys({ company: 'not' }), custom: custom({ wsMin: 100_000 }),
        company: emptyCompanyFilter(), limits: { maxResults: 2, maxDurationMs: 60_000 },
        companies: [], mine: [], history: [],
      },
      deps,
    );
    expect(out.results).toHaveLength(2);
    expect(calls.icons).toBe(0);                              // 搜索项自带图标，不再单打 /icons
    expect(out.results[0].icons.length).toBeGreaterThan(0);    // 图标来自搜索结果本身
    expect(calls.profile).toBe(2);                             // 命中行各 1 枪，拿当轮的活跃
    expect(out.stats.requests).toBe(5);                        // 搜索 1 + hof 2 + profile 2
  });

  it('搜索档：cursor 翻页，屏蔽系统职业时先查 job', async () => {
    const { deps, calls } = fakeDeps({ wsOf: () => 80_000, jobOf: () => 'system', total: 30 });
    const out = await runScan(
      {
        source: 'search', sys: sys({ company: 'not' }), custom: custom({ banJobs: ['Army'] }),
        company: emptyCompanyFilter(), limits: { maxResults: 5, maxDurationMs: 60_000 },
        companies: [], mine: [], history: [],
      },
      deps,
    );
    expect(calls.search).toBe(2);           // 第 1 页全被屏蔽 → 翻第 2 页拿空页 → exhausted
    expect(calls.job).toBeGreaterThan(0);
    expect(calls.hof).toBe(0);              // 先 job：全被屏蔽，hof 一次都没打
    expect(out.results).toHaveLength(0);
  });

  it('时长耗尽时保留已得结果', async () => {
    const { deps } = fakeDeps({ wsOf: () => 80_000 });
    const out = await runScan(
      {
        source: 'company', sys: sys(), custom: custom(),
        company: emptyCompanyFilter(), limits: { maxResults: 100, maxDurationMs: 0 },
        companies: [{ id: 1, name: 'Ore', rating: 10, hired: 30 }], mine: [], history: [],
      },
      deps,
    );
    expect(out.stats.stopReason).toBe('timeup');
    expect(out.stats.durationMs).toBeGreaterThanOrEqual(0);
  });

  it('取消后可中断且结果已落', async () => {
    const { deps } = fakeDeps({ wsOf: () => 80_000 });
    let n = 0;
    const out = await runScan(
      {
        source: 'company', sys: sys(), custom: custom(),
        company: emptyCompanyFilter(), limits: { maxResults: 30, maxDurationMs: 600_000 },
        companies: [{ id: 1, name: 'Ore', rating: 10, hired: 30 }], mine: [], history: [],
      },
      deps,
      { isCancelled: () => ++n > 3 },
    );
    expect(out.stats.stopReason).toBe('cancelled');
    expect(out.results.length).toBeGreaterThan(0);
  });
});

describe('passCompanyFree（实测回归：最后活跃换算）', () => {
  it('绝对 unix 秒 → 分钟，不能用「多久以前」再换算一次', () => {
    const now = 1_800_000_000_000;           // 2027-01 附近
    const activeNow = { playerId: 1, name: 'a', source: 'company' as const, tenureDays: 100, lastActive: Math.floor(now / 1000) - 600, inPool: false };
    const stale = { ...activeNow, playerId: 2, lastActive: Math.floor(now / 1000) - 10 * 86_400 };
    const f = { ...emptyCompanyFilter(), lastActiveHours: 24 };
    expect(passCompanyFree(activeNow, f, now)).toBe(true);
    expect(passCompanyFree(stale, f, now)).toBe(false);
    expect(passCompanyFree({ ...activeNow, lastActive: null }, f, now)).toBe(false);
    expect(passCompanyFree(activeNow, { ...f, lastActiveHours: null }, now)).toBe(true);
  });

  it('任职区间', () => {
    const now = Date.now();
    const c = { playerId: 1, name: 'a', source: 'company' as const, tenureDays: 500, lastActive: Math.floor(now / 1000), inPool: false };
    expect(passCompanyFree(c, { ...emptyCompanyFilter(), tenureMin: 100, tenureMax: 600 }, now)).toBe(true);
    expect(passCompanyFree(c, { ...emptyCompanyFilter(), tenureMax: 300 }, now)).toBe(false);
  });
});

describe('estimateScan 用观测值校准（实测回归）', () => {
  it('给出单公司产出时，公司数只算凑够命中的那几家', () => {
    const base = { total: 1939, pooledCount: 0, perPerson: 1, maxResults: 10, maxDurationMs: 600_000, companies: 100, passRate: 1 };
    const naive = estimateScan(base);
    const calibrated = estimateScan({ ...base, perCompany: 10 });
    expect(naive.requests).toBe(110);          // 100 家名单 + 10 人
    expect(calibrated.requests).toBe(11);      // 1 家名单 + 10 人（与实跑 12 次同量级）
    expect(calibrated.people).toBe(10);
  });
});

describe('公司档职位白名单', () => {
  it('空数组 = 不限；给了名单就精确匹配', () => {
    const now = Date.now();
    const c = { playerId: 1, name: 'a', source: 'company' as const, position: 'Driller', tenureDays: 10, lastActive: Math.floor(now / 1000), inPool: false };
    expect(passCompanyFree(c, emptyCompanyFilter(), now)).toBe(true);
    expect(passCompanyFree(c, { ...emptyCompanyFilter(), positions: ['Driller', 'Miner'] }, now)).toBe(true);
    expect(passCompanyFree(c, { ...emptyCompanyFilter(), positions: ['Foreman'] }, now)).toBe(false);
  });
});

describe('profile 复用（v1 顺带 job / 图标）', () => {
  it('设了活跃筛选时不再单独打 job：每人 2 请求，图标来自 profile', async () => {
    const { deps, calls } = fakeDeps({ wsOf: () => 80_000, jobOf: () => 'system' });
    // 让 profile 声称此人是系统职业，且带图标
    const origProfile = deps.fetchProfile;
    deps.fetchProfile = async (id) => {
      const r = await origProfile(id);
      return {
        data: {
          ...r.data,
          job: { kind: 'system', name: 'Army', companyId: null, position: 'Private', daysInCompany: null },
          icons: [{ id: 6, title: 'Male' }],
          lastActiveTs: Math.floor(Date.now() / 1000) - 60,
        },
        requests: r.requests,
      };
    };

    const out = await runScan(
      {
        source: 'company', sys: sys(), custom: custom({ streakMin: 5, banJobs: ['Army'] }),
        company: emptyCompanyFilter(), limits: { maxResults: 1, maxDurationMs: 600_000 },
        companies: [{ id: 1, name: 'Ore', rating: 10, hired: 30 }], mine: [], history: [],
      },
      deps,
    );
    expect(calls.job).toBe(0);                 // 没有单独打 job
    expect(calls.profile).toBeGreaterThan(0);  // profile 打了
    expect(out.results).toHaveLength(0);       // profile 说他在 Army → 被屏蔽
    expect(calls.hof).toBeGreaterThan(0);      // 屏蔽判定在 hof 之后（profile 模式下无法提前）
  });
});

describe('带名字的搜索按 offset 翻页', () => {
  it('第一页 25 条之后继续翻，不满页即停（不会只扫一页就报「扫完」）', async () => {
    const { deps, calls } = fakeDeps({ wsOf: () => 1 });      // WS 全不达标，避免命中数上限提前收工
    const out = await runScan(
      {
        source: 'search', sys: sys({ name: 'kwan' }), custom: custom({ wsMin: 999_999 }),
        company: emptyCompanyFilter(), limits: { maxResults: 5, maxDurationMs: 600_000 },
        companies: [], mine: [], history: [],
      },
      deps,
    );
    expect(calls.search).toBe(2);                 // 25 + 5，第二页不满页
    expect(out.stats.verifiedPlayers).toBe(30);   // 30 个候选全部核验过
    expect(out.stats.stopReason).toBe('exhausted');
  });
});

describe('指定 UID 直查（§5.8.3）', () => {
  it('不发 search、不单独打 job/icons：每人 2 次请求，且命中数上限不截断', async () => {
    const { deps, calls } = fakeDeps({ wsOf: () => 123_456 });
    let profiles = 0;
    deps.fetchProfile = async (id) => {
      profiles++;
      return {
        data: {
          name: `U${id}`, level: 55, age: 900, xantaken: 900, activestreak: 12, at: Date.now(),
          job: { kind: 'none', name: '', companyId: null, position: null, daysInCompany: null },
          icons: [{ id: 6, title: 'Male' }], lastActiveTs: null, status: 'Okay',
        },
        requests: 1,
      };
    };

    const out = await runScan(
      {
        source: 'search', sys: sys({ ids: '4033481, 4033482 4033481' }), custom: custom({ wsMin: 100_000 }),
        company: emptyCompanyFilter(), limits: { maxResults: 1, maxDurationMs: 600_000 },
        companies: [], mine: [4033482], history: [],
      },
      deps,
    );

    expect(calls.search).toBe(0);              // 一次 search 都不发
    expect(calls.job).toBe(0);                 // 在职形态由 profile 顺带回
    expect(calls.icons).toBe(0);               // 图标同样来自 profile
    expect(profiles).toBe(2);                  // 重复 UID 去重；命中上限 1 不截断
    expect(calls.hof).toBe(2);
    expect(out.stats.requests).toBe(4);        // hof 2 + profile 2
    expect(out.results.map((r) => r.name)).toEqual(['U4033481', 'U4033482']);
    expect(out.results[0].level).toBe(55);     // 等级也来自 profile
    expect(out.stats.stopReason).toBe('exhausted');
  });
});

describe('diffRuns：两次运行对比', () => {
  const row = (id: number, ws: number) => ({ playerId: id, name: `P${id}`, ws } as unknown as ResultRow);

  it('区分新人 / 消失 / WS 变化 / 已入职', () => {
    const prev = [row(1, 100_000), row(2, 200_000), row(3, 150_000)];
    const next = [row(1, 130_000), row(2, 200_000), row(4, 90_000), row(5, 80_000)];
    const d = diffRuns(prev, next, new Set([5]));

    expect(d.summary.added).toBe(1);        // 4 是新人（5 算已入职）
    expect(d.summary.removed).toBe(1);      // 3 消失
    expect(d.summary.wsUp).toBe(1);         // 1 涨了 30k
    expect(d.summary.joinedMine).toBe(1);   // 5
    expect(d.byPlayer.get(1)?.delta).toBe(30_000);
    expect(d.byPlayer.get(2)).toBeUndefined();  // 没变化的不进标记
  });

  it('WS 下降也算变化，delta 为负', () => {
    const d = diffRuns([row(1, 200_000)], [row(1, 180_000)], new Set());
    expect(d.summary.wsDown).toBe(1);
    expect(d.byPlayer.get(1)?.delta).toBe(-20_000);
    expect(fmtDelta(-20_000)).toBe('−20k');
    expect(fmtDelta(1_250_000)).toBe('+1.3m');
  });
});

describe('filterCompanies（回归：星级改动必须立刻生效）', () => {
  const rows = [
    { id: 1, name: 'A10', rating: 10, hired: 10 },
    { id: 2, name: 'B9', rating: 9, hired: 8 },
    { id: 3, name: 'C7', rating: 7, hired: 6 },
    { id: 4, name: 'D7', rating: 7, hired: 5 },
    { id: 5, name: 'E7empty', rating: 7, hired: 0 },
    { id: 6, name: 'F8', rating: 8, hired: 4 },
  ];

  it('7-7 只出 7★，且排除 0 员工的公司', () => {
    const got = filterCompanies(rows, { ...emptyCompanyFilter(), starsMin: 7, starsMax: 7 });
    expect(got.map((c) => c.name)).toEqual(['C7', 'D7']);
  });

  it('上下限写反也按区间处理', () => {
    const got = filterCompanies(rows, { ...emptyCompanyFilter(), starsMin: 9, starsMax: 7 });
    expect(got.map((c) => c.rating).sort()).toEqual([7, 7, 8, 9]);
  });

  it('指定公司范围只留选中的；没选等于全选', () => {
    const base = { ...emptyCompanyFilter(), starsMin: 7, starsMax: 10 };
    expect(filterCompanies(rows, { ...base, scope: 'picked', companyIds: [] })).toHaveLength(5);
    const picked = filterCompanies(rows, { ...base, scope: 'picked', companyIds: [1, 6] });
    expect(picked.map((c) => c.name)).toEqual(['A10', 'F8']);
  });

  it('扫描输入与界面用同一口径：7-7 时不含任何 10★ 公司', () => {
    const f = { ...emptyCompanyFilter(), starsMin: 7, starsMax: 7 };
    expect(filterCompanies(rows, f).some((c) => c.rating === 10)).toBe(false);
  });
});

describe('发信日志解析（官方日志 Message send）', () => {
  it('只认 title=Message send，收件人取 data.receiver，多条取最新', () => {
    const rows = [
      { timestamp: 1796137046, details: { title: 'Message send', category: 'Messages' }, data: { receiver: 4033481 } },
      { timestamp: 1796137999, details: { title: 'Message send', category: 'Messages' }, data: { receiver: 4033481 } },
      { timestamp: 1796138000, details: { title: 'Message receive', category: 'Messages' }, data: { sender: 4520021 } },
      { timestamp: 1796138001, details: { title: 'Crime success', category: 'Crimes' }, data: { receiver: 999 } },
      { timestamp: 1796138002, details: { title: 'Message send', category: 'Messages' }, data: {} },
    ];
    const got = pickMessageSends(rows);
    expect([...got.keys()]).toEqual([4033481]);
    expect(got.get(4033481)).toBe(1796137999 * 1000);
  });

  it('只查 log=7200 并按官方 prev 链接翻页；不发未文档的 sort', async () => {
    const now = 1_800_000_000_000;
    const spy = vi.spyOn(API, 'v2')
      .mockResolvedValueOnce({
        log: [{ timestamp: Math.floor(now / 1000) - 60, details: { title: 'Message send' }, data: { receiver: 123 } }],
        _metadata: { nanostamp: 'stamp-1', links: { prev: 'https://api.torn.com/v2/user/log?log=7200&limit=100&from=100&nanostamp=stamp-1' } },
      })
      .mockResolvedValueOnce({
        log: [{ timestamp: Math.floor(now / 1000) - 86_400 - 60, details: { title: 'Message send' }, data: { receiver: 456 } }],
        _metadata: { links: { prev: null } },
      });
    const got = await fetchRecentSends(1, 4, now);
    expect(spy.mock.calls[0][0]).toContain('log=7200');
    expect(spy.mock.calls[0][0]).not.toContain('sort=');
    expect(spy.mock.calls[1][0]).toContain('nanostamp=stamp-1');
    expect(got.requests).toBe(2);
    expect(got.data.sends).toBe(2);
    expect([...got.data.byPlayer.keys()]).toEqual([123, 456]);
    expect(got.data.truncated).toBe(false);
    spy.mockRestore();
  });

  it('prev 为空时即使 nanostamp 非零也停下：防止绕回第一页把 8 页读完还是 0 人', async () => {
    const spy = vi.spyOn(API, 'v2').mockResolvedValueOnce({
      log: [{ timestamp: 1_799_999_940, details: { title: 'Message send' }, data: { receiver: 123 } }],
      _metadata: { nanostamp: 0, links: { prev: null } },
    });
    const got = await fetchRecentSends(15, 8, 1_800_000_000_000);
    expect(spy).toHaveBeenCalledTimes(1);
    expect(got.data.byPlayer.size).toBe(1);
    expect(got.data.truncated).toBe(false);
    spy.mockRestore();
  });

  it('空日志页明确返回 0 人、未截断，不再把翻页上限误报成可能不全', async () => {
    const spy = vi.spyOn(API, 'v2').mockResolvedValueOnce({ log: [], _metadata: {} });
    const got = await fetchRecentSends(15, 8, 1_800_000_000_000);
    expect(spy.mock.calls[0][0]).toContain('log=7200');
    expect(got.data.sends).toBe(0);
    expect(got.data.byPlayer.size).toBe(0);
    expect(got.data.truncated).toBe(false);
    spy.mockRestore();
  });

  it('翻到页数上限且官方仍有 prev 时明确报 truncated，不再误报完整', async () => {
    const now = 1_800_000_000_000;
    const send = (receiver: number, ts: number) => ({
      log: [{ timestamp: ts, details: { title: 'Message send' }, data: { receiver } }],
      _metadata: { links: { prev: 'https://api.torn.com/v2/user/log?log=7200&nanostamp=more' } },
    });
    const spy = vi.spyOn(API, 'v2')
      .mockResolvedValueOnce(send(123, Math.floor(now / 1000) - 60))
      .mockResolvedValueOnce(send(456, Math.floor(now / 1000) - 120));
    const got = await fetchRecentSends(1, 2, now);
    expect(spy).toHaveBeenCalledTimes(2);
    expect(got.data.truncated).toBe(true);   // 还有下一页但页数到顶：结果不全
    spy.mockRestore();
  });
});

describe('defaultDeps · 带名字的搜索把 offset 透传给官方接口', () => {
  // 回归：曾漏传 offset（默认 0），带名字的搜索会反复拉第一页，直到时长上限才停
  it('offset=25 出现在请求 URL 上', async () => {
    const { API } = await import('../lib/core/api');
    const { defaultDeps } = await import('../lib/headhunt');
    const realDeps = { ...API._deps };
    const urls: string[] = [];
    vi.stubGlobal('fetch', vi.fn((u: string) => {
      urls.push(String(u));
      return Promise.resolve({ ok: true, json: () => Promise.resolve({ search: [], _metadata: { total: 0 } }) });
    }));
    API._deps = { sleep: () => Promise.resolve(), now: () => Date.now() };
    API._lastCall = 0;
    API._window = [];
    API._gateQueue = Promise.resolve();
    try {
      await API.setKey('k');
      await defaultDeps.search(sys({ name: 'kwan' }), null, 25);
    } finally {
      API._deps = realDeps;
      API._window = [];
      vi.unstubAllGlobals();
    }
    expect(urls[0]).toContain('offset=25');
    expect(urls[0]).toContain('name=kwan');
  });
});
