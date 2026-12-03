// 帮派战目标看板 · 纯函数单测（node 环境，无 mock；风格对齐 tests/finance.test.ts）
// 覆盖：ffscouter 契约解析（URL/分批/响应/错误体）、v2 成员归一化（位置/住院推导）、
//       合并策略、过滤器各条件（含冰蛙语义的住院剩余过滤）、三态排序（空值靠后）、CSV
import { describe, it, expect } from 'vitest';
import { buildStatsUrl, chunkIds, parseStatsResponse, parseCheckKey, toMs, normalizeMember, normalizeMembers, parseBasic, mergeStats, statsFromSnapshot, filterMembers, sortMembers, defaultOrder, hospRemainingSec, buildCsvRows, DEFAULT_FILTERS, type FactionMemberRow, type FactionSnapshot, type TargetsFilters } from '../lib/faction-war';import { must } from './must';


const NOW_MS = 1_700_000_100_000;                    // 固定"当前时刻"（ms）
const NOW_S = NOW_MS / 1000;

function rawMember(over: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    id: 111, name: 'PlayerA', level: 40, position: 'Member', days_in_faction: 10,
    last_action: { status: 'Online', timestamp: NOW_S - 3600, relative: '1h' },
    status: { description: 'Okay', details: 'In Torn City', state: 'Okay', until: 0, color: 'green' },
    is_revivable: false, has_early_discharge: false,
    ...over,
  };
}

function makeRow(over: Partial<FactionMemberRow> = {}): FactionMemberRow {
  return {
    xid: 111, name: 'PlayerA', level: 40, position: 'Member', daysInFaction: 10,
    lastActionTs: NOW_S - 3600, online: 'Online', state: 'Okay', statusDesc: 'Okay',
    details: 'In Torn City', hospital: false, hospitalUntil: 0, location: 'town',
    revivable: false, earlyDischarge: false, noData: true,
    bs: null, bsHuman: null, ff: null, ffUpdatedAt: null,
    ...over,
  };
}

const flt = (over: Partial<TargetsFilters> = {}): TargetsFilters => ({ ...DEFAULT_FILTERS, ...over });

// ── ffscouter 契约 ──

describe('ffscouter: buildStatsUrl / chunkIds', () => {
  it('URL 形态：key 编码 + targets 逗号拼接', () => {
    expect(buildStatsUrl('k 1&x', [123, 456]))
      .toBe('https://ffscouter.com/api/v1/get-stats?key=k%201%26x&targets=123,456');
  });

  it('分批：450 个按 200 切三批（200/200/50）', () => {
    const ids = Array.from({ length: 450 }, (_, i) => i + 1);
    const chunks = chunkIds(ids, 200);
    expect(chunks.map((c) => c.length)).toEqual([200, 200, 50]);
    expect(chunkIds([], 200)).toEqual([]);
  });
});

describe('ffscouter: parseStatsResponse', () => {
  it('成功数组 → Map；缺核心字段的条目 → noData', () => {
    const r = parseStatsResponse([
      { player_id: 1, fair_fight: 3, bs_estimate: 2_000_000, bs_estimate_human: '2m', last_updated: NOW_S, source: 'bss', bss_public: true },
      { player_id: 2 },                                   // 缺 FF/BS → 未收录
      '垃圾条目',                                          // 防御性跳过
    ]);
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    const s1 = must(r.stats.get(1));
    expect(s1.fairFight).toBe(3);
    expect(s1.bsEstimate).toBe(2_000_000);
    expect(s1.bsHuman).toBe('2m');
    expect(s1.noData).toBe(false);
    expect(s1.lastUpdated).toBe(NOW_S * 1000);            // 秒 → ms 归一
    expect(must(r.stats.get(2)).noData).toBe(true);
  });

  it('错误体：code 21 限速带 retry_after_seconds', () => {
    const r = parseStatsResponse({ error: 'rate limited', code: 21, retry_after_seconds: 30 });
    expect(r.ok).toBe(false);
    if (r.ok) return;
    expect(r.code).toBe(21);
    expect(r.retryAfterSec).toBe(30);
    expect(r.error).toBe('rate limited');
  });

  it('非数组非错误体 → 解析失败', () => {
    expect(parseStatsResponse('oops').ok).toBe(false);
    expect(parseStatsResponse(null).ok).toBe(false);
  });

  it('toMs：秒/毫秒/非法三形态', () => {
    expect(toMs(1_700_000_000)).toBe(1_700_000_000_000);
    expect(toMs(1_700_000_000_000)).toBe(1_700_000_000_000);
    expect(toMs(0)).toBe(null);
    expect(toMs('x')).toBe(null);
  });

  it('parseCheckKey：注册信息 + 错误体', () => {
    const ok = parseCheckKey({ key: 'k', is_registered: true, registered_at: NOW_S, last_used: NOW_S, is_premium: false });
    expect(ok.ok).toBe(true);
    if (ok.ok) {
      expect(ok.info.isRegistered).toBe(true);
      expect(ok.info.isPremium).toBe(false);
      expect(ok.info.registeredAt).toBe(NOW_S * 1000);
    }
    const unreg = parseCheckKey({ key: 'k', is_registered: false, is_premium: false });
    expect(unreg.ok).toBe(true);
    if (unreg.ok) expect(unreg.info.isRegistered).toBe(false);
    expect(parseCheckKey({ error: 'Invalid API key', code: 401 }).ok).toBe(false);
    expect(parseCheckKey(null).ok).toBe(false);
    expect(parseCheckKey({ foo: 1 }).ok).toBe(false);   // 缺核心字段
  });
});

// ── v2 成员归一化 ──

describe('members: normalizeMember', () => {
  it('Okay 成员：城内、不在院', () => {
    const r = normalizeMember(rawMember());
    expect(r.location).toBe('town');
    expect(r.hospital).toBe(false);
    expect(r.hospitalUntil).toBe(0);
    expect(r.online).toBe('Online');
    expect(r.noData).toBe(true);
  });

  it('城内住院：Hospital → hospitalUntil = status.until', () => {
    const until = NOW_S + 120;
    const r = normalizeMember(rawMember({
      status: { description: 'In hospital', details: 'Hospital for another 2 minutes', state: 'Hospital', until },
    }));
    expect(r.hospital).toBe(true);
    expect(r.hospitalUntil).toBe(until);
    expect(r.location).toBe('town');                      // 城内医院
  });

  it('海外住院：Abroad + details 含 hospital → 标记海外但在院（出院时间仍可排序）', () => {
    const until = NOW_S + 3600;
    const r = normalizeMember(rawMember({
      status: { description: 'In hospital', details: 'In hospital in Dubai for another 1h', state: 'Abroad', until },
    }));
    expect(r.hospital).toBe(true);
    expect(r.hospitalUntil).toBe(until);
    expect(r.location).toBe('abroad');
  });

  it('飞行中：Traveling → 位置 flying（不并进海外）；可复活/早期出院布尔透传', () => {
    const r = normalizeMember(rawMember({
      status: { description: 'Traveling', details: 'Traveling to Mexico', state: 'Traveling', until: 0 },
      is_revivable: true, has_early_discharge: true,
    }));
    expect(r.location).toBe('flying');
    expect(r.hospital).toBe(false);
    expect(r.revivable).toBe(true);
    expect(r.earlyDischarge).toBe(true);
  });

  it('normalizeMembers：顶层 members 数组；缺 members 容错', () => {
    expect(normalizeMembers({ members: [rawMember()] })).toHaveLength(1);
    expect(normalizeMembers([rawMember()])).toHaveLength(1);
    expect(normalizeMembers({})).toEqual([]);
  });

  it('parseBasic：v1 basic 字段（冰蛙同源）', () => {
    const b = parseBasic({ name: 'Foo Bar', tag: 'FB', tag_image: 'abc.png' });
    expect(b).toEqual({ name: 'Foo Bar', tag: 'FB', tagImage: 'https://factiontags.torn.com/abc.png' });
    expect(parseBasic({}).tagImage).toBe('');
  });
});

// ── 合并策略 ──

describe('members: mergeStats / statsFromSnapshot', () => {
  it('有新数据覆盖；无新数据沿用旧值；两者皆无 → noData', () => {
    const rows = [
      makeRow({ xid: 1, noData: true }),
      makeRow({ xid: 2, noData: false, bs: 1_000_000, ff: 2, ffUpdatedAt: NOW_MS }),
      makeRow({ xid: 3, noData: true }),
    ];
    const stats = new Map([
      [1, { playerId: 1, fairFight: 3, bsEstimate: 2_000_000, bsHuman: '2m', lastUpdated: NOW_MS, noData: false }],
      // 2 无新数据 → 沿用旧值
      // 3 无新数据且无旧值 → noData
    ]);
    const out = mergeStats(rows, stats);
    expect(out[0]).toMatchObject({ noData: false, bs: 2_000_000, ff: 3 });
    expect(out[1]).toMatchObject({ noData: false, bs: 1_000_000, ff: 2 });
    expect(out[2]).toMatchObject({ noData: true, bs: null });
  });

  it('statsFromSnapshot：提取有效行；noData/无 BS 的行跳过', () => {
    const snap = {
      members: [
        makeRow({ xid: 1, noData: false, bs: 2_000_000, ff: 3, ffUpdatedAt: NOW_MS }),
        makeRow({ xid: 2, noData: true }),
        makeRow({ xid: 3, noData: false, bs: null }),
      ],
    } as unknown as FactionSnapshot;
    const m = statsFromSnapshot(snap);
    expect(m.size).toBe(1);
    expect(must(m.get(1)).bsEstimate).toBe(2_000_000);
    expect(statsFromSnapshot(null).size).toBe(0);
  });
});

// ── 过滤 ──

describe('rows: filterMembers', () => {
  // 夹具：1/2 住院（有数据）；3 OK 可复活（有数据）；4 未收录（noData）；5 弱目标（有数据）
  const rows = [
    makeRow({ xid: 1, name: 'Alpha', online: 'Online', location: 'town', hospital: true, hospitalUntil: NOW_S + 120, state: 'Hospital', noData: false, bs: 2_000_000, ff: 3 }),  // 住院剩 2m · 满 FF
    makeRow({ xid: 2, name: 'Beta', online: 'Idle', location: 'abroad', hospital: true, hospitalUntil: NOW_S + 600, state: 'Abroad', details: 'In hospital in Dubai for another 10m', noData: false, bs: 1_000_000, ff: 2 }),  // 海外住院剩 10m
    makeRow({ xid: 3, name: 'Gamma', online: 'Offline', location: 'town', revivable: true, noData: false, bs: 3_000_000, ff: 2.5 }),                                             // OK 可复活
    makeRow({ xid: 4, name: 'Delta', online: 'Online', location: 'town', level: 80 }),                                                                                           // 未收录
    makeRow({ xid: 5, name: 'Echo', online: 'Offline', location: 'town', noData: false, bs: 500_000, ff: 1.5, level: 20 }),                                                      // 弱目标
  ];

  it('已阅兵时未收录默认隐藏，showNoData 打开后显示', () => {
    expect(filterMembers(rows, flt(), NOW_MS).map((r) => r.xid)).toEqual([1, 2, 3, 5]);
    expect(filterMembers(rows, flt({ showNoData: true }), NOW_MS)).toHaveLength(5);
  });

  it('未阅兵（scanned=false）不隐藏任何行（避免阅兵前全表空）', () => {
    expect(filterMembers(rows, flt(), NOW_MS, false)).toHaveLength(5);
  });

  it('关键词：名字或 XID', () => {
    expect(filterMembers(rows, flt({ q: 'gam', showNoData: true }), NOW_MS).map((r) => r.xid)).toEqual([3]);
    expect(filterMembers(rows, flt({ q: '4', showNoData: true }), NOW_MS).map((r) => r.xid)).toEqual([4]);
  });

  it('在线状态多选', () => {
    expect(filterMembers(rows, flt({ online: ['Online', 'Idle'], showNoData: true }), NOW_MS).map((r) => r.xid)).toEqual([1, 2, 4]);
  });

  it('位置三态：城内 / 飞行中 / 海外', () => {
    expect(filterMembers(rows, flt({ locations: ['abroad'], showNoData: true }), NOW_MS).map((r) => r.xid)).toEqual([2]);
    expect(filterMembers(rows, flt({ locations: ['flying'], showNoData: true }), NOW_MS)).toHaveLength(0);
    expect(filterMembers(rows, flt({ locations: ['town'], showNoData: true }), NOW_MS).map((r) => r.xid)).toEqual([1, 3, 4, 5]);
    const flyingRow = makeRow({ xid: 6, name: 'Foxtrot', location: 'flying', state: 'Traveling', noData: false, bs: 1_000_000, ff: 1 });
    expect(filterMembers([flyingRow], flt({ locations: ['flying'] }), NOW_MS).map((r) => r.xid)).toEqual([6]);
  });

  it('可复活 + 等级区间', () => {
    expect(filterMembers(rows, flt({ revivableOnly: true, showNoData: true }), NOW_MS).map((r) => r.xid)).toEqual([3]);
    expect(filterMembers(rows, flt({ levelMin: 30, levelMax: 50, showNoData: true }), NOW_MS).map((r) => r.xid)).toEqual([1, 2, 3]);
  });

  it('FF 阈值：≥3 命中满 FF 目标；区间双向', () => {
    expect(filterMembers(rows, flt({ ffMin: 3, showNoData: true }), NOW_MS).map((r) => r.xid)).toEqual([1]);
    expect(filterMembers(rows, flt({ ffMin: 2.9, showNoData: true }), NOW_MS).map((r) => r.xid)).toEqual([1]);
    expect(filterMembers(rows, flt({ ffMax: 2, showNoData: true }), NOW_MS).map((r) => r.xid)).toEqual([2, 5]);
  });

  it('BS 区间', () => {
    expect(filterMembers(rows, flt({ bsMin: 1_000_000, showNoData: true }), NOW_MS).map((r) => r.xid)).toEqual([1, 2, 3]);
    expect(filterMembers(rows, flt({ bsMin: 400_000, bsMax: 800_000, showNoData: true }), NOW_MS).map((r) => r.xid)).toEqual([5]);
  });

  it('住院剩余 0 至 5 分钟（冰蛙语义）：仅住院中且剩余落在区间内的命中', () => {
    const out = filterMembers(rows, flt({ hospMin: 0, hospMax: 5 }), NOW_MS);
    expect(out.map((r) => r.xid)).toEqual([1]);           // 剩 2m 命中；剩 10m/不在院被隐藏
  });

  it('住院剩余只填下界（5 至 留空）等价于「还要躺 ≥5 分钟」', () => {
    const out = filterMembers(rows, flt({ hospMin: 5 }), NOW_MS);
    expect(out.map((r) => r.xid)).toEqual([2]);
  });

  it('住院剩余两端都空 → 不启用住院过滤', () => {
    expect(filterMembers(rows, flt({ hospMin: null, hospMax: null })).map((r) => r.xid)).toEqual([1, 2, 3, 5]);
  });

  it('hospRemainingSec：不在院 null / 已过期 0', () => {
    expect(hospRemainingSec(makeRow({ hospital: false, hospitalUntil: 0 }), NOW_MS)).toBe(null);
    expect(hospRemainingSec(makeRow({ hospital: true, hospitalUntil: NOW_S - 10 }), NOW_MS)).toBe(0);
    expect(hospRemainingSec(makeRow({ hospital: true, hospitalUntil: NOW_S + 90 }), NOW_MS)).toBe(90);
  });
});

// ── 排序 ──

describe('rows: sortMembers / defaultOrder', () => {
  // 在院 3 人：xid1 剩 60s、xid2 剩 30s、xid3 剩 600s；xid4 不在院；xid5 无数据
  const rows = [
    makeRow({ xid: 1, hospital: true, hospitalUntil: NOW_S + 60 }),
    makeRow({ xid: 2, hospital: true, hospitalUntil: NOW_S + 30 }),
    makeRow({ xid: 3, hospital: true, hospitalUntil: NOW_S + 600 }),
    makeRow({ xid: 4 }),
    makeRow({ xid: 5, noData: false, bs: 2_000_000, ff: 3 }),
  ];

  it('默认序：在院在前按出院时间升序，不在院按 XID 靠后', () => {
    expect(defaultOrder(rows).map((r) => r.xid)).toEqual([2, 1, 3, 4, 5]);
    expect(sortMembers(rows, null, 0).map((r) => r.xid)).toEqual([2, 1, 3, 4, 5]);
  });

  it('出院时间排序：升降都保持"在院在前"，非在院恒靠后', () => {
    expect(sortMembers(rows, 'hospitalUntil', 1).map((r) => r.xid)).toEqual([2, 1, 3, 4, 5]);
    expect(sortMembers(rows, 'hospitalUntil', 2).map((r) => r.xid)).toEqual([3, 1, 2, 4, 5]);
  });

  it('BS/FF 排序：无数据恒排最后（无论升降）', () => {
    expect(sortMembers(rows, 'bs', 1).map((r) => r.xid)).toEqual([5, 1, 2, 3, 4]);
    expect(sortMembers(rows, 'bs', 2).map((r) => r.xid)).toEqual([5, 1, 2, 3, 4]);
    expect(sortMembers(rows, 'ff', 2).map((r) => r.xid)).toEqual([5, 1, 2, 3, 4]);
  });

  it('等级/最后行动排序', () => {
    const lv = [
      makeRow({ xid: 9, level: 90, lastActionTs: NOW_S - 100 }),    // 最新
      makeRow({ xid: 8, level: 10, lastActionTs: NOW_S - 7200 }),   // 最旧
      makeRow({ xid: 7, level: 50, lastActionTs: NOW_S - 3600 }),
    ];
    expect(sortMembers(lv, 'level', 1).map((r) => r.xid)).toEqual([8, 7, 9]);
    expect(sortMembers(lv, 'level', 2).map((r) => r.xid)).toEqual([9, 7, 8]);
    expect(sortMembers(lv, 'lastActionTs', 1).map((r) => r.xid)).toEqual([8, 7, 9]);   // 旧→新
    expect(sortMembers(lv, 'lastActionTs', 2).map((r) => r.xid)).toEqual([9, 7, 8]);   // 新→旧
  });

  it('名字排序（中文 locale）与在线状态序（Online<Idle<Offline）', () => {
    const ns = [makeRow({ xid: 2, name: '乙' }), makeRow({ xid: 1, name: '甲' })];
    expect(sortMembers(ns, 'name', 1).map((r) => r.xid)).toEqual([1, 2]);
    const os = [makeRow({ xid: 1, online: 'Offline' }), makeRow({ xid: 2, online: 'Online' })];
    expect(sortMembers(os, 'online', 1).map((r) => r.xid)).toEqual([2, 1]);
    expect(sortMembers(os, 'online', 2).map((r) => r.xid)).toEqual([1, 2]);
  });
});

// ── CSV ──

describe('rows: buildCsvRows', () => {
  it('表头与行结构', () => {
    const { headers, data } = buildCsvRows([makeRow({ xid: 1, hospital: true, hospitalUntil: NOW_S + 60, noData: false, bs: 2_000_000, ff: 3 })], NOW_MS);
    expect(headers[0]).toBe('名字');
    expect(headers).toContain('BS估算');
    expect(data[0][0]).toBe('PlayerA');
    expect(data[0][7]).toBe(60);                          // 住院剩余秒
    expect(data[0][8]).toBe(2_000_000);
    expect(data[0][9]).toBe(3);
  });
});
