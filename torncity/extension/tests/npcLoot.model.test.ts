// NPC Loot 域单测：解析 / 等级边界 / 四态与降级视图 / 预警 / 行提示 / 轮询间隔（纯函数，零 I/O）
// 口径：docs/npc-loot/技术文档.md §4 / §9.1；数据形状取自 2026-12-27 实测。
import { afterEach, describe, expect, it } from 'vitest';
import {
  LzptParseError, POLL_ATTACK_MS, POLL_BACKOFF_MS, POLL_IDLE_MS, POLL_NEAR_MS, POLL_OFFICIAL_MS,
  buildView, computeOffsetMs, countdownToLevelSec, levelAtElapsedMin, levelAtTs, nextPollDelayMs, parseLzptLoot,
  parseOfficialBasic, serverNowSec,
  fmtLocalTime, nextRoutineSlot, routineSlots,
  type BuildViewInput, type LootLevel, type LzptLoot, type LzptTime, type NpcLootView, type OfficialNpc, type PollContext,
} from '../lib/npc-loot';
import { DEFAULT_DISPLAY_TZ, setDisplayTimezone } from '../lib/utils/timezone';
import { must } from './must';

afterEach(() => { setDisplayTimezone(DEFAULT_DISPLAY_TZ); });

const NOW = 1_800_000_000; // Unix 秒

type RawNpc = { name: string; hosp_out: number; next: boolean; life: { current: number; max: number } };
function npcRaw(name: string, outMinAgo: number, extra: { next?: boolean; cur?: number; max?: number } = {}): RawNpc {
  const max = extra.max ?? 1_000_000;
  return {
    name,
    hosp_out: NOW - Math.round(outMinAgo * 60),
    next: extra.next !== false,
    life: { current: extra.cur ?? max, max },
  };
}
function makeLoot(npcs: Record<number, RawNpc>, order: number[], time: Partial<LzptTime> = {}): LzptLoot {
  return parseLzptLoot({ time: { clear: 0, current: NOW, attack: false, ...time }, npcs, order });
}
function viewOf(lzpt: LzptLoot | null, nowSec = NOW): NpcLootView {
  return must(buildView({ lzpt, official: null, officialIds: [], source: 'lzpt', nowSec }));
}

describe('parseLzptLoot', () => {
  it('解析实测形状：npcs 数字 key、order 过滤未知/重复 id、reason 归一', () => {
    const raw = {
      time: { clear: 0, current: NOW, attack: false, reason: '  ' },
      npcs: {
        10: { name: 'Scrooge', hosp_out: NOW - 600, clear: true, next: true, life: { current: 9_500_000, max: 9_500_000 } },
        20: { name: 'Fernando', hosp_out: NOW + 1200, next: true, life: { current: 2_125_001, max: 2_500_000 } },
      },
      order: [10, 999, 20, 10],
    };
    const loot = parseLzptLoot(raw);
    expect(loot.time).toEqual({ clear: 0, current: NOW, attack: false });
    expect(loot.order).toEqual([10, 20]);
    expect(loot.npcs[10]).toEqual({ id: 10, name: 'Scrooge', hospOut: NOW - 600, next: true, lifeCurrent: 9_500_000, lifeMax: 9_500_000 });
    expect(loot.npcs[20]?.lifeMax).toBe(2_500_000);
  });

  it('兼容旧字段 clear（next 缺失时作布尔别名）；next 优先', () => {
    const raw = {
      time: { clear: NOW + 60, current: NOW, attack: false, reason: 'Halloween' },
      npcs: {
        4: { name: 'Duke', hosp_out: NOW - 60, clear: false, life: { current: 10, max: 20 } },
        15: { name: 'Leslie', hosp_out: NOW - 60, clear: false, next: true, life: { current: 10, max: 20 } },
      },
      order: [4, 15],
    };
    const loot = parseLzptLoot(raw);
    expect(loot.npcs[4]?.next).toBe(false);
    expect(loot.npcs[15]?.next).toBe(true);
    expect(loot.time.reason).toBe('Halloween');
  });

  it('缺字段 / 类型错 → LzptParseError', () => {
    const good = { time: { clear: 0, current: NOW, attack: false }, npcs: { 4: { name: 'Duke', hosp_out: NOW, next: true, life: { current: 1, max: 1 } } }, order: [4] };
    expect(() => parseLzptLoot(null)).toThrow(LzptParseError);
    expect(() => parseLzptLoot([])).toThrow(LzptParseError);
    expect(() => parseLzptLoot({ ...good, time: null })).toThrow(LzptParseError);
    expect(() => parseLzptLoot({ ...good, time: { current: NOW, attack: false } })).toThrow(LzptParseError);
    expect(() => parseLzptLoot({ ...good, time: { clear: 0, current: NOW, attack: 'no' } })).toThrow(LzptParseError);
    expect(() => parseLzptLoot({ ...good, time: { clear: -1, current: NOW, attack: false } })).toThrow(LzptParseError);
    expect(() => parseLzptLoot({ ...good, npcs: null })).toThrow(LzptParseError);
    expect(() => parseLzptLoot({ ...good, npcs: { 4: { ...good.npcs[4], name: ' ' } } })).toThrow(LzptParseError);
    expect(() => parseLzptLoot({ ...good, npcs: { 4: { ...good.npcs[4], hosp_out: undefined } } })).toThrow(LzptParseError);
    expect(() => parseLzptLoot({ ...good, npcs: { 4: { ...good.npcs[4], life: { current: 1, max: 0 } } } })).toThrow(LzptParseError);
    expect(() => parseLzptLoot({ ...good, npcs: { 4: { ...good.npcs[4], next: undefined, clear: undefined } } })).toThrow(LzptParseError);
    expect(() => parseLzptLoot({ ...good, npcs: { 0: good.npcs[4] } })).toThrow(LzptParseError);
    expect(() => parseLzptLoot({ ...good, order: [] })).toThrow(LzptParseError);
    expect(() => parseLzptLoot({ ...good, order: [999] })).toThrow(LzptParseError);
    expect(() => parseLzptLoot({ ...good, order: '4' })).toThrow(LzptParseError);
  });
});

describe('parseOfficialBasic', () => {
  const basic = (over: Record<string, unknown> = {}) => ({
    profile: {
      id: 4, name: 'Duke', level: 0, gender: 'Male', role: 'NPC', is_banned: false,
      status: { description: 'In hospital for 1 hrs 19 mins ', details: 'Defeated by Vaeliahel', state: 'Hospital', color: 'red', until: NOW + 4745 },
      ...over,
    },
  });

  it('住院：state/details/until；出院：level 文本 + until null；非活动：details null', () => {
    expect(parseOfficialBasic(basic(), 4)).toEqual({
      id: 4, name: 'Duke', state: 'Hospital', details: 'Defeated by Vaeliahel',
      description: 'In hospital for 1 hrs 19 mins ', until: NOW + 4745,
    });
    const okay = basic({ id: 19, name: 'Jimmy', status: { description: 'Okay', details: 'Loot level II', state: 'Okay', color: 'green', until: null } });
    expect(parseOfficialBasic(okay, 19)).toMatchObject({ state: 'Okay', details: 'Loot level II', until: null });
    const bunny = basic({ id: 17, name: 'Easter Bunny', status: { description: 'Okay', details: null, state: 'Okay', color: 'green', until: null } });
    expect(parseOfficialBasic(bunny, 17)).toMatchObject({ name: 'Easter Bunny', details: null });
  });

  it('id 不匹配 / 缺 profile.status / 非法 until → null', () => {
    expect(parseOfficialBasic(basic(), 15)).toBeNull();
    expect(parseOfficialBasic({}, 4)).toBeNull();
    expect(parseOfficialBasic(null, 4)).toBeNull();
    expect(parseOfficialBasic(basic({ status: null }), 4)).toBeNull();
    expect(parseOfficialBasic(basic({ status: { state: 'Okay', until: 'abc' } }), 4)).toBeNull();
    expect(parseOfficialBasic(basic({ name: '', status: { state: 'Okay', details: 'Loot level I', until: null } }), 4))
      .toMatchObject({ name: 'Duke' }); // 缺 name 回落静态目录
  });
});

describe('时钟与等级边界', () => {
  it('computeOffsetMs / serverNowSec：正负偏移与整秒', () => {
    expect(computeOffsetMs(NOW, NOW * 1000 + 5000)).toBe(-5000);
    expect(computeOffsetMs(NOW, NOW * 1000 - 3000)).toBe(3000);
    expect(serverNowSec(NOW * 1000 + 5000, -5000)).toBe(NOW);
    expect(serverNowSec(NOW * 1000, 1999)).toBe(NOW + 1);
    expect(serverNowSec((NOW + 2) * 1000, 500)).toBe(NOW + 2);
    expect(serverNowSec((NOW + 2) * 1000, -2500)).toBe(NOW - 1);
  });

  it('levelAtElapsedMin：8 个边界', () => {
    const cases: [number, LootLevel][] = [
      [0, 1], [29.999, 1], [30, 2], [89.999, 2], [90, 3], [209.999, 3], [210, 4], [449.999, 4], [450, 5], [10_000, 5],
    ];
    for (const [min, expectLevel] of cases) expect(levelAtElapsedMin(min)).toBe(expectLevel);
  });

  it('levelAtTs 同源；countdownToLevelSec 归零钳制', () => {
    const H = NOW - 3600;
    expect(levelAtTs(H, H + 30 * 60)).toBe(2);
    expect(levelAtTs(H, H + 90 * 60)).toBe(3);
    expect(levelAtTs(H, H + 210 * 60)).toBe(4);
    expect(levelAtTs(H, H + 450 * 60)).toBe(5);
    expect(countdownToLevelSec(H, 4, H + 200 * 60)).toBe(10 * 60);
    expect(countdownToLevelSec(H, 4, H + 999 * 60)).toBe(0);
  });
});

describe('buildView：阶段判定', () => {
  it('无数据 → null', () => {
    expect(buildView({ lzpt: null, official: null, officialIds: [], source: 'lzpt', nowSec: NOW })).toBeNull();
    const emptyNpc = parseLzptLoot({ time: { clear: 0, current: NOW, attack: false }, npcs: { 4: npcRaw('Duke', 250) }, order: [4] });
    const noOrder = { ...emptyNpc, order: [999] };
    expect(buildView({ lzpt: noOrder, official: null, officialIds: [], source: 'lzpt', nowSec: NOW })).toBeNull();
  });

  it('scheduled：clear > now 且 attack=false', () => {
    const v = viewOf(makeLoot({ 4: npcRaw('Duke', 250) }, [4], { clear: NOW + 300 }));
    expect(v.phase).toBe('scheduled');
    expect(v.clearAt).toBe(NOW + 300);
    expect(v.clearRemainSec).toBe(300);
    expect(v.source).toBe('lzpt');
    expect(v.officialRows).toBeNull();
  });

  it('attack：time.attack=true 优先；clear 已过且 attack=false 也本地乐观切 attack', () => {
    const attack = viewOf(makeLoot({ 4: npcRaw('Duke', 250) }, [4], { attack: true }));
    expect(attack.phase).toBe('attack');
    expect(attack.clearAt).toBeNull();
    const passed = viewOf(makeLoot({ 4: npcRaw('Duke', 250) }, [4], { clear: NOW - 1 }));
    expect(passed.phase).toBe('attack');
    expect(passed.clearRemainSec).toBeNull();
    // 即使 clear>now，attack=true 也算 attack
    const both = viewOf(makeLoot({ 4: npcRaw('Duke', 250) }, [4], { attack: true, clear: NOW + 60 }));
    expect(both.phase).toBe('attack');
  });

  it('paused：clear=0 且 attack=false 且 reason 非空；否则 idle', () => {
    const paused = viewOf(makeLoot({ 4: npcRaw('Duke', 250) }, [4], { reason: 'Halloween' }));
    expect(paused.phase).toBe('paused');
    expect(paused.reason).toBe('Halloween');
    expect(paused.hint.label).toBe('暂停中');
    expect(paused.hint.text).toContain('Halloween');
    const idle = viewOf(makeLoot({ 4: npcRaw('Duke', 250) }, [4]));
    expect(idle.phase).toBe('idle');
    expect(idle.reason).toBeNull();
    expect(idle.hint.label).toBe('未排期');
    // clear 已过 + reason 有值 → attack（到点优先）
    const passedReason = viewOf(makeLoot({ 4: npcRaw('Duke', 250) }, [4], { clear: NOW - 5, reason: 'Halloween' }));
    expect(passedReason.phase).toBe('attack');
  });
});

describe('buildView：行字段 / 预警 / 行提示 / 顺序 chips', () => {
  function scheduledFixture(remain: number) {
    const loot = makeLoot({
      10: npcRaw('Scrooge', 250, { max: 9_500_000 }),
      20: npcRaw('Fernando', 225, { max: 2_500_000 }),
      21: npcRaw('Tiny', 202, { max: 4_500_000 }),
      4: npcRaw('Duke', 260, { max: 5_500_000 }),
      19: npcRaw('Jimmy', 65, { max: 2_000_000 }),
      15: npcRaw('Leslie', 230, { max: 4_000_000 }),
    }, [10, 20, 21, 4, 19, 15], { clear: NOW + remain });
    return viewOf(loot);
  }

  it('scheduled 全表：等级 / 升级倒计时 / 距 L4 / hot / 预警 / 行提示 / chips', () => {
    const v = scheduledFixture(252);
    expect(v.rows.map((r) => r.id)).toEqual([10, 20, 21, 4, 19, 15]);
    expect(v.rows.map((r) => r.level)).toEqual([4, 4, 3, 4, 2, 4]);
    expect(v.rows.map((r) => r.hot)).toEqual([true, true, false, true, false, true]);
    expect(v.rows.map((r) => r.orderIndex)).toEqual([1, 2, 3, 4, 5, 6]);
    expect(v.rows.map((r) => r.seasonLabel)).toEqual(['12 月', null, null, null, null, null]);

    const tiny = must(v.rows[2]);
    expect(tiny.toNextSec).toBe(8 * 60);           // 202m → III 上限 210m
    expect(tiny.nextLevel).toBe(4);
    expect(tiny.toL4Sec).toBe(8 * 60);
    expect(tiny.lifePct).toBe(100);
    expect(tiny.sinceL4Sec).toBeNull();
    expect(tiny.hints.map((h) => h.text)).toEqual([
      '距 L4 还有 8m 00s；到 IV 后按排期 / 组团参与',
      '开打时预计仅 L3（未到 IV）',
    ]);
    expect(tiny.hints[1]?.warn).toBe(true);

    const scrooge = must(v.rows[0]);
    expect(scrooge.sinceL4Sec).toBe(40 * 60);
    expect(scrooge.toL4Sec).toBe(-40 * 60);        // 带符号：<=0 已过
    expect(scrooge.hints[0]?.text).toContain('已达 L4（已过 40m）');
    expect(scrooge.hints[0]?.text).toContain('等本轮开打');

    expect(v.clearAtLevelWarnings).toEqual([
      { id: 21, name: 'Tiny', kind: 'below-iv', level: 3 },
      { id: 19, name: 'Jimmy', kind: 'below-iv', level: 2 },
    ]);
    expect(v.hint).toMatchObject({ tone: 'go', label: '就位' });
    expect(v.orderChips.map((c) => c.tone)).toEqual(['hot', 'hot', 'low', 'hot', 'low', 'hot']);
    expect(v.orderChips.map((c) => c.label)).toEqual(['L4', 'L4', 'L3', 'L4', 'L2', 'L4']);
    expect(v.liveTargetId).toBeNull();
    expect(v.nearestL4).toBeNull();
  });

  it('scheduled：开打时仍在住院的参战 NPC → hospital 预警（不按 below-iv 重复报）', () => {
    const loot = makeLoot({
      4: npcRaw('Duke', -30),          // 30 分钟后才出院（晚于 clear）
      15: npcRaw('Leslie', 250),
    }, [4, 15], { clear: NOW + 600 });
    const v = viewOf(loot);
    expect(v.clearAtLevelWarnings).toEqual([{ id: 4, name: 'Duke', kind: 'hospital' }]);
    const duke = must(v.rows[0]);
    expect(duke.inHospital).toBe(true);
    expect(duke.level).toBe(0);
    expect(duke.toNextSec).toBeNull();
    expect(duke.toL4Sec).toBeNull();
    expect(duke.sinceL4Sec).toBeNull();
    expect(duke.hints.map((h) => h.text)).toEqual([`住院中，预计 ${fmtLocalTime(NOW + 30 * 60)} 出院（届时 L1）`, '开打时仍在住院']);
    expect(duke.hints[1]?.warn).toBe(true);
    expect(duke.hot).toBe(false);
    expect(must(v.orderChips[0]).tone).toBe('hosp');
    expect(must(v.orderChips[0]).label).toBe('住院');
  });

  it('scheduled：剩余 >10 分钟时 L4 行不强调；非参战行不预警不强调', () => {
    const loot = makeLoot({
      4: npcRaw('Duke', 250),
      15: npcRaw('Leslie', 65, { next: false }),
    }, [4, 15], { clear: NOW + 601 });
    const v = viewOf(loot);
    const duke = must(v.rows[0]);
    expect(duke.hot).toBe(false);
    expect(duke.hints[0]?.text).toContain('已达 L4（已过 40m）');
    expect(duke.hints[0]?.text).toContain(`等本轮开打（${fmtLocalTime(NOW + 601)}）`);
    const leslie = must(v.rows[1]);
    expect(leslie.next).toBe(false);
    expect(leslie.hints).toEqual([{ text: '本轮不打', warn: false }]);
    expect(v.clearAtLevelWarnings).toEqual([]);
    expect(must(v.orderChips[1])).toMatchObject({ tone: 'off', label: '不打' });
    expect(v.hint.label).toBe('准备');
    expect(v.hint.text).toContain('距离下一场还有 10m 01s');
  });

  it('actionHint 分段：600 / 301 / 300 / 181 / 180 / 1 秒', () => {
    const base = makeLoot({ 4: npcRaw('Duke', 250) }, [4]);
    const at = (remain: number) => viewOf({ ...base, time: { ...base.time, clear: NOW + remain } });
    expect(at(600).hint).toMatchObject({ tone: 'prep', label: '准备' });
    expect(at(600).hint.text).toContain('核对本轮目标');
    expect(at(301).hint).toMatchObject({ tone: 'prep', label: '准备' });
    expect(at(301).hint.text).toContain('核对本轮目标');
    expect(at(300).hint).toMatchObject({ tone: 'go', label: '就位' });
    expect(at(300).hint.text).toContain('打开目标 NPC 的攻击页等待');
    expect(at(181).hint).toMatchObject({ tone: 'go', label: '就位' });
    expect(at(180).hint).toMatchObject({ tone: 'go', label: '入队窗口' });
    expect(at(180).hint.text).toContain('20+ 人加入后再 join');
    expect(at(1).hint.label).toBe('入队窗口');
  });

  it('attack：可能正在打 = 按 order 首个 next 且未住院且 life.current<max；hot 覆盖其余 L4 行', () => {
    const loot = makeLoot({
      10: npcRaw('Scrooge', -108, { cur: 0, max: 9_500_000 }), // 刚被击败，住院中（out 为未来）
      20: npcRaw('Fernando', 230, { cur: 1_300_000, max: 2_500_000 }),
      21: npcRaw('Tiny', 240, { max: 4_500_000 }),
      4: npcRaw('Duke', 250, { max: 5_500_000 }),
      19: npcRaw('Jimmy', 120, { max: 2_000_000 }),
      15: npcRaw('Leslie', 300, { max: 4_000_000 }),
    }, [10, 20, 21, 4, 19, 15], { attack: true });
    const v = viewOf(loot);
    expect(v.phase).toBe('attack');
    expect(v.liveTargetId).toBe(20);
    expect(v.rows.map((r) => r.liveCandidate)).toEqual([false, true, false, false, false, false]);
    expect(v.rows.map((r) => r.hot)).toEqual([false, true, true, true, false, true]);
    expect(must(v.rows[0]).inHospital).toBe(true);
    expect(must(v.rows[0]).hints[0]?.text).toContain('住院中，预计');
    expect(must(v.rows[1]).hints[0]?.text).toBe('已达 L4（已过 20m）'); // 开打态不追加后缀
    expect(v.orderChips.map((c) => c.tone)).toEqual(['hosp', 'live', 'hot', 'hot', 'low', 'hot']);
    expect(must(v.orderChips[1])).toMatchObject({ tone: 'live', label: '可能正在打' });
    expect(v.hint).toMatchObject({ tone: 'live', label: '正在开打' });
    // 第一个 full-life 的不算候选，但 live 仍指向 Fernando（life 在掉）
    const noDrop = makeLoot({ 4: npcRaw('Duke', 250) }, [4], { attack: true });
    expect(viewOf(noDrop).liveTargetId).toBeNull();
  });

  it('idle：nearestL4 的 atL4 与最近到 L4；无候选时为 null', () => {
    const loot = makeLoot({
      10: npcRaw('Scrooge', 70),
      20: npcRaw('Fernando', -24, { cur: 2_100_000, max: 2_500_000 }),
      21: npcRaw('Tiny', -55, { max: 4_500_000 }),
      4: npcRaw('Duke', -64, { max: 5_500_000 }),
      19: npcRaw('Jimmy', 220, { max: 2_000_000 }),
      15: npcRaw('Leslie', 70, { max: 4_000_000 }),
    }, [10, 20, 21, 4, 19, 15]);
    const v = viewOf(loot);
    expect(v.phase).toBe('idle');
    expect(v.nearestL4).toEqual({ atL4: ['Jimmy'], nextUp: { name: 'Scrooge', remainSec: 140 * 60 } });
    expect(must(v.rows[0]).hints[0]?.text).toContain('距 L4 还有');
    expect(must(v.rows[4]).hints[0]?.text).toContain('已达 L4（已过 10m）');
    expect(must(v.rows[4]).hints[0]?.text).toContain('等下一场排期');
    expect(v.hint).toMatchObject({ tone: 'off', label: '未排期' });
    const none = viewOf(makeLoot({ 4: npcRaw('Duke', 10), 15: npcRaw('Leslie', -5) }, [4, 15]));
    expect(none.nearestL4).toEqual({ atL4: [], nextUp: { name: 'Duke', remainSec: 200 * 60 } });
  });
});

describe('buildView：官方降级（official）', () => {
  const official: Record<number, OfficialNpc | null> = {
    4: { id: 4, name: 'Duke', state: 'Hospital', details: 'Defeated by Vaeliahel', description: '', until: NOW + 79 * 60 },
    15: { id: 15, name: 'Leslie', state: 'Okay', details: 'Loot level I', description: 'Okay', until: null },
    19: null,
    20: { id: 20, name: 'Fernando', state: 'Hospital', details: 'Defeated by Alphajoe', description: '', until: NOW + 35 * 60 },
    21: { id: 21, name: 'Tiny', state: 'Okay', details: null, description: 'Okay', until: null },
  };
  const input: BuildViewInput = { lzpt: null, official, officialIds: [4, 15, 19, 20, 21, 10], source: 'official', nowSec: NOW };

  it('官方列集：住院倒计时 / 出院等级文本 / 不可用行 / 季节标签', () => {
    const v = must(buildView(input));
    expect(v.phase).toBe('fallback');
    expect(v.source).toBe('official');
    expect(v.rows).toEqual([]);
    expect(v.hint).toMatchObject({ tone: 'off', label: '降级态' });
    const rows = must(v.officialRows);
    expect(rows.map((r) => r.id)).toEqual([4, 15, 19, 20, 21, 10]);
    expect(must(rows[0])).toMatchObject({ name: 'Duke', available: true, inHospital: true, levelText: null, defeatedBy: 'Defeated by Vaeliahel', until: NOW + 79 * 60, remainSec: 79 * 60 });
    expect(must(rows[1])).toMatchObject({ name: 'Leslie', inHospital: false, levelText: 'Loot level I', defeatedBy: null, until: null, remainSec: null });
    expect(must(rows[2])).toMatchObject({ name: 'Jimmy', available: false, state: 'unavailable', levelText: null });
    expect(must(rows[4])).toMatchObject({ name: 'Tiny', inHospital: false, levelText: null });
    expect(must(rows[5])).toMatchObject({ name: 'Scrooge', seasonLabel: '12 月' });
  });

  it('官方全空 / 全部不可用 → null', () => {
    expect(buildView({ ...input, official: null })).toBeNull();
    expect(buildView({ ...input, official: { 4: null } })).toBeNull();
    expect(buildView({ ...input, officialIds: [] })).toBeNull();
  });
});

describe('nextPollDelayMs', () => {
  const base: Omit<PollContext, 'phase' | 'source' | 'failCount' | 'clearRemainSec' | 'rows'> = { nowSec: NOW };
  const row = (over: Partial<PollContext['rows'][number]> = {}): PollContext['rows'][number] => ({
    next: true, inHospital: false, hospOut: NOW - 220 * 60, level: 4, toL4Sec: -10 * 60, ...over,
  });

  it('优先级：official > failCount > attack > 临近窗口 > 常态', () => {
    expect(nextPollDelayMs({ ...base, phase: 'attack', source: 'official', failCount: 0, clearRemainSec: null, rows: [] })).toBe(POLL_OFFICIAL_MS);
    expect(nextPollDelayMs({ ...base, phase: 'attack', source: 'lzpt', failCount: 1, clearRemainSec: null, rows: [] })).toBe(POLL_BACKOFF_MS[0]);
    expect(nextPollDelayMs({ ...base, phase: 'attack', source: 'lzpt', failCount: 0, clearRemainSec: null, rows: [] })).toBe(POLL_ATTACK_MS);
    expect(nextPollDelayMs({ ...base, phase: 'scheduled', source: 'lzpt', failCount: 0, clearRemainSec: 600, rows: [] })).toBe(POLL_NEAR_MS);
    expect(nextPollDelayMs({ ...base, phase: 'scheduled', source: 'lzpt', failCount: 0, clearRemainSec: 601, rows: [] })).toBe(POLL_IDLE_MS);
    expect(nextPollDelayMs({ ...base, phase: 'idle', source: 'lzpt', failCount: 0, clearRemainSec: null, rows: [row()] })).toBe(POLL_IDLE_MS);
  });

  it('失败退避 15 → 30 → 60（failCount≥3 仍 60）；>0 压过临近窗口', () => {
    const ctx = (failCount: number): PollContext => ({ ...base, phase: 'scheduled', source: 'lzpt', failCount, clearRemainSec: 60, rows: [] });
    expect(nextPollDelayMs(ctx(1))).toBe(15_000);
    expect(nextPollDelayMs(ctx(2))).toBe(30_000);
    expect(nextPollDelayMs(ctx(3))).toBe(60_000);
    expect(nextPollDelayMs(ctx(9))).toBe(60_000);
  });

  it('临近窗口：待出院 ≤600 / 未到 IV 且距 L4 ≤600；非参战行不算', () => {
    const ctx = (rows: PollContext['rows']): PollContext => ({ ...base, phase: 'idle', source: 'lzpt', failCount: 0, clearRemainSec: null, rows });
    expect(nextPollDelayMs(ctx([row({ inHospital: true, hospOut: NOW + 600, level: 0, toL4Sec: null })]))).toBe(POLL_NEAR_MS);
    expect(nextPollDelayMs(ctx([row({ inHospital: true, hospOut: NOW + 601, level: 0, toL4Sec: null })]))).toBe(POLL_IDLE_MS);
    expect(nextPollDelayMs(ctx([row({ level: 3, toL4Sec: 600 })]))).toBe(POLL_NEAR_MS);
    expect(nextPollDelayMs(ctx([row({ level: 3, toL4Sec: 601 })]))).toBe(POLL_IDLE_MS);
    expect(nextPollDelayMs(ctx([row({ level: 3, toL4Sec: 600, next: false })]))).toBe(POLL_IDLE_MS);
    expect(nextPollDelayMs(ctx([row({ level: 5, toL4Sec: -100 })]))).toBe(POLL_IDLE_MS);
  });
});

describe('routineSlots / nextRoutineSlot（社区惯例估算，本地时区换算）', () => {
  it('TCT 时段 → 展示时区（默认北京 +8）：四场下一次出现与本地标签', () => {
    setDisplayTimezone(DEFAULT_DISPLAY_TZ);
    const t = Date.UTC(2026, 11, 27, 12, 52, 0) / 1000; // 北京 20:52 / TCT 12:52
    const slots = routineSlots(t);
    expect(slots.map((s) => s.tct)).toEqual(['06:00', '12:00', '17:30', '23:00']);
    expect(slots.map((s) => s.ts)).toEqual([
      Date.UTC(2026, 11, 28, 6, 0, 0) / 1000,
      Date.UTC(2026, 11, 28, 12, 0, 0) / 1000,
      Date.UTC(2026, 11, 27, 17, 30, 0) / 1000,
      Date.UTC(2026, 11, 27, 23, 0, 0) / 1000,
    ]);
    expect(slots.map((s) => s.localLabel)).toEqual(['次日 14:00', '次日 20:00', '次日 01:30', '次日 07:00']);
    expect(slots.map((s) => s.approximate)).toEqual([false, false, true, false]);
    const next = nextRoutineSlot(t);
    expect(next).toMatchObject({
      tct: '17:30', ts: Date.UTC(2026, 11, 27, 17, 30, 0) / 1000, localLabel: '次日 01:30',
      remainSec: 4 * 3600 + 38 * 60,
    });
  });

  it('换展示时区：本地标签变、UTC ts 不变；idle 视图带 routineSlots/nextRoutine 与估算行动提示', () => {
    setDisplayTimezone('UTC');
    const t = Date.UTC(2026, 11, 27, 10, 0, 0) / 1000;
    expect(routineSlots(t).map((s) => s.localLabel)).toEqual(['次日 06:00', '12:00', '17:30', '23:00']);
    expect(nextRoutineSlot(t)).toMatchObject({ tct: '12:00', localLabel: '12:00', remainSec: 2 * 3600 });
    const v = viewOf(makeLoot({ 4: npcRaw('Duke', 250) }, [4])); // NOW = 08:00 UTC
    expect(v.phase).toBe('idle');
    expect(v.routineSlots).toHaveLength(4);
    expect(v.nextRoutine).toMatchObject({ tct: '12:00', localLabel: '12:00', remainSec: 4 * 3600 });
    expect(v.hint.text).toBe('下一场尚未排期：按社区惯例估算约 12:00（TCT 12:00，约 4h 00m 00s 后）；已达 IV 的 NPC 见下表。');
  });

  it('非 idle（scheduled/attack/paused/fallback）不带惯例估算字段', () => {
    const scheduled = viewOf(makeLoot({ 4: npcRaw('Duke', 250) }, [4], { clear: NOW + 300 }));
    expect(scheduled.routineSlots).toBeNull();
    expect(scheduled.nextRoutine).toBeNull();
    const paused = viewOf(makeLoot({ 4: npcRaw('Duke', 250) }, [4], { reason: 'Halloween' }));
    expect(paused.routineSlots).toBeNull();
  });
});
