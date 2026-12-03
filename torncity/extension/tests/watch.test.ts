// 监视域单测：状态口径（v0.7.27 规则=状态条件）+ 预算 + 官方响应解析
// 数据形状取自 2026-12-02 实测样本（docs/监视/需求文档.md §10）
import { describe, expect, it } from 'vitest';
import {
  DEFAULT_RULES, batchText, cloneRules, detailOfRules, eventText, hasAnyRule, hitsOf, migrateRules, parseBazaar,
  parseBounties, parseProfile, parseTravel, perTickBudget, planRate, statesOf, summaryOfRules, transitionsOf,
  watchesDim, type WatchRules, type WatchSnapshot,
} from '../lib/watch';

const T = 1_700_000_000;
const NOW = T * 1000;

function snap(patch: Partial<WatchSnapshot> = {}): WatchSnapshot {
  return {
    state: 'Okay', description: 'Okay', detail: '', until: 0,
    online: 'Offline', lastActionTs: T - 600, bazaar: null, bounty: null, ...patch,
  };
}

/** 全勾（除「OK」这类常驻值外都勾上，便于逐条验证） */
function allRules(): WatchRules {
  const r = cloneRules(DEFAULT_RULES);
  r.bounty.has = true; r.bounty.none = true;
  r.state.hospital = true; r.state.jail = true; r.state.okay = true;
  r.loc.torn = true; r.loc.flying = true; r.loc.abroad = true;
  r.online.online = true; r.online.offline = true;
  r.bazaar.open = true; r.bazaar.closed = true;
  return r;
}

describe('parse（官方响应 → 快照）', () => {
  it('v1 profile 是顶层 status/last_action（不是 v2 的 profile 嵌套）', () => {
    const p = parseProfile({
      player_id: 123, name: 'Kresk', level: 42,
      status: { description: 'In hospital for 1 mins', details: '', state: 'Hospital', color: 'red', until: T + 60 },
      last_action: { status: 'Online', timestamp: T - 5, relative: '5 seconds ago' },
    });
    expect(p).toMatchObject({ xid: 123, state: 'Hospital', until: T + 60, online: 'Online' });
  });

  it('飞行文案 Traveling from X to Y → 目的地；无 ETA', () => {
    expect(parseTravel('Traveling from Torn to Japan')).toEqual({ origin: 'Torn', destination: 'Japan' });
    const p = parseProfile({
      player_id: 1, name: 'A', level: 1,
      status: { state: 'Traveling', description: 'Traveling from Torn to Japan', until: 0 },
      last_action: { status: 'Offline', timestamp: T },
    });
    expect(p.detail).toBe('Japan');
    expect(p.until).toBe(0);
  });

  it('他人摊位只有开/关（物品数组恒空也照判）', () => {
    expect(parseBazaar({ bazaar_is_open: true, bazaar_exists: true, bazaar_timestamp: 100, bazaar: [] }))
      .toEqual({ open: true, exists: true, ts: 100 });
  });

  it('悬赏：条数/总额/键，匿名与原因可为空', () => {
    const b = parseBounties({
      bounties_timestamp: 100,
      bounties: [
        { lister_id: 9, reward: 1_000_000, reason: 'BHG', is_anonymous: false },
        { lister_id: null, reward: 500_000, reason: null, is_anonymous: true },
      ],
    });
    expect(b).toMatchObject({ count: 2, total: 1_500_000 });
    expect(b?.keys).toEqual(['9:BHG:1000000', 'anon::500000']);
  });
});

describe('状态模型', () => {
  it('快照 → 五个维度的当前值', () => {
    expect(statesOf(snap({ state: 'Hospital', until: T + 60 }))).toMatchObject({ state: 'hospital', loc: 'unknown' });
    expect(statesOf(snap({ state: 'Federal' }))).toMatchObject({ state: 'jail' });
    expect(statesOf(snap({ state: 'Traveling', detail: 'Japan' }))).toMatchObject({ loc: 'flying' });
    expect(statesOf(snap({ state: 'Abroad', detail: 'Japan' }))).toMatchObject({ loc: 'abroad' });
    expect(statesOf(snap({ state: 'Okay', online: 'Online' }))).toMatchObject({ state: 'okay', loc: 'torn', online: 'online' });
    expect(statesOf(snap({ bounty: { count: 2, total: 1, keys: [], ts: T } }))).toMatchObject({ bounty: 'has' });
    expect(statesOf(snap({ bazaar: { open: true, exists: true, ts: T } }))).toMatchObject({ bazaar: 'open' });
    expect(statesOf(null)).toMatchObject({ bounty: 'unknown', state: 'other' });
  });

  it('命中 = 当前值就在勾选里（任意一条即命中）', () => {
    const r = cloneRules(DEFAULT_RULES);
    r.state.hospital = true;
    r.bounty.has = true;
    expect(hitsOf(r, snap({ state: 'Hospital' })).map((h) => h.dim)).toEqual(['state']);
    expect(hitsOf(r, snap({ bounty: { count: 1, total: 9, keys: [], ts: T } })).map((h) => h.dim)).toEqual(['bounty']);
    expect(hitsOf(r, snap())).toEqual([]);          // OK 没勾 → 不命中
    expect(hitsOf(r, null)).toEqual([]);            // 没数据不算命中
  });

  it('维度是否被盯：决定卡片显不显示这一行', () => {
    const r = cloneRules(DEFAULT_RULES);
    expect(watchesDim(r, 'bazaar')).toBe(false);
    r.bazaar.closed = true;
    expect(watchesDim(r, 'bazaar')).toBe(true);
  });

  it('默认全不勾；任意状态算「选了」', () => {
    expect(hasAnyRule(DEFAULT_RULES)).toBe(false);
    const r = cloneRules(DEFAULT_RULES);
    r.loc.abroad = true;
    expect(hasAnyRule(r)).toBe(true);
  });
});

describe('状态转移 → 记录', () => {
  it('首拍只作基线；值没变不出声', () => {
    expect(transitionsOf(null, snap(), allRules(), NOW)).toEqual([]);
    expect(transitionsOf(snap(), snap(), allRules(), NOW)).toEqual([]);
  });

  it('进入勾选的状态才出声：住院 / 恢复 OK', () => {
    const r = cloneRules(DEFAULT_RULES);
    r.state.hospital = true;
    r.state.okay = true;
    const into = transitionsOf(snap(), snap({ state: 'Hospital', until: T + 60 }), r, NOW);
    expect(into.map((e) => e.type)).toEqual(['hit.state']);
    expect(into[0].data).toMatchObject({ value: 'hospital', label: '住院' });
    const out = transitionsOf(snap({ state: 'Hospital', until: T - 1 }), snap(), r, NOW);
    expect(out.map((e) => e.type)).toEqual(['hit.state']);
    expect(out[0].data).toMatchObject({ value: 'okay' });
  });

  it('发生时刻：出院取上一拍记下的出院时刻，住院取发现时刻（不把释放时间当发生时间）', () => {
    const r = cloneRules(DEFAULT_RULES);
    r.state.hospital = true;
    r.state.okay = true;
    // 上一拍：住院到 T+60 结束；这一拍已恢复 OK → 发生时刻就是 T+60
    const out = transitionsOf(snap({ state: 'Hospital', until: T + 60 }), snap(), r, NOW + 70_000);
    expect(out[0].occurredAt).toBe((T + 60) * 1000);
    // 进入住院：官方没给入院时刻，只能记发现时刻
    const into = transitionsOf(snap(), snap({ state: 'Hospital', until: T + 86_400 }), r, NOW);
    expect(into[0].occurredAt).toBe(NOW);
  });

  it('没勾的状态不出声（只盯住院时，出院不提示）', () => {
    const r = cloneRules(DEFAULT_RULES);
    r.state.hospital = true;
    expect(transitionsOf(snap({ state: 'Hospital' }), snap(), r, NOW)).toEqual([]);
  });

  it('位置：起飞 / 海外 / 回 Torn', () => {
    const r = cloneRules(DEFAULT_RULES);
    r.loc.flying = true; r.loc.abroad = true; r.loc.torn = true;
    expect(transitionsOf(snap(), snap({ state: 'Traveling', detail: 'Japan' }), r, NOW).map((e) => e.data.value)).toEqual(['flying']);
    expect(transitionsOf(snap({ state: 'Traveling' }), snap({ state: 'Abroad', detail: 'Japan' }), r, NOW).map((e) => e.data.value)).toEqual(['abroad']);
    expect(transitionsOf(snap({ state: 'Abroad', detail: 'Japan' }), snap(), r, NOW).map((e) => e.data.value)).toEqual(['torn']);
  });

  it('悬赏：有无悬赏是状态，出现时提示一次', () => {
    const r = cloneRules(DEFAULT_RULES);
    r.bounty.has = true;
    const zero = { count: 0, total: 0, keys: [], ts: T };
    const two = { count: 2, total: 3_000_000, keys: ['a', 'b'], ts: T };
    expect(transitionsOf(snap({ bounty: zero }), snap({ bounty: two }), r, NOW).map((e) => e.type)).toEqual(['hit.bounty']);
    expect(transitionsOf(snap({ bounty: two }), snap({ bounty: { ...two, count: 3, total: 4_000_000 } }), r, NOW)).toEqual([]); // 仍是有悬赏
  });

  it('上一拍值未知（慢车道还没拉到）不当作转移', () => {
    const r = cloneRules(DEFAULT_RULES);
    r.bounty.has = true;
    expect(transitionsOf(snap({ bounty: null }), snap({ bounty: { count: 1, total: 1, keys: ['x'], ts: T } }), r, NOW)).toEqual([]);
  });

  it('悬赏：有/无是两个状态，盯「无悬赏」时清除才提示', () => {
    const r = cloneRules(DEFAULT_RULES);
    r.bounty.none = true;
    const one = { count: 1, total: 1000, keys: ['a'], ts: T };
    const zero = { count: 0, total: 0, keys: [], ts: T };
    expect(hitsOf(r, snap({ bounty: zero })).map((h) => h.dim)).toEqual(['bounty']);
    expect(hitsOf(r, snap({ bounty: one }))).toEqual([]);
    const cleared = transitionsOf(snap({ bounty: one }), snap({ bounty: zero }), r, NOW);
    expect(cleared.map((e) => e.data.value)).toEqual(['none']);
    expect(transitionsOf(snap({ bounty: zero }), snap({ bounty: one }), r, NOW)).toEqual([]); // 变成不盯的状态，不响
  });

  it('摆摊：开门 / 关门', () => {
    const r = cloneRules(DEFAULT_RULES);
    r.bazaar.open = true; r.bazaar.closed = true;
    const closed = { open: false, exists: true, ts: T };
    const open = { open: true, exists: true, ts: T };
    expect(transitionsOf(snap({ bazaar: closed }), snap({ bazaar: open }), r, NOW).map((e) => e.data.value)).toEqual(['open']);
    expect(transitionsOf(snap({ bazaar: open }), snap({ bazaar: closed }), r, NOW).map((e) => e.data.value)).toEqual(['closed']);
  });

  it('上线/下线是状态', () => {
    const r = cloneRules(DEFAULT_RULES);
    r.online.online = true; r.online.offline = true;
    expect(transitionsOf(snap(), snap({ online: 'Online' }), r, NOW).map((e) => e.data.value)).toEqual(['online']);
    expect(transitionsOf(snap({ online: 'Online' }), snap(), r, NOW).map((e) => e.data.value)).toEqual(['offline']);
  });
});

describe('老规则迁移', () => {
  it('事件开关 → 状态值（勾过就等价于盯它落到的状态）', () => {
    const old = {
      bounty: { add: false, clear: true, change: false },
      travel: { depart: true, abroad: false, torn: true },
      st: { online: true, offline: false, hosp: true, hospOut: true, jail: false, jailOut: false },
      bz: { open: true, close: false },
    };
    const r = migrateRules(old);
    expect(r.bounty.has).toBe(false);       // 老「新增悬赏」没勾
    expect(r.bounty.none).toBe(true);       // 老「清零」= 盯「无悬赏」
    expect(r.state.hospital).toBe(true);
    expect(r.state.okay).toBe(true);
    expect(r.loc.flying).toBe(true);
    expect(r.loc.torn).toBe(true);
    expect(r.online.online).toBe(true);
    expect(r.bazaar.open).toBe(true);
    expect(r.bazaar.closed).toBe(false);
  });

  it('已经是新结构就原样返回', () => {
    const r = migrateRules(cloneRules(DEFAULT_RULES));
    expect(hasAnyRule(r)).toBe(false);
  });
});

describe('预算', () => {
  it('预算够时周期按配置走', () => {
    const p = planRate(5, 60, 300, 30);
    expect(p.overBudget).toBe(false);
    expect(p.effectiveInterval).toBe(60);
    expect(p.fastPerMin).toBeCloseTo(5);
    expect(p.slowPerMin).toBeCloseTo(1);
  });

  it('超预算时拉长快车道周期', () => {
    const p = planRate(20, 30, 300, 30);
    expect(p.overBudget).toBe(true);
    expect(p.effectiveInterval).toBe(46);
  });

  it('目标再多也先压慢车道', () => {
    const p = planRate(100, 30, 300, 30);
    expect(p.overBudget).toBe(true);
    expect(p.slowPerMin).toBeCloseTo(9);
    expect(p.bountyEffective).toBeGreaterThan(300);
    expect(Number.isFinite(p.effectiveInterval)).toBe(true);
  });

  it('每拍预算按 tick 时长折算', () => {
    expect(perTickBudget(30, 30_000)).toBe(15);
    expect(perTickBudget(30, 5_000)).toBe(2);
    expect(perTickBudget(1, 1_000)).toBe(1);
  });
});

describe('文案', () => {
  it('规则摘要只列维度，悬停版列到状态值', () => {
    const r = cloneRules(DEFAULT_RULES);
    r.state.hospital = true; r.state.okay = true; r.bounty.has = true;
    expect(summaryOfRules(r)).toBe('悬赏 · 状态');
    expect(detailOfRules(r)).toBe('悬赏（有悬赏） · 状态（住院/OK（可行动））');
    expect(summaryOfRules(DEFAULT_RULES)).toBe('未选监视项');
  });

  it('批量通知正文带分隔符与总数（曾拼成「A、B、C5 条变化」）', () => {
    expect(batchText(['Kresk', 'Beru'], 2)).toBe('Kresk、Beru 等 2 条变化');
    expect(batchText(['A', 'B', 'C', 'D'], 7)).toBe('A、B、C 等 7 条变化');
    expect(batchText(['Kresk'], 1)).toBe('Kresk 有变化');
  });

  it('通知文案按状态值给', () => {
    const base = { xid: 1, at: NOW, occurredAt: null, read: false } as const;
    expect(eventText({ ...base, type: 'hit.bounty', data: { count: 2, total: 4_500_000 } }, 'Kresk'))
      .toBe('Kresk 有悬赏了（2 条，合计 $4.5m）');
    expect(eventText({ ...base, type: 'hit.loc', data: { value: 'torn' } }, 'Kresk')).toBe('Kresk 回到 Torn');
    expect(eventText({ ...base, type: 'hit.state', data: { value: 'hospital' } }, 'Kresk')).toBe('Kresk 住院了');
    expect(eventText({ ...base, type: 'hit.bounty', data: { value: 'none' } }, 'Kresk')).toBe('Kresk 没有悬赏了');
  });
});
