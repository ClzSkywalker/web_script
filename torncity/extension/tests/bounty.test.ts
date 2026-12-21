// 悬赏域单测：官方响应解析 + 本地过滤谓词 + 阈值分页停止（纯函数，零 I/O）
// 数据形状取自 2026-12-20 实测（docs/torn-openapi.json Bounty / 本机分页探针）
import { describe, expect, it } from 'vitest';
import {
  crossedThreshold, emptyFilter, remainSec, passBaseFilter, passFilter, passStatusFilter,
  passLocationFilter, hasStatusFilter, hasLocationFilter, needsStatus, isFilterEmpty,
  passFfFilter, hasFfFilter, inRange, selectStatusCandidates,
  planBudget, splitBudget, planNextListDelay, SNAPSHOT_GRACE_MS, SNAPSHOT_RETRY_MS, sortBountyRows, mergeBountyRows,
  isStatusDue, hasArrivedUnrefreshed,
  activeFilterChips, sortChipLabel, BOUNTY_SORT_OPTIONS,
  type MergeInputRow,
  normalizeBounty, normalizeBounties, parseStatus,
  type Bounty, type BountyFilter, type BountyStatusInfo,
} from '../lib/bounty';
import type { FfStat } from '../lib/utils/ffstats';

const NOW = 1_800_000_000; // Unix 秒

function mkBounty(patch: Partial<Bounty> = {}): Bounty {
  return {
    targetId: 42, targetName: 'Bob', targetLevel: 30, listerId: 7, listerName: 'Ann',
    isAnonymous: false, reward: 1_500_000, quantity: 1, reason: 'revenge', validUntil: NOW + 3600, ...patch,
  };
}
function mkStatus(patch: Partial<BountyStatusInfo> = {}): BountyStatusInfo {
  return {
    state: 'okay', raw: 'Okay', description: 'Okay', details: '', location: 'town', region: 'Torn',
    origin: null, hospital: false, until: 0, online: 'Online', lastActionTs: NOW - 60, at: NOW * 1000, ...patch,
  };
}
const ctx = (myId: number | null = null) => ({ myId, nowSec: NOW });

describe('parse', () => {
  it('normalizeBounty 归一化字段（匿名时 lister 为 null）', () => {
    const b = normalizeBounty({
      target_id: 42, target_name: 'Bob', target_level: 30, lister_id: 0, lister_name: '',
      is_anonymous: true, reward: 2000000, quantity: 3, reason: null, valid_until: NOW + 10,
    });
    expect(b).toMatchObject({ targetId: 42, targetName: 'Bob', targetLevel: 30, isAnonymous: true, listerId: null, listerName: null, reward: 2000000, quantity: 3, reason: null });
  });
  it('normalizeBounty 无 target_id 返回 null', () => {
    expect(normalizeBounty({ reward: 5 })).toBeNull();
  });
  it('normalizeBounties 丢弃坏行', () => {
    const list = normalizeBounties([{ target_id: 1, reward: 9 }, { reward: 1 }, null]);
    expect(list).toHaveLength(1);
    expect(list[0].targetId).toBe(1);
  });
  it('parseStatus：Hospital 带 until、Traveling until=0、枚举外 unknown', () => {
    expect(parseStatus({ status: { state: 'Hospital', until: NOW + 120 }, last_action: { status: 'Idle' } }))
      .toMatchObject({ state: 'hospital', until: NOW + 120, online: 'Idle' });
    expect(parseStatus({ status: { state: 'Traveling', until: 0 } })).toMatchObject({ state: 'traveling', until: 0 });
    expect(parseStatus({ status: { state: 'Awoken' } })).toMatchObject({ state: 'unknown', raw: 'Awoken' });
  });

  it('parseStatus：飞行中解析出发地与目的地', () => {
    const st = parseStatus({ status: { state: 'Traveling', description: 'Traveling from Mexico to Japan' } });
    expect(st).toMatchObject({ location: 'flying', region: 'Japan', origin: 'Mexico' });
  });
  it('parseStatus：海外落地给城市，飞回城内算 Torn', () => {
    expect(parseStatus({ status: { state: 'Abroad', description: 'In Switzerland' } }))
      .toMatchObject({ location: 'abroad', region: 'Switzerland' });
    expect(parseStatus({ status: { state: 'Traveling', description: 'Traveling from Japan to Torn' } }))
      .toMatchObject({ location: 'flying', region: 'Torn', origin: 'Japan' });
  });
  it('parseStatus：连续解析不会因正则 lastIndex 残留而漏匹配（回归）', () => {
    const desc = 'Traveling from Mexico to Japan';
    const first = parseStatus({ status: { state: 'Traveling', description: desc } });
    const second = parseStatus({ status: { state: 'Traveling', description: desc } });
    expect(first.origin).toBe('Mexico');
    expect(second.origin).toBe('Mexico');   // 第二次曾因 g 标志的 lastIndex 残留拿到 null
  });
  it('parseStatus：海外医院算 abroad，城内医院算 town', () => {
    expect(parseStatus({ status: { state: 'Hospital', description: 'In a Mexican hospital for 11 mins' } }))
      .toMatchObject({ location: 'abroad', region: 'Mexico', hospital: true });
    expect(parseStatus({ status: { state: 'Hospital', description: 'In hospital for 16 mins' } }))
      .toMatchObject({ location: 'town', region: 'Torn', hospital: true });
  });
});

describe('passBaseFilter', () => {
  const f: BountyFilter = { ...emptyFilter(), amountMin: 1_000_000 };
  it('金额阈值', () => {
    expect(passBaseFilter(mkBounty({ reward: 999_999 }), f, ctx())).toBe(false);
    expect(passBaseFilter(mkBounty({ reward: 1_000_000 }), f, ctx())).toBe(true);
  });
  it('等级区间 / 事由关键词', () => {
    const g: BountyFilter = { ...emptyFilter(), levelMin: 20, levelMax: 40, reasonKeyword: 'reven' };
    expect(passBaseFilter(mkBounty({ targetLevel: 30 }), g, ctx())).toBe(true);
    expect(passBaseFilter(mkBounty({ targetLevel: 50 }), g, ctx())).toBe(false);
    expect(passBaseFilter(mkBounty({ reason: 'bored' }), g, ctx())).toBe(false);
  });
  it('匿名三态', () => {
    expect(passBaseFilter(mkBounty({ isAnonymous: true }), { ...emptyFilter(), anonymity: 'named' }, ctx())).toBe(false);
    expect(passBaseFilter(mkBounty({ isAnonymous: false }), { ...emptyFilter(), anonymity: 'anon' }, ctx())).toBe(false);
  });
  it('排除我挂的（myId 未知时不生效）', () => {
    const mine = mkBounty({ listerId: 99 });
    expect(passBaseFilter(mine, { ...emptyFilter(), excludeMine: true }, ctx(99))).toBe(false);
    expect(passBaseFilter(mine, { ...emptyFilter(), excludeMine: true }, ctx(null))).toBe(true);
  });
  it('未过期（validUntil=0 视为未知，不剔除）', () => {
    const exp = { ...emptyFilter(), excludeExpired: true };
    expect(passBaseFilter(mkBounty({ validUntil: NOW - 1 }), exp, ctx())).toBe(false);
    expect(passBaseFilter(mkBounty({ validUntil: 0 }), exp, ctx())).toBe(true);
  });
});

describe('passStatusFilter', () => {
  it('无状态条件时恒放行（含未核验）', () => {
    expect(passStatusFilter(undefined, emptyFilter(), NOW)).toBe(true);
    expect(hasStatusFilter(emptyFilter())).toBe(false);
  });
  it('有状态条件但未核验 → 不放行', () => {
    expect(passStatusFilter(undefined, { ...emptyFilter(), statusFilter: 'attackable' }, NOW)).toBe(false);
  });
  it('attackable 仅 Okay', () => {
    const f = { ...emptyFilter(), statusFilter: 'attackable' as const };
    expect(passStatusFilter(mkStatus({ state: 'okay' }), f, NOW)).toBe(true);
    expect(passStatusFilter(mkStatus({ state: 'hospital' }), f, NOW)).toBe(false);
  });
  it('excludeHospital 排除住院', () => {
    const f = { ...emptyFilter(), statusFilter: 'excludeHospital' as const };
    expect(passStatusFilter(mkStatus({ state: 'hospital', hospital: true }), f, NOW)).toBe(false);
    expect(passStatusFilter(mkStatus({ state: 'okay' }), f, NOW)).toBe(true);
  });
  it('hospitalSoon：住院且剩余 ≤ N 分钟（抓「2-3 分钟后出院」）', () => {
    const f = { ...emptyFilter(), statusFilter: 'hospitalSoon' as const, hospitalWithinMin: 3 };
    expect(passStatusFilter(mkStatus({ state: 'hospital', hospital: true, until: NOW + 150 }), f, NOW)).toBe(true);
    expect(passStatusFilter(mkStatus({ state: 'hospital', hospital: true, until: NOW + 600 }), f, NOW)).toBe(false);
    expect(passStatusFilter(mkStatus({ state: 'okay' }), f, NOW)).toBe(false);
  });
});

describe('passLocationFilter（位置 / 城市）', () => {
  it('无位置条件恒放行；有位置条件但未核验 → 不放行', () => {
    expect(passLocationFilter(undefined, emptyFilter())).toBe(true);
    expect(hasLocationFilter(emptyFilter())).toBe(false);
    expect(passLocationFilter(undefined, { ...emptyFilter(), locationFilter: 'town' })).toBe(false);
    expect(hasLocationFilter({ ...emptyFilter(), locationFilter: 'town' })).toBe(true);
  });
  it('城内 / 飞行中 / 海外', () => {
    const f = (loc: 'town' | 'flying' | 'abroad') => ({ ...emptyFilter(), locationFilter: loc });
    expect(passLocationFilter(mkStatus({ location: 'town' }), f('town'))).toBe(true);
    expect(passLocationFilter(mkStatus({ location: 'flying' }), f('town'))).toBe(false);
    expect(passLocationFilter(mkStatus({ location: 'abroad' }), f('abroad'))).toBe(true);
  });
  it('城市白名单；海外认不出国家归 unknown 一档', () => {
    const f = { ...emptyFilter(), regions: ['Japan', 'Mexico'] };
    expect(passLocationFilter(mkStatus({ region: 'Japan' }), f)).toBe(true);
    expect(passLocationFilter(mkStatus({ region: 'Canada' }), f)).toBe(false);
    const unk = { ...emptyFilter(), regions: ['unknown'] };
    expect(passLocationFilter(mkStatus({ region: null }), unk)).toBe(true);
    expect(passLocationFilter(mkStatus({ region: 'Japan' }), unk)).toBe(false);
  });
  it('needsStatus：任一状态/位置条件即需要核验', () => {
    expect(needsStatus(emptyFilter())).toBe(false);
    expect(needsStatus({ ...emptyFilter(), statusFilter: 'attackable' })).toBe(true);
    expect(needsStatus({ ...emptyFilter(), regions: ['Japan'] })).toBe(true);
  });
});

describe('passFfFilter（战力 / FF）', () => {
  const mkFf = (patch: Partial<FfStat> = {}): FfStat => ({
    playerId: 42, fairFight: 3.5, bsEstimate: 2_500_000, bsHuman: '2.5m', lastUpdated: NOW * 1000, noData: false, ...patch,
  });
  it('无 FF 条件恒放行（含未取到）', () => {
    expect(passFfFilter(undefined, emptyFilter())).toBe(true);
    expect(hasFfFilter(emptyFilter())).toBe(false);
  });
  it('有 FF 条件但未取到 → 不放行', () => {
    expect(passFfFilter(undefined, { ...emptyFilter(), ffMin: 2 })).toBe(false);
    expect(hasFfFilter({ ...emptyFilter(), ffMin: 2 })).toBe(true);
  });
  it('FF 下限 / 战力下限', () => {
    expect(passFfFilter(mkFf({ fairFight: 3.5 }), { ...emptyFilter(), ffMin: 3 })).toBe(true);
    expect(passFfFilter(mkFf({ fairFight: 1.2 }), { ...emptyFilter(), ffMin: 3 })).toBe(false);
    expect(passFfFilter(mkFf({ bsEstimate: 2_500_000 }), { ...emptyFilter(), bsMin: 1_000_000 })).toBe(true);
    expect(passFfFilter(mkFf({ bsEstimate: 500_000 }), { ...emptyFilter(), bsMin: 1_000_000 })).toBe(false);
  });
  it('FF 范围：两端都限 / 只限上限 / 边界含端点', () => {
    const f = (min: number | null, max: number | null) => ({ ...emptyFilter(), ffMin: min, ffMax: max });
    // 3 ~ 5
    expect(passFfFilter(mkFf({ fairFight: 4 }), f(3, 5))).toBe(true);
    expect(passFfFilter(mkFf({ fairFight: 2.9 }), f(3, 5))).toBe(false);
    expect(passFfFilter(mkFf({ fairFight: 5.1 }), f(3, 5))).toBe(false);
    // 闭区间：正好等于端点要保留
    expect(passFfFilter(mkFf({ fairFight: 3 }), f(3, 5))).toBe(true);
    expect(passFfFilter(mkFf({ fairFight: 5 }), f(3, 5))).toBe(true);
    // 只限上限
    expect(passFfFilter(mkFf({ fairFight: 2 }), f(null, 5))).toBe(true);
    expect(passFfFilter(mkFf({ fairFight: 9 }), f(null, 5))).toBe(false);
  });
  it('战力范围：两端都限 / 只限上限', () => {
    const f = (min: number | null, max: number | null) => ({ ...emptyFilter(), bsMin: min, bsMax: max });
    expect(passFfFilter(mkFf({ bsEstimate: 2_500_000 }), f(1_000_000, 5_000_000))).toBe(true);
    expect(passFfFilter(mkFf({ bsEstimate: 500_000 }), f(1_000_000, 5_000_000))).toBe(false);
    expect(passFfFilter(mkFf({ bsEstimate: 8_000_000 }), f(1_000_000, 5_000_000))).toBe(false);
    expect(passFfFilter(mkFf({ bsEstimate: 8_000_000 }), f(null, 10_000_000))).toBe(true);
  });
  it('范围与「未收录」互斥：未收录的人不参与范围匹配', () => {
    const f = { ...emptyFilter(), ffMin: 1, ffMax: 10 };
    expect(passFfFilter(mkFf({ noData: true, fairFight: null }), f)).toBe(false);
    expect(passFfFilter(undefined, f)).toBe(false);
  });
  it('inRange：null 值不算命中，两端 null 恒真', () => {
    expect(inRange(5, 1, 10)).toBe(true);
    expect(inRange(5, null, null)).toBe(true);
    expect(inRange(null, 1, 10)).toBe(false);
    expect(inRange(undefined, 1, 10)).toBe(false);
  });
  it('有数据 / 未收录', () => {
    expect(passFfFilter(mkFf(), { ...emptyFilter(), ffFilter: 'has' })).toBe(true);
    expect(passFfFilter(mkFf({ noData: true }), { ...emptyFilter(), ffFilter: 'has' })).toBe(false);
    expect(passFfFilter(mkFf({ noData: true }), { ...emptyFilter(), ffFilter: 'none' })).toBe(true);
    expect(passFfFilter(undefined, { ...emptyFilter(), ffFilter: 'none' })).toBe(true);
    expect(passFfFilter(mkFf(), { ...emptyFilter(), ffFilter: 'none' })).toBe(false);
  });
  it('passFilter 组合：FF 与状态同时生效', () => {
    const f = { ...emptyFilter(), ffMin: 3, statusFilter: 'attackable' as const };
    expect(passFilter(mkBounty(), mkStatus({ state: 'okay' }), f, ctx(), mkFf())).toBe(true);
    expect(passFilter(mkBounty(), mkStatus({ state: 'hospital', hospital: true }), f, ctx(), mkFf())).toBe(false);
    expect(passFilter(mkBounty(), mkStatus({ state: 'okay' }), f, ctx(), mkFf({ fairFight: 1 }))).toBe(false);
  });
});

describe('过滤优先级：selectStatusCandidates（批量数据先筛、逐人状态后筛）', () => {
  const mkFf = (id: number, patch: Partial<FfStat> = {}): FfStat => ({
    playerId: id, fairFight: 3.5, bsEstimate: 2_500_000, bsHuman: '2.5m', lastUpdated: NOW * 1000, noData: false, ...patch,
  });
  const list = [
    mkBounty({ targetId: 1, targetLevel: 50, reward: 5_000_000 }),
    mkBounty({ targetId: 2, targetLevel: 30, reward: 4_000_000 }),
    mkBounty({ targetId: 3, targetLevel: 20, reward: 3_000_000 }),
    mkBounty({ targetId: 4, targetLevel: 60, reward: 2_000_000 }),
  ];
  const ffMap: Record<number, FfStat> = {
    1: mkFf(1, { fairFight: 1.0 }),
    2: mkFf(2, { fairFight: 4.0 }),
    3: mkFf(3, { noData: true, fairFight: null, bsEstimate: null }),
    // 4：批量 FF 还没覆盖到（undefined）
  };
  const ffOf = (id: number) => ffMap[id];

  it('无 FF 条件：候选 = 基础过滤通过的目标（未取到 FF 不影响）', () => {
    expect(selectStatusCandidates(list, emptyFilter(), ctx(), ffOf)).toEqual([1, 2, 3, 4]);
  });
  it('基础过滤（列表字段）先筛：等级不够的即使 FF 达标也不进池', () => {
    const f = { ...emptyFilter(), levelMin: 40 };
    expect(selectStatusCandidates(list, f, ctx(), ffOf)).toEqual([1, 4]);
  });
  it('FF 范围过滤：只把批量 FF 筛剩的目标交给逐人核验；未取到 FF 的不进池', () => {
    const f = { ...emptyFilter(), ffMin: 3, ffMax: 5 };
    expect(selectStatusCandidates(list, f, ctx(), ffOf)).toEqual([2]);
  });
  it('基础过滤 + FF 过滤组合：两级都过才进池', () => {
    const f = { ...emptyFilter(), levelMax: 40, ffMax: 5 };
    // 目标 2 等级 30 + FF 4 通过；目标 3 未收录（noData）不参与范围匹配；目标 4 未取到 FF
    expect(selectStatusCandidates(list, f, ctx(), ffOf)).toEqual([2]);
  });
  it('ffFilter=none：查过没收录（noData）进池，未取到（undefined）不进池', () => {
    const f = { ...emptyFilter(), ffFilter: 'none' as const };
    expect(selectStatusCandidates(list, f, ctx(), ffOf)).toEqual([3]);
  });
  it('同一目标挂多条悬赏只出一个候选（避免重复 profile 请求）', () => {
    const dup = [
      mkBounty({ targetId: 7, reward: 3_000_000 }),
      mkBounty({ targetId: 7, reward: 2_000_000 }),
      mkBounty({ targetId: 8, reward: 1_000_000 }),
    ];
    expect(selectStatusCandidates(dup, emptyFilter(), ctx(), ffOf)).toEqual([7, 8]);
  });
  it('同目标第一条被基础过滤筛掉、第二条通过 → 仍进池', () => {
    const f = { ...emptyFilter(), amountMin: 2_500_000 };
    const dup = [
      mkBounty({ targetId: 7, reward: 2_000_000 }),
      mkBounty({ targetId: 7, reward: 3_000_000 }),
    ];
    expect(selectStatusCandidates(dup, f, ctx(), ffOf)).toEqual([7]);
  });
});

describe('mergeBountyRows（同目标多条悬赏合并为一行）', () => {
  const mkRow = (id: number, patch: Partial<Bounty> = {}, st?: Partial<BountyStatusInfo>, ff?: FfStat): MergeInputRow => {
    const status = st === undefined ? undefined : mkStatus(st);
    return {
      b: mkBounty({ targetId: id, targetName: `P${id}`, ...patch }),
      st: status,
      remain: status ? remainSec(status.until, NOW) : null,
      ff,
    };
  };
  it('赏金 = 最高单条 reward（一次命中只领一条）、总池子 = Σ reward×quantity、份数合计、最早到期、事由/挂单去重合并', () => {
    const rows = [
      mkRow(1, { reward: 1_000_000, quantity: 2, reason: 'revenge', listerName: 'Ann', validUntil: NOW + 7200 }),
      mkRow(2, { reward: 2_200_000, quantity: 1, reason: 'bored', listerName: 'Cid', validUntil: NOW + 1800 }),
      mkRow(1, { reward: 500_000, quantity: 1, reason: 'war', listerName: 'Bob', validUntil: NOW + 3600 }),
      mkRow(1, { reward: 100_000, quantity: 3, reason: 'revenge', listerName: 'Ann', validUntil: NOW + 9999 }),
    ];
    const out = mergeBountyRows(rows);
    // 默认按最高单条赏金降序：目标 2 = 2.2m > 目标 1 = max(1m, 500k, 100k) = 1m
    // （不是各条相加 1.6m，也不是总池子 2.8m——单次命中只能领一条赏金，官方列表同口径显示最高那条）
    expect(out.map((r) => r.b.targetId)).toEqual([2, 1]);
    const m = out[1];
    expect(m.bounties).toHaveLength(3);
    expect(m.maxReward).toBe(1_000_000);
    expect(m.poolReward).toBe(2_800_000);
    expect(m.totalQuantity).toBe(6);
    expect(m.earliestUntil).toBe(NOW + 3600);
    expect(m.reasonText).toBe('revenge / war');        // 去重、保持出现顺序
    expect(m.listerText).toBe('Ann、Bob');
    expect(m.listerSort).toBe('Ann、Bob');
    const solo = out[0];
    expect(solo).toMatchObject({ maxReward: 2_200_000, poolReward: 2_200_000, totalQuantity: 1, earliestUntil: NOW + 1800, reasonText: 'bored', listerText: 'Cid' });
  });
  it('匿名挂单：展示写「匿名」，排序名（listerSort）全匿名时为 null 沉底', () => {
    const out = mergeBountyRows([
      mkRow(1, { reward: 100, reason: null, isAnonymous: true, listerId: null, listerName: null }),
      mkRow(1, { reward: 200, reason: null, isAnonymous: true, listerId: null, listerName: null }),
    ]);
    expect(out).toHaveLength(1);
    expect(out[0].listerText).toBe('匿名');
    expect(out[0].listerSort).toBeNull();
    expect(out[0].reasonText).toBeNull();              // 全空事由 → null
  });
  it('到期全未知（validUntil=0）→ earliestUntil=0；同目标状态/FF 取首条', () => {
    const out = mergeBountyRows([
      mkRow(5, { reward: 10, validUntil: 0 }, { state: 'hospital', hospital: true, until: NOW + 60 }, mkFf5()),
    ]);
    expect(out[0]).toMatchObject({ earliestUntil: 0, remain: 60 });
    expect(out[0].st?.state).toBe('hospital');
    expect(out[0].ff?.fairFight).toBe(3.5);
  });
  function mkFf5(): FfStat {
    return { playerId: 5, fairFight: 3.5, bsEstimate: 2_500_000, bsHuman: '2.5m', lastUpdated: NOW * 1000, noData: false };
  }
});

describe('sortBountyRows（列排序；状态与出院分两列）', () => {
  const mkFf = (id: number, patch: Partial<FfStat> = {}): FfStat => ({
    playerId: id, fairFight: 3.5, bsEstimate: 2_500_000, bsHuman: '2.5m', lastUpdated: NOW * 1000, noData: false, ...patch,
  });
  const mkRow = (id: number, patch: Partial<Bounty> = {}, st?: Partial<BountyStatusInfo>, ff?: FfStat): MergeInputRow => {
    const status = st === undefined ? undefined : mkStatus(st);
    return {
      b: mkBounty({ targetId: id, targetName: `P${id}`, ...patch }),
      st: status,
      remain: status ? remainSec(status.until, NOW) : null,
      ff,
    };
  };
  // 官方顺序（赏金降序）：1 未住院、2 住院 30 分钟、3 未核验、4 住院 2 分钟、5 住院无 until、6 未住院（监狱）
  const rows: MergeInputRow[] = [
    mkRow(1, { reward: 600, targetLevel: 20, reason: 'beta', listerName: 'Zed' }, { state: 'okay', hospital: false, until: 0 }, mkFf(1, { fairFight: 2.0, bsEstimate: 1_000_000 })),
    mkRow(2, { reward: 500, targetLevel: 40, reason: 'alpha', listerName: 'Ann' }, { state: 'hospital', hospital: true, until: NOW + 1800 }, mkFf(2, { fairFight: 5.0, bsEstimate: 3_000_000 })),
    mkRow(3, { reward: 400, targetLevel: 30, reason: null, isAnonymous: true, listerId: null, listerName: null }, undefined, undefined),
    mkRow(4, { reward: 300, targetLevel: 60, reason: 'gamma', listerName: 'Bob' }, { state: 'hospital', hospital: true, until: NOW + 120 }, mkFf(4, { noData: true, fairFight: null, bsEstimate: null })),
    mkRow(5, { reward: 200, targetLevel: 10, reason: 'alpha', listerName: 'Cid' }, { state: 'hospital', hospital: true, until: 0 }),
    mkRow(6, { reward: 100, targetLevel: 50, reason: '', listerName: 'Ann' }, { state: 'jail', hospital: false, until: 0 }),
  ];
  const merged = mergeBountyRows(rows);
  const ids = (list: { b: Bounty }[]) => list.map((r) => r.b.targetId);

  it('默认（key 为空 / dir=0）原样返回：合并行按最高单条赏金降序', () => {
    expect(ids(sortBountyRows(merged, null, 0))).toEqual([1, 2, 3, 4, 5, 6]);
    expect(ids(sortBountyRows(merged, '', 2))).toEqual([1, 2, 3, 4, 5, 6]);
  });
  it('出院列升序：未住院在前（保持原序）→ 住院按倒计时从短到长（无 until 最久）→ 未核验沉底', () => {
    expect(ids(sortBountyRows(merged, 'discharge', 1))).toEqual([1, 6, 4, 2, 5, 3]);
  });
  it('出院列降序：住院从长到短 → 未住院，未核验仍沉底', () => {
    expect(ids(sortBountyRows(merged, 'discharge', 2))).toEqual([5, 2, 4, 1, 6, 3]);
  });
  it('状态列：按状态分组（可行动 → 住院 → 监狱 → 飞行中 → 海外 → 未知），未核验恒沉底', () => {
    expect(ids(sortBountyRows(merged, 'state', 1))).toEqual([1, 2, 4, 5, 6, 3]);
    expect(ids(sortBountyRows(merged, 'state', 2))).toEqual([6, 2, 4, 5, 1, 3]);
  });
  it('数值列：赏金 / 等级 / 战力 / FF 升降序；无数据（未收录/未取到）永远沉底', () => {
    expect(ids(sortBountyRows(merged, 'reward', 1))).toEqual([6, 5, 4, 3, 2, 1]);
    expect(ids(sortBountyRows(merged, 'target', 1))).toEqual([5, 1, 3, 2, 6, 4]);
    // 战力：3m(2) > 1m(1)，3/4/5/6 无数据保持原序沉底；降序也是无数据沉底
    expect(ids(sortBountyRows(merged, 'bs', 2))).toEqual([2, 1, 3, 4, 5, 6]);
    expect(ids(sortBountyRows(merged, 'ff', 1))).toEqual([1, 2, 3, 4, 5, 6]);
    expect(ids(sortBountyRows(merged, 'ff', 2))).toEqual([2, 1, 3, 4, 5, 6]);
  });
  it('字符串列：事由 / 挂单按 zh 排序；空值与匿名沉底', () => {
    // 事由：alpha(2,5) → beta(1) → gamma(4) → 空(3 null, 6 '')
    expect(ids(sortBountyRows(merged, 'reason', 1))).toEqual([2, 5, 1, 4, 3, 6]);
    // 挂单：Ann(2,6) → Bob(4) → Cid(5) → Zed(1) → 匿名(3)
    expect(ids(sortBountyRows(merged, 'lister', 1))).toEqual([2, 6, 4, 5, 1, 3]);
  });
  it('不修改原数组', () => {
    const copy = [...merged];
    sortBountyRows(merged, 'reward', 1);
    expect(merged).toEqual(copy);
  });
});

describe('状态复核判定（isStatusDue / hasArrivedUnrefreshed）', () => {
  const staleMs = 120_000;
  const nowSec = NOW + 500;
  const nowMs = nowSec * 1000;
  it('从未核验 / force → 需要复核', () => {
    expect(isStatusDue(undefined, nowMs, nowSec, staleMs)).toBe(true);
    expect(isStatusDue(mkStatus({ at: nowMs - 1000 }), nowMs, nowSec, staleMs, true)).toBe(true);
  });
  it('距上次核验 ≥ statusInterval → 需要复核', () => {
    expect(isStatusDue(mkStatus({ at: nowMs - staleMs }), nowMs, nowSec, staleMs)).toBe(true);
    expect(isStatusDue(mkStatus({ at: nowMs - staleMs + 1 }), nowMs, nowSec, staleMs)).toBe(false);
  });
  it('出院/出狱时刻已到且状态是到点前取的（显示「已到达」）→ 需要复核，不等整轮周期', () => {
    const arrived = mkStatus({ hospital: true, until: nowSec - 1, at: (nowSec - 10) * 1000 });
    expect(isStatusDue(arrived, nowMs, nowSec, staleMs)).toBe(true);
    // 到点后已经复核过（at >= until）但服务器仍报住院 → 不再反复复核
    const rechecked = mkStatus({ hospital: true, until: nowSec - 1, at: nowSec * 1000 });
    expect(isStatusDue(rechecked, nowMs, nowSec, staleMs)).toBe(false);
    // 未到点 → 不触发
    expect(isStatusDue(mkStatus({ hospital: true, until: nowSec + 60, at: nowMs }), nowMs, nowSec, staleMs)).toBe(false);
  });
  it('hasArrivedUnrefreshed：存在「已到点但没复核」的状态才为真', () => {
    const map = (st: BountyStatusInfo) => ({ 1: st });
    expect(hasArrivedUnrefreshed({}, nowSec)).toBe(false);
    expect(hasArrivedUnrefreshed(map(mkStatus({ hospital: true, until: nowSec - 1, at: (nowSec - 10) * 1000 })), nowSec)).toBe(true);
    expect(hasArrivedUnrefreshed(map(mkStatus({ hospital: true, until: nowSec - 1, at: nowSec * 1000 })), nowSec)).toBe(false);
    expect(hasArrivedUnrefreshed(map(mkStatus({ hospital: true, until: nowSec + 30, at: nowMs })), nowSec)).toBe(false);
  });
});

describe('planNextListDelay（服务器快照时点 + 缓存时长 + 1s 排期）', () => {
  const FALLBACK = 300_000;
  const plan = (patch: Partial<Parameters<typeof planNextListDelay>[0]> = {}) => planNextListDelay({
    timestampSec: NOW, delaySec: 300, nowMs: NOW * 1000, lastTimestampSec: null, fallbackMs: FALLBACK, ...patch,
  });
  it('目标时刻 = timestamp + delay + 1s（未来 → 等剩余时间）', () => {
    // 刚拿到快照（now = ts）：等 300s + 1s
    expect(plan()).toBe(301_000);
    // 已经过了 10 秒：等 291 秒
    expect(plan({ nowMs: NOW * 1000 + 10_000 })).toBe(291_000);
    // 边界：距目标 500ms → 等 500ms（不吞掉 1s 宽限）
    expect(plan({ nowMs: NOW * 1000 + 300_000 + SNAPSHOT_GRACE_MS - 500 })).toBe(500);
  });
  it('目标已过且时点有推进（或首次见到）→ 短暂等待后重拉一次', () => {
    expect(plan({ nowMs: NOW * 1000 + 400_000 })).toBe(SNAPSHOT_RETRY_MS);                       // 首次：lastTimestampSec=null
    expect(plan({ nowMs: NOW * 1000 + 400_000, lastTimestampSec: NOW - 300 })).toBe(SNAPSHOT_RETRY_MS); // 时点推进
  });
  it('目标已过且时点没变（服务器仍发同一份旧快照）→ 退回本地兜底周期', () => {
    expect(plan({ nowMs: NOW * 1000 + 400_000, lastTimestampSec: NOW })).toBe(FALLBACK);
  });
  it('服务器没给 timestamp / delay → 兜底周期', () => {
    expect(plan({ timestampSec: 0 })).toBe(FALLBACK);
    expect(plan({ delaySec: 0 })).toBe(FALLBACK);
    expect(plan({ timestampSec: 0, fallbackMs: 10 })).toBe(1000);   // 兜底至少 1s
  });
});

describe('planBudget / splitBudget（窗口余量自适应，v1.3）', () => {
  it('planBudget：余量 = 上限 − 已用 − 预留', () => {
    expect(planBudget(0, 60, 0)).toBe(60);
    expect(planBudget(30, 60, 0)).toBe(30);
    expect(planBudget(30, 60, 10)).toBe(20);
    expect(planBudget(60, 60, 0)).toBe(0);      // 用满
    expect(planBudget(70, 60, 0)).toBe(0);      // 超额不出负数
    expect(planBudget(50, 60, 20)).toBe(0);     // 预留吃掉余量
  });
  it('splitBudget：翻页优先，余下给核验', () => {
    // 预算充足：两边的「想」都满足
    expect(splitBudget(60, 20, 40)).toEqual({ pages: 20, status: 40 });
    // 预算只够翻页：核验为 0，翻页按预算截断
    expect(splitBudget(5, 20, 40)).toEqual({ pages: 5, status: 0 });
    // 翻页想得少、余量给核验
    expect(splitBudget(30, 10, 40)).toEqual({ pages: 10, status: 20 });
    // 预算 0：都不发
    expect(splitBudget(0, 20, 40)).toEqual({ pages: 0, status: 0 });
  });
  it('回归：旧口径一轮 30 次，新口径能用到接近 60', () => {
    // 旧：maxPages 10 + statusCap 20 = 30（写死）
    const oldTotal = 10 + 20;
    // 新：窗口空时预算 60，翻页 20 页 + 核验 40 人 → 但受各自「想」的上限
    const b = planBudget(0, 60, 10);            // 留 10 给其它模块 → 50
    const s = splitBudget(b, 20, 40);
    expect(b).toBe(50);
    expect(s.pages + s.status).toBeGreaterThan(oldTotal);
  });
});

describe('passFilter 组合 + 阈值停止 + 倒计时', () => {
  it('金额 + 状态同时生效', () => {
    const f = { ...emptyFilter(), amountMin: 1_000_000, statusFilter: 'attackable' as const };
    expect(passFilter(mkBounty({ reward: 2_000_000 }), mkStatus({ state: 'okay' }), f, ctx())).toBe(true);
    expect(passFilter(mkBounty({ reward: 2_000_000 }), mkStatus({ state: 'hospital' }), f, ctx())).toBe(false);
  });
  it('crossedThreshold：降序列表出现低于阈值即停', () => {
    expect(crossedThreshold([2_000_000, 1_500_000, 900_000], 1_000_000)).toBe(true);
    expect(crossedThreshold([2_000_000, 1_500_000], 1_000_000)).toBe(false);
    expect(crossedThreshold([5, 1], null)).toBe(false);
  });
  it('remainSec', () => {
    expect(remainSec(NOW + 90, NOW)).toBe(90);
    expect(remainSec(NOW - 90, NOW)).toBe(0);
    expect(remainSec(0, NOW)).toBeNull();
  });
  it('isFilterEmpty', () => {
    expect(isFilterEmpty(emptyFilter())).toBe(true);
    expect(isFilterEmpty({ ...emptyFilter(), amountMin: 1 })).toBe(false);
  });
});

describe('activeFilterChips / sortChipLabel（移动档 chips，2026-12-21）', () => {
  it('默认 filter 不挂任何 chip（未过期默认开不算激活）', () => {
    expect(activeFilterChips(emptyFilter())).toEqual([]);
  });
  it('区间 chip 文案：只下界 / 只上界 / 两端，patch 清两端', () => {
    const min = activeFilterChips({ ...emptyFilter(), amountMin: 1_500_000 });
    expect(min.map((c) => c.label)).toEqual(['金额 ≥$1.50m']);
    expect(min[0].patch).toEqual({ amountMin: null, amountMax: null });

    const max = activeFilterChips({ ...emptyFilter(), levelMax: 50 });
    expect(max.map((c) => c.label)).toEqual(['Lv ≤50']);

    const both = activeFilterChips({ ...emptyFilter(), bsMin: 2_000_000, bsMax: 5_000_000, ffMin: 2, ffMax: 4 });
    expect(both.map((c) => c.label)).toEqual(['FF 2~4', '战力 $2.00m~$5.00m']);
    expect(both[1].patch).toEqual({ bsMin: null, bsMax: null });
  });
  it('状态 / 位置 / 挂单 / 数据 / 事由', () => {
    const soon = activeFilterChips({ ...emptyFilter(), statusFilter: 'hospitalSoon', hospitalWithinMin: null });
    expect(soon.map((c) => c.label)).toEqual(['状态：住院 ≤10 分']);        // 未填 N 走过滤谓词同口径默认 10
    expect(soon[0].patch).toEqual({ statusFilter: 'any', hospitalWithinMin: null });

    const many = activeFilterChips({
      ...emptyFilter(),
      reasonKeyword: ' revenge ', anonymity: 'anon', locationFilter: 'flying', ffFilter: 'none',
      statusFilter: 'attackable',
    });
    expect(many.map((c) => c.label)).toEqual([
      '事由：revenge', '挂单：匿名', '状态：只看可行动', '位置：飞行中', '数据：未收录',
    ]);
  });
  it('默认开启的「未过期」取消勾选 → 挂「含过期」；排除我挂的', () => {
    const chips = activeFilterChips({ ...emptyFilter(), excludeExpired: false, excludeMine: true });
    expect(chips.map((c) => c.label)).toEqual(['含过期', '排除我挂的']);
    expect(chips[0].patch).toEqual({ excludeExpired: true });
    expect(chips[1].patch).toEqual({ excludeMine: false });
  });
  it('城市多选每个地区一枚 chip，点掉只移除该地区', () => {
    const chips = activeFilterChips({ ...emptyFilter(), regions: ['Japan', 'Mexico', 'unknown'] });
    expect(chips.map((c) => c.label)).toEqual(['城市：日本', '城市：墨西哥', '城市：认不出国家']);
    expect(chips[0].patch).toEqual({ regions: ['Mexico', 'unknown'] });
    expect(chips[2].patch).toEqual({ regions: ['Japan', 'Mexico'] });
  });
  it('排序 chip：默认序 null；非默认带方向；字段表含 10 个可排序列', () => {
    expect(sortChipLabel(null, 0)).toBeNull();
    expect(sortChipLabel('discharge', 1)).toBe('排序：出院 升');
    expect(sortChipLabel('state', 2)).toBe('排序：状态 降');
    expect(BOUNTY_SORT_OPTIONS.map((o) => o.key)).toEqual([
      'target', 'reward', 'quantity', 'reason', 'lister', 'until', 'bs', 'ff', 'state', 'discharge',
    ]);
  });
});
