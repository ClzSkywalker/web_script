// 帮派战目标看板 · 纯函数单测（node 环境，无 mock；风格对齐 tests/finance.test.ts）
// 覆盖：ffscouter 契约解析（URL/分批/响应/错误体）、v2 成员归一化（位置/住院推导）、
//       地区解析、地区分组 / 分布统计、合并策略、过滤器各条件（含冰蛙语义的住院剩余过滤、地区过滤）、三态排序（空值靠后）、CSV
// 状态文本夹具一律用官方原文（样例来源见 docs/帮派战目标看板/技术文档.md §8.7），不再手写臆测句式。
import { describe, it, expect } from 'vitest';
import { buildStatsUrl, chunkIds, parseStatsResponse, parseCheckKey, toMs, normalizeMember, normalizeMembers, parseBasic, mergeStats, statsFromSnapshot, filterMembers, sortMembers, defaultOrder, hospRemainingSec, buildCsvRows, regionOf, regionOfRow, regionName, regionKey, REGION_UNKNOWN, regionGroups, regionDistribution, regionSummaryText, statusText, REGIONS, DEFAULT_FILTERS, COLS, type FactionMemberRow, type FactionSnapshot, type TargetsFilters } from '../lib/faction-war';import { must } from './must';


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

  it('海外住院（Abroad 态兜底）：Abroad + details 含 hospital → 标记海外但在院（出院时间仍可排序）', () => {
    const until = NOW_S + 3600;
    const r = normalizeMember(rawMember({
      status: { description: 'In hospital', details: 'In hospital in Dubai for another 1h', state: 'Abroad', until },
    }));
    expect(r.hospital).toBe(true);
    expect(r.hospitalUntil).toBe(until);
    expect(r.location).toBe('abroad');
  });

  it('海外住院（官方写法）：state=Hospital +「In a/an <国名形容词> hospital」→ 海外，地区 = 所在国（11 国逐一）', () => {
    const cases: Array<[string, string]> = [
      ['In a Mexican hospital for 11 mins', 'Mexico'],
      ['In a Caymanian hospital for 2 hrs 5 mins', 'Cayman Islands'],
      ['In a Hawaiian hospital for 30 mins', 'Hawaii'],
      ['In a Japanese hospital for 1 hrs 10 mins', 'Japan'],
      ['In a Chinese hospital for 45 mins', 'China'],
      ['In an Argentinian hospital for 3 hrs 4 mins', 'Argentina'],
      ['In a Swiss hospital for 12 mins', 'Switzerland'],
      ['In a Canadian hospital for 50 secs', 'Canada'],
      ['In a British hospital for 25 mins', 'United Kingdom'],
      ['In an Emirati hospital for 4 hrs 34 mins', 'UAE'],
      ['In a South African hospital for 2 mins', 'South Africa'],
    ];
    for (const [description, region] of cases) {
      const until = NOW_S + 660;
      const r = normalizeMember(rawMember({ status: { description, details: 'Hospitalized by PlayerB', state: 'Hospital', until } }));
      expect(r.hospital, description).toBe(true);
      expect(r.hospitalUntil, description).toBe(until);            // 出院时间照常可用于排序 / 住院剩余过滤
      expect(r.location, description).toBe('abroad');
      expect(regionOfRow(r), description).toBe(region);
    }
  });

  it('城内住院（官方写法）：「In hospital for …」→ 城内、地区 Torn；details 里的肇事者 / 原因不带国名句式不误判', () => {
    const of = (description: string, details: string) => {
      const r = normalizeMember(rawMember({ status: { description, details, state: 'Hospital', until: NOW_S + 60 } }));
      return [r.location, regionOfRow(r)];
    };
    expect(of('In hospital for 16 mins', 'Lost to SoulHunter8')).toEqual(['town', 'Torn']);
    expect(of('In hospital for 2 hrs 17 mins', 'Hospitalized by someone')).toEqual(['town', 'Torn']);
    expect(of('In hospital for 7 mins', 'Attacked by Mexico')).toEqual(['town', 'Torn']);             // 肇事者名带国名
    expect(of('In hospital for 5 hrs 19 mins', 'Hospitalized by Mexican')).toEqual(['town', 'Torn']);  // 带国名形容词
    expect(of('In hospital for 1 hrs', 'Overdosed on Xanax')).toEqual(['town', 'Torn']);
  });

  it('海外住院但认不出国家：in a <未收录形容词> hospital / 只写 abroad → 位置海外、地区未知（不误归城内）', () => {
    const of = (description: string, details: string) => {
      const r = normalizeMember(rawMember({ status: { description, details, state: 'Hospital', until: NOW_S + 60 } }));
      return [r.location, regionOfRow(r)];
    };
    expect(of('In a Atlantean hospital for 5 mins', '')).toEqual(['abroad', null]);
    expect(of('Hospitalized abroad by PlayerA', '')).toEqual(['abroad', null]);
  });

  it('海外住院的防御性句式（官方目前不这么写）：in (the) <国名> / <国名> hospital 仍判海外', () => {
    const locOf = (description: string, details: string) =>
      normalizeMember(rawMember({ status: { description, details, state: 'Hospital', until: NOW_S + 60 } })).location;
    expect(locOf('Abroad', 'In hospital in the UAE for another 1h')).toBe('abroad');
    expect(locOf('Hospital in Japan', 'Hospital for another 5m')).toBe('abroad');
  });

  it('飞行中（官方写法）：Traveling → 位置 flying（不并进海外），地区 = 目的地；可复活/早期出院布尔透传', () => {
    const r = normalizeMember(rawMember({
      status: { description: 'Traveling from Torn to Mexico', details: '', state: 'Traveling', until: 0 },
      is_revivable: true, has_early_discharge: true,
    }));
    expect(r.location).toBe('flying');
    expect(regionOfRow(r)).toBe('Mexico');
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

// ── 地区解析（位置徽标与地区过滤共用同一判定）──

describe('region: regionOf', () => {
  const of = (state: string, desc: string, details: string) => regionOf(state, statusText(desc, details));

  it('在飞（官方写法 Traveling from <出发地> to <目的地>）：目的地是 to 后面的名字，from 后面的出发地不算', () => {
    expect(of('Traveling', 'Traveling from Mexico to Torn', '')).toBe('Torn');               // 用户实测：飞回城内，不算墨西哥
    expect(of('Traveling', 'Traveling from China to Torn', '')).toBe('Torn');
    expect(of('Traveling', 'Traveling from United Kingdom to Torn', '')).toBe('Torn');
    expect(of('Traveling', 'Traveling from Cayman Islands to Torn', '')).toBe('Torn');
    expect(of('Traveling', 'Traveling from Torn to Japan', '')).toBe('Japan');
    expect(of('Traveling', 'Traveling from Torn to Cayman Islands', '')).toBe('Cayman Islands');
    expect(of('Traveling', 'Traveling from Torn to UAE', '')).toBe('UAE');
    expect(of('Traveling', 'Traveling from Torn to United Kingdom', '')).toBe('United Kingdom');
    expect(of('Traveling', 'Traveling from Torn to South Africa', '')).toBe('South Africa');
    expect(of('Traveling', 'Traveling from mexico to torn', '')).toBe('Torn');              // 大小写不敏感
  });

  it('在飞的旧写法与认不出目的地的情况：Returning to Torn from X / Traveling to X；只知道出发地 → null', () => {
    expect(of('Traveling', 'Returning to Torn from Mexico', '')).toBe('Torn');
    expect(of('Traveling', 'Traveling to Mexico', '')).toBe('Mexico');
    expect(of('Traveling', 'Returning from Mexico', '')).toBe('Torn');                      // 只写了返航 → 回的是 Torn
    expect(of('Traveling', 'Traveling from Mexico', '')).toBeNull();                        // 只知道出发地，不猜目的地
    expect(of('Traveling', 'Traveling', '')).toBeNull();
  });

  it('已落地（官方写法 In <国名>）：11 国逐一认出；没出现国名 → null', () => {
    const abroad: Array<[string, string]> = [
      ['In Mexico', 'Mexico'], ['In Cayman Islands', 'Cayman Islands'], ['In Hawaii', 'Hawaii'], ['In Japan', 'Japan'],
      ['In China', 'China'], ['In Argentina', 'Argentina'], ['In Switzerland', 'Switzerland'], ['In Canada', 'Canada'],
      ['In United Kingdom', 'United Kingdom'], ['In UAE', 'UAE'], ['In South Africa', 'South Africa'],
    ];
    for (const [desc, region] of abroad) expect(of('Abroad', desc, ''), desc).toBe(region);
    expect(of('Abroad', 'In the UK', '')).toBe('United Kingdom');
    expect(of('Abroad', 'Abroad', '')).toBeNull();
  });

  it('住院（官方写法）：海外医院「In a/an <国名形容词> hospital」→ 所在国；城内「In hospital for …」→ Torn（含 details 带 HTML）', () => {
    expect(of('Hospital', 'In a Mexican hospital for 11 mins', 'Hospitalized by PlayerA')).toBe('Mexico');
    expect(of('Hospital', 'In an Emirati hospital for 4 hrs 34 mins', 'Hospitalized by <a href="/profiles.php?XID=2">Mexico</a>')).toBe('UAE');
    expect(of('Hospital', 'In hospital for 16 mins', 'Lost to <a href="/profiles.php?XID=2">Mexico</a>')).toBe('Torn');
  });

  it('住院的防御性句式：Hospitalized in Japan → 日本；攻击者名带国名（Hospitalized by Mexico）→ Torn', () => {
    expect(of('Hospital', 'In hospital for another 1h', 'Hospitalized in Japan by PlayerA')).toBe('Japan');
    expect(of('Hospital', 'In hospital for another 1h', 'Hospitalized by Mexico')).toBe('Torn');
    expect(of('Hospital', 'In hospital', 'Hospital for another 2 minutes')).toBe('Torn');
  });

  it('住院：只写了 abroad、认不出国名 → 地区未知（null），但位置仍归海外', () => {
    const raw = rawMember({ status: { description: 'Hospitalized abroad by PlayerA', details: '', state: 'Hospital', until: NOW_S + 60 } });
    expect(regionOfRow(normalizeMember(raw))).toBeNull();
    expect(normalizeMember(raw).location).toBe('abroad');
  });

  it('其余状态（Okay / Jail / Fallen…）→ Torn', () => {
    expect(of('Okay', 'Okay', 'In Torn City')).toBe('Torn');
    expect(of('Jail', 'In jail', '')).toBe('Torn');
    expect(of('Fallen', 'Fallen', '')).toBe('Torn');
  });

  it('regionName：认不出国家也有名字', () => {
    expect(regionName('Cayman Islands')).toBe('开曼群岛');
    expect(regionName(null)).toBe('认不出国家');
  });

  it('regionKey：12 个目的地原样、认不出国家（null）也有自己的筛选键', () => {
    for (const rg of REGIONS) expect(regionKey(rg)).toBe(rg);
    expect(regionKey(null)).toBe(REGION_UNKNOWN);
    expect(REGIONS).not.toContain(REGION_UNKNOWN);                     // 哨兵不与任何目的地重名
  });
});

// ── 地区分组 / 分布统计（统计条与分组标题行共用同一份汇总）──

describe('rows: regionGroups / regionDistribution / regionSummaryText', () => {
  const mk = (xid: number, over: Partial<FactionMemberRow>) => makeRow({ xid, noData: false, ...over });
  const uk = (xid: number, over: Partial<FactionMemberRow> = {}) => mk(xid, { state: 'Abroad', location: 'abroad', statusDesc: 'In United Kingdom', details: '', ...over });
  const rows = [
    uk(1, { online: 'Online', ff: 2.5 }),                                                        // 英国 · 已落地
    uk(2, { state: 'Traveling', location: 'flying', statusDesc: 'Traveling from Torn to United Kingdom', online: 'Idle', ff: 1.2 }), // 英国 · 在飞
    uk(3, { state: 'Hospital', location: 'abroad', hospital: true, hospitalUntil: NOW_S + 600, statusDesc: 'In a British hospital for 10 mins', details: 'Hospitalized by X', online: 'Offline' }), // 英国 · 海外医院
    mk(4, { state: 'Okay', online: 'Online', ff: 3 }),                                            // 城内
    mk(5, { state: 'Traveling', location: 'flying', statusDesc: 'Traveling from Torn to Mexico' }),         // 墨西哥 · 在飞
    mk(6, { state: 'Abroad', location: 'abroad', statusDesc: 'Abroad', details: '' }),            // 海外但认不出国家
    mk(7, { state: 'Traveling', location: 'flying', statusDesc: 'Traveling from Mexico to Torn', online: 'Online' }), // 墨西哥飞回城内 → 算 Torn，不算墨西哥
  ];

  it('regionGroups：顺序同 REGIONS、认不出国家的排最后、空地区不出现；组内保持传入顺序', () => {
    const gs = regionGroups(rows, NOW_MS);
    expect(gs.map((g) => g.region)).toEqual(['Torn', 'Mexico', 'United Kingdom', null]);
    expect(gs[0].rows.map((r) => r.xid)).toEqual([4, 7]);               // 城内 + 飞回城内的
    expect(gs[1].rows.map((r) => r.xid)).toEqual([5]);
    expect(gs[2].rows.map((r) => r.xid)).toEqual([1, 2, 3]);            // 传入顺序 = 当前排序
    expect(regionGroups([], NOW_MS)).toEqual([]);
  });

  it('汇总：人数 / 在飞 / 住院 / 在线闲置 / FF≥2 与有数据人数（飞往该地、在该地、在当地医院算同一地区）', () => {
    const g = must(regionGroups(rows, NOW_MS).find((x) => x.region === 'United Kingdom'));
    expect(g).toMatchObject({ count: 3, flying: 1, hospital: 1, active: 2, ff2: 1, ffData: 2 });
    expect(must(regionGroups(rows, NOW_MS)[0])).toMatchObject({ count: 2, flying: 1, hospital: 0, active: 2, ff2: 1, ffData: 1 });
  });

  it('住院汇总：出院时间已过的不再算「住院中」', () => {
    const late = uk(9, { state: 'Hospital', location: 'abroad', hospital: true, hospitalUntil: NOW_S - 5 });
    expect(must(regionGroups([late], NOW_MS)[0]).hospital).toBe(0);
    const soon = uk(8, { state: 'Hospital', location: 'abroad', hospital: true, hospitalUntil: NOW_S + 5 });
    expect(must(regionGroups([soon], NOW_MS)[0]).hospital).toBe(1);
  });

  it('regionDistribution：12 个目的地全列出（没人的记 0），认不出国家的有人才列', () => {
    const d = regionDistribution(rows, NOW_MS);
    expect(d).toHaveLength(13);
    expect(d.slice(0, 12).map((x) => x.region)).toEqual([...REGIONS]);
    expect(d.find((x) => x.region === 'Cayman Islands')?.summary.count).toBe(0);
    expect(d.find((x) => x.region === 'Torn')?.summary.count).toBe(2);                      // 城内 1 + 飞回城内 1
    expect(d.find((x) => x.region === 'Mexico')?.summary.count).toBe(1);
    expect(d.find((x) => x.region === null)?.summary.count).toBe(1);
    expect(regionDistribution([], NOW_MS)).toHaveLength(12);
  });

  it('regionSummaryText 文案', () => {
    expect(regionSummaryText({ count: 3, flying: 1, hospital: 1, active: 2, ff2: 1, ffData: 2 }))
      .toBe('在飞 1 · 住院 1 · 在线/闲置 2 · FF≥2 1 人 / 2 人有数据');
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

  it('地区：开曼三态（已在 / 正飞往 / 开曼医院）命中；别国、城内、海外未知不命中；可与位置叠加', () => {
    const mk = (xid: number, over: Partial<FactionMemberRow>) => makeRow({ xid, noData: false, bs: 1_000_000, ff: 2, ...over });
    const rows = [
      mk(1, { location: 'abroad', state: 'Abroad', statusDesc: 'In Cayman Islands', details: '' }),
      mk(2, { location: 'flying', state: 'Traveling', statusDesc: 'Traveling from Torn to Cayman Islands', details: '' }),
      mk(3, { location: 'abroad', state: 'Hospital', hospital: true, hospitalUntil: NOW_S + 600, statusDesc: 'In a Caymanian hospital for 10 mins', details: 'Hospitalized by X' }),
      mk(4, { location: 'abroad', state: 'Abroad', statusDesc: 'In Japan', details: '' }),
      mk(5, { location: 'town', state: 'Okay' }),
      mk(6, { location: 'town', state: 'Hospital', hospital: true, hospitalUntil: NOW_S + 60, statusDesc: 'In hospital for 1 mins', details: 'Hospitalized by X' }),
      mk(7, { location: 'abroad', state: 'Abroad', statusDesc: 'Abroad', details: '' }),                 // 海外但认不出国家
    ];
    expect(filterMembers(rows, flt({ region: 'Cayman Islands' }), NOW_MS).map((r) => r.xid)).toEqual([1, 2, 3]);
    expect(filterMembers(rows, flt({ region: 'Japan' }), NOW_MS).map((r) => r.xid)).toEqual([4]);
    expect(filterMembers(rows, flt({ region: 'Torn' }), NOW_MS).map((r) => r.xid)).toEqual([5, 6]);      // 城内 + 城内医院
    // 与位置叠加：地区 + 「飞行中」= 只看飞往开曼的
    expect(filterMembers(rows, flt({ region: 'Cayman Islands', locations: ['flying'] }), NOW_MS).map((r) => r.xid)).toEqual([2]);
    // 「认不出国家」也是一枚可单选的胶囊：只命中海外但认不出国名的，别国 / 城内都不命中
    expect(filterMembers(rows, flt({ region: REGION_UNKNOWN }), NOW_MS).map((r) => r.xid)).toEqual([7]);
    expect(filterMembers([mk(8, { location: 'town', state: 'Okay' })], flt({ region: REGION_UNKNOWN }), NOW_MS)).toEqual([]);
    // 人数条与过滤同一个键：每枚胶囊的人数 = 点下去之后表格的行数
    for (const d of regionDistribution(rows, NOW_MS)) {
      expect(filterMembers(rows, flt({ region: regionKey(d.region) }), NOW_MS), regionName(d.region)).toHaveLength(d.summary.count);
    }
  });

  it('用户实测场景（2026-12-05 截图）：选「墨西哥」= 已在墨西哥 + 在墨西哥医院；从墨西哥飞回 Torn 的不算墨西哥', () => {
    const mk = (id: number, status: Record<string, unknown>) => normalizeMember(rawMember({ id, name: `P${id}`, status }));
    const rows = [
      mk(1, { description: 'In Mexico', details: '', state: 'Abroad', until: 0 }),                                           // 已在墨西哥
      mk(2, { description: 'In Mexico', details: '', state: 'Abroad', until: 0 }),                                           // 已在墨西哥
      mk(3, { description: 'In a Mexican hospital for 11 mins', details: 'Hospitalized by PlayerB', state: 'Hospital', until: NOW_S + 660 }), // 墨西哥医院
      mk(4, { description: 'Traveling from Mexico to Torn', details: '', state: 'Traveling', until: 0 }),                    // 飞回城内
      mk(5, { description: 'In hospital for 16 mins', details: 'Lost to PlayerB', state: 'Hospital', until: NOW_S + 960 }), // 城内医院
    ];
    const ids = (f: Partial<TargetsFilters>) => filterMembers(rows, { ...flt(f), showNoData: true }, NOW_MS).map((r) => r.xid);
    expect(ids({ region: 'Mexico' })).toEqual([1, 2, 3]);
    expect(ids({ region: 'Mexico', locations: ['abroad'] })).toEqual([1, 2, 3]);   // 海外 = 已落地 + 海外医院
    expect(ids({ region: 'Mexico', locations: ['flying'] })).toEqual([]);          // 没有人正飞往墨西哥
    expect(ids({ region: 'Torn' })).toEqual([4, 5]);                              // 飞回城内的 + 城内医院
    const d = regionDistribution(rows, NOW_MS);
    expect(d.find((x) => x.region === 'Mexico')?.summary).toMatchObject({ count: 3, flying: 0, hospital: 1 });
    expect(d.find((x) => x.region === 'Torn')?.summary).toMatchObject({ count: 2, flying: 1, hospital: 1 });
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

  it('住院剩余 0 至 5 分钟：住院剩余落在区间内的 + 不在院（视为剩余 0）都命中', () => {
    const out = filterMembers(rows, flt({ hospMin: 0, hospMax: 5 }), NOW_MS);
    expect(out.map((r) => r.xid)).toEqual([1, 3, 5]);     // 剩 2m 命中；剩 10m 排除；3/5 正常按 0 命中
  });

  it('住院剩余只填上界（留空 至 4）：包含不住院的以及住院剩余 ≤4 分钟的', () => {
    const out = filterMembers(rows, flt({ hospMax: 4 }), NOW_MS);
    expect(out.map((r) => r.xid)).toEqual([1, 3, 5]);     // 剩 2m + 正常（3/5）；剩 10m 排除
  });

  it('住院剩余只填下界（5 至 留空）等价于「还要躺 ≥5 分钟」，正常被排除', () => {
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

// ── 位置徽标悬停（与地区过滤同一个 regionOfRow）──

describe('columns: locBadge 悬停文案', () => {
  const tip = (over: Partial<FactionMemberRow>) => {
    const col = must(COLS.find((c) => c.key === 'state'), 'state 列');
    const html = col.render(makeRow({ noData: false, ...over }), { now: NOW_MS });
    return must(/<span class="badge b-purple" title="([^"]*)">/.exec(html), '海外/飞行中徽标')[1];
  };

  it('在飞：写明目的地（飞回 Torn 也写明）；海外医院：写明所在国', () => {
    expect(tip({ location: 'flying', state: 'Traveling', statusDesc: 'Traveling from Mexico to Torn', details: '' }))
      .toBe('在飞机上（status.state = Traveling）；官方不给落地时间；飞往：Torn（飞回城内）');
    expect(tip({ location: 'flying', state: 'Traveling', statusDesc: 'Traveling from Torn to Japan', details: '' }))
      .toBe('在飞机上（status.state = Traveling）；官方不给落地时间；飞往：日本');
    expect(tip({ location: 'abroad', state: 'Hospital', hospital: true, statusDesc: 'In a Mexican hospital for 11 mins', details: 'Hospitalized by PlayerB' }))
      .toBe('已在海外：墨西哥');
  });

  it('认不出国家：如实说明并附官方原文（HTML 转义后再进 title）', () => {
    expect(tip({ location: 'abroad', state: 'Abroad', statusDesc: 'Abroad', details: 'Lost to <b>"X"</b>' }))
      .toBe('已在海外：认不出国家（归在地区分布的「认不出国家」里，可点选）；官方文本：Abroad Lost to &lt;b&gt;&quot;X&quot;&lt;/b&gt;');
  });
});
