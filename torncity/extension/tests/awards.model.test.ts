// 荣誉奖项域 · 视图模型纯函数测试（docs/荣誉奖项/技术文档.md §9；口径依据需求文档 §6）
import { describe, expect, it } from 'vitest';
import {
  buildBlocks, buildViews, circPct, CIRC_BASE, displayCats, filterAwards,
  mergeAward, pctOf, sortByRarity, sortGroup, stateOf,
} from '../lib/awards';
import type { AwardDetail, AwardView, AwardsDict, CatalogEntry } from '../lib/awards';

const entry = (over: Partial<CatalogEntry> = {}): CatalogEntry => ({
  id: 1, name: 'Wham!', desc: 'Deal over 100,000 total damage', cat: 'attacking',
  rarity: 'Limited', circ: 31420, equipped: 9880, crimesV: null, ...over,
});

const detail = (over: Partial<AwardDetail> = {}): AwardDetail => ({
  id: 1, unlocked: false, ts: null, tracked: true, prog: null, ...over,
});

const merge = (e: CatalogEntry, d?: AwardDetail, dict: AwardsDict = {}): AwardView =>
  mergeAward('honor', e, d, dict);

describe('三态判定（需求 §6.2：medal 无 progress 与 honor 未追踪同口径）', () => {
  it('已解锁 / 解锁中（有进度）/ 未解锁·无进度', () => {
    expect(stateOf(detail({ unlocked: true, ts: 1700000000 }))).toBe('unlocked');
    expect(stateOf(detail({ prog: { current: 74322, target: 100000 } }))).toBe('inprog');
    expect(stateOf(detail({ tracked: false }))).toBe('noprog');
    expect(stateOf(detail({ tracked: null }))).toBe('noprog');
    expect(stateOf(undefined)).toBe('noprog');
  });

  it('无 user 详情（目录有、类别响应没有）→ 归未解锁·无进度，不丢弃', () => {
    expect(merge(entry()).state).toBe('noprog');
  });
});

describe('进度与边界（需求 §7.3：100% 待官方结算）', () => {
  it('pctOf 取整并钳制 0-100；target 非法为 null', () => {
    expect(pctOf({ current: 74322, target: 100000 })).toBe(74);
    expect(pctOf({ current: 990, target: 1000 })).toBe(99);
    expect(pctOf({ current: 1200, target: 1000 })).toBe(100);
    expect(pctOf({ current: 0, target: 0 })).toBeNull();
    expect(pctOf(null)).toBeNull();
  });

  it('current ≥ target 且未解锁 → settled=true、pct=100（官方结算延迟，不置 ✓）', () => {
    const v = merge(entry(), detail({ prog: { current: 1000, target: 1000 } }));
    expect(v.settled).toBe(true);
    expect(v.pct).toBe(100);
    expect(v.state).toBe('inprog');   // 仍是解锁中，不是已解锁
  });
});

describe('合并口径（需求 §3.3：状态/时间/进度以 user 为准，稀有度/描述以目录为准）', () => {
  it('user 详情优先于 roster；roster 可单独提供已解锁', () => {
    const roster = new Map([[1, 1700000000]]);
    const progress = new Map([[1, detail({ unlocked: true, ts: 1750000000 })]]);
    const v = buildViews('honor', [entry()], roster, progress, {})[0];
    expect(v.state).toBe('unlocked');
    expect(v.ts).toBe(1750000000);    // detailed 响应（权威）覆盖 roster
  });

  it('roster 提供解锁时间（detailed 未到时先渲染骨架数据）', () => {
    const v = buildViews('honor', [entry()], new Map([[1, 1700000000]]), new Map(), {})[0];
    expect(v.state).toBe('unlocked');
    expect(v.ts).toBe(1700000000);
  });

  it('翻译：词典命中中文，未命中英文兜底；名称来源标记', () => {
    const dict = { 'honor:1': { n: '砰!', d: '造成超过 100,000 点总伤害', s: 'torn-cn' } };
    const v = merge(entry(), detail(), dict);
    expect(v.nameZh).toBe('砰!');
    expect(v.nameSource).toBe('dict');
    expect(v.descZh).toBe('造成超过 100,000 点总伤害');
    const v2 = merge(entry({ id: 2 }), detail({ id: 2 }));
    expect(v2.nameZh).toBe('Wham!');
    expect(v2.nameSource).toBe('en');
  });

  it('稀有度/流通量/佩戴数来自目录；犯罪口径透传', () => {
    const v = merge(entry({ crimesV: 'v2' }), detail());
    expect(v.rarityZh).toBe('有限');
    expect(v.rarityLv).toBe(4);
    expect(v.circ).toBe(31420);
    expect(v.equipped).toBe(9880);
    expect(v.crimesV).toBe('v2');
  });
});

describe('circPct（D6：固定基数约 7 万，一位小数）', () => {
  it('circulation 解读', () => {
    expect(circPct(31420)).toBeCloseTo(Math.round(31420 / CIRC_BASE * 1000) / 10, 5);
    expect(circPct(70000)).toBe(100);
    expect(circPct(null)).toBeNull();
    expect(circPct(0)).toBe(0);
  });
});

describe('组内排序（需求 §6.1）', () => {
  const view = (over: Partial<AwardView>): AwardView => merge(
    entry(over.id != null ? { id: over.id } : {}),
    detail(),
  );

  it('已解锁：解锁时间倒序（新拿的在前），平局按 id', () => {
    const a = { ...view({ id: 1 }), state: 'unlocked' as const, ts: 100 };
    const b = { ...view({ id: 2 }), state: 'unlocked' as const, ts: 300 };
    const c = { ...view({ id: 3 }), state: 'unlocked' as const, ts: 200 };
    expect(sortGroup([a, b, c], 'unlocked').map((v) => v.id)).toEqual([2, 3, 1]);
  });

  it('解锁中：完成百分比倒序（接近达成在前），平局按 current 倒序', () => {
    const mk = (id: number, cur: number, tgt: number): AwardView => ({
      ...view({ id }), state: 'inprog', prog: { current: cur, target: tgt }, pct: pctOf({ current: cur, target: tgt }),
    });
    const arr = [mk(1, 74322, 1000000), mk(2, 990, 1000), mk(3, 74322, 100000), mk(4, 990, 2000)];
    // 99%(2) > 74%(3) > 49%(4) > 7%(1)：无平局，纯百分比倒序
    expect(sortGroup(arr, 'inprog').map((v) => v.id)).toEqual([2, 3, 4, 1]);
  });

  it('未解锁·无进度：稀有度升序（稀有的在前），同级按 id 升序', () => {
    const mk = (id: number, lv: number): AwardView => ({ ...view({ id }), state: 'noprog', rarityLv: lv });
    const arr = [mk(3, 2), mk(1, 2), mk(4, 1), mk(2, 5)];
    expect(sortGroup(arr, 'noprog').map((v) => v.id)).toEqual([4, 1, 3, 2]);
  });

  it('按稀有度拉平视图（D3）：已解锁在前，组内稀有 → 常见', () => {
    const mk = (id: number, lv: number, unlocked: boolean): AwardView => ({
      ...view({ id }), state: unlocked ? 'unlocked' : 'noprog', rarityLv: lv,
    });
    const arr = [mk(1, 5, true), mk(2, 1, false), mk(3, 3, false), mk(4, 6, true), mk(5, 2, false)];
    // 已解锁（1,4）在前（同级按 rarityLv 升序），未解锁按稀有→常见（r1→r3）
    expect(sortByRarity(arr).map((v) => v.id)).toEqual([1, 4, 2, 5, 3]);
  });
});

describe('筛选与区块（需求 §7.4 / D8）', () => {
  // 每条目 name/desc 各不相同（否则搜索用例会互相污染）
  const dict: AwardsDict = { 'honor:1': { n: '砰!', d: '造成超过 100,000 点总伤害', s: 'torn-cn' } };
  const views: AwardView[] = [
    { ...merge(entry({ id: 1 }), detail({ unlocked: true, ts: 100 }), dict), cat: 'attacking' },
    { ...merge(entry({ id: 2, name: 'Lead Salad', desc: 'Fire 100,000 rounds' }), detail({ prog: { current: 500, target: 1000 } })), cat: 'attacking' },
    { ...merge(entry({ id: 3, name: 'Boss Fight', desc: "Participate in the defeat of Lootable NPC's", cat: 'crimes' }), detail({ tracked: false })), cat: 'crimes' },
    { ...merge(entry({ id: 4, name: 'Halloween', desc: 'Awarded during the 2016 event', cat: 'crimes', rarity: 'Extremely Rare' }), detail()), cat: 'crimes' },
  ];

  it('状态过滤 + 稀有度过滤 + 中英文搜索叠加', () => {
    expect(filterAwards(views, { states: new Set(['unlocked']), rarities: new Set(), q: '' })).toHaveLength(1);
    expect(filterAwards(views, { states: new Set(), rarities: new Set([1]), q: '' })).toHaveLength(1);
    expect(filterAwards(views, { states: new Set(), rarities: new Set(), q: 'wham' })).toHaveLength(1);
    expect(filterAwards(views, { states: new Set(), rarities: new Set(), q: '总伤害' })).toHaveLength(1);   // 词典中文命中 descZh
    expect(filterAwards(views, { states: new Set(), rarities: new Set(), q: 'DEAL' })).toHaveLength(1);    // 英文原文命中 descEn（大小写不敏感）
    expect(filterAwards(views, { states: new Set(), rarities: new Set(), q: '不存在' })).toHaveLength(0);
    expect(filterAwards(views, { states: new Set(['inprog']), rarities: new Set([4]), q: 'lead' })).toHaveLength(1);   // 三条件叠加
  });

  it('buildBlocks：分组顺序固定（已解锁→解锁中→未解锁·无进度），空组不出现', () => {
    const blocks = buildBlocks('honor', views, ['attacking', 'crimes'], 'group');
    expect(blocks).toHaveLength(2);
    const atk = blocks[0];
    expect(atk.catZh).toBe('攻击');
    expect(atk.unlocked).toBe(1);
    expect(atk.total).toBe(2);
    expect(atk.groups.map((g) => g.state)).toEqual(['unlocked', 'inprog']);
  });

  it('buildBlocks：按稀有度模式 = 单组不分状态；单类别视图只出该类别', () => {
    const blocks = buildBlocks('honor', views, ['crimes'], 'rarity');
    expect(blocks).toHaveLength(1);
    expect(blocks[0].groups).toHaveLength(1);
    expect(blocks[0].groups[0].items.map((v) => v.id)).toEqual([4, 3]);   // 稀有在前
  });

  it('类别区块计数用目录全集（filtered 前的 n/m 由调用方传入 views 决定）', () => {
    const blocks = buildBlocks('honor', views, ['gym'], 'group');
    expect(blocks).toHaveLength(0);   // 没有该类别条目 → 不渲染空块
  });
});

describe('displayCats（类别双枚举分治：展示用目录枚举，2026-12-07）', () => {
  it('按固定顺序输出目录中实际存在的类别；目录新类别追加末尾不丢', () => {
    const rows = [
      entry({ id: 1, cat: 'miscellaneous' }),   // 目录新类别，DISPLAY_CATS 首选清单之外也不该丢
      entry({ id: 2, cat: 'crime' }),
      entry({ id: 3, cat: 'rank' }),
      entry({ id: 4, cat: 'combat' }),
    ];
    const cats = displayCats('medal', rows);
    expect(cats).toEqual(['rank', 'combat', 'crime', 'miscellaneous']);
  });

  it('目录不存在的首选类别不输出（按钮条不出 0/0 死按钮）', () => {
    const cats = displayCats('medal', [entry({ id: 1, cat: 'crime' })]);
    expect(cats).toEqual(['crime']);
  });

  it('honor 目录含 default（官方未分类）也在展示清单内', () => {
    const cats = displayCats('honor', [entry({ id: 1, cat: 'default' })]);
    expect(cats).toEqual(['default']);
  });
});
