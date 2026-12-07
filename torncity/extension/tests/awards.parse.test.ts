// 荣誉奖项域 · API 响应解析测试（防御性归一化；契约依据 docs/torn-openapi.json 快照 §2.2）
import { describe, expect, it } from 'vitest';
import { parseHonorsDetailed, parseMedalsDetailed, parseRoster } from '../lib/awards';

describe('parseRoster（cat=all 清单：只有 id + timestamp）', () => {
  it('顶层形态', () => {
    expect(parseRoster({ honors: [{ id: 260, timestamp: 1747021440 }, { id: 261, timestamp: 1754092800 }] }))
      .toEqual([{ id: 260, ts: 1747021440 }, { id: 261, ts: 1754092800 }]);
    expect(parseRoster({ medals: [{ id: 26, timestamp: 1648000000 }] }))
      .toEqual([{ id: 26, ts: 1648000000 }]);
  });

  it('data 包裹形态（v2 偶发）', () => {
    expect(parseRoster({ data: { honors: [{ id: 1, timestamp: 100 }] } }))
      .toEqual([{ id: 1, ts: 100 }]);
  });

  it('脏行跳过（id/timestamp 缺失或非数值）；非数组返回空', () => {
    expect(parseRoster({ honors: [{ id: 1 }, { id: 'x', timestamp: 1 }, { timestamp: 2 }, 'bad', { id: 3, timestamp: 300 }] }))
      .toEqual([{ id: 3, ts: 300 }]);
    expect(parseRoster({ honors: 'nope' })).toEqual([]);
    expect(parseRoster(null)).toEqual([]);
  });
});

describe('parseHonorsDetailed（荣誉：is_unlocked / is_tracked / timestamp / progress）', () => {
  const detailed = {
    honors: [
      { id: 260, name: 'Wham!', description: 'Deal over 100,000 total damage', is_unlocked: true, is_tracked: true, timestamp: 1747021440, progress: null },
      { id: 249, name: 'Lead Salad', description: 'Fire 100,000 rounds', is_unlocked: false, is_tracked: true, timestamp: null, progress: { current: 74322, target: 100000 } },
      { id: 241, name: 'Boss Fight', description: 'Participate in the defeat of Lootable NPC\'s', is_unlocked: false, is_tracked: false, timestamp: null, progress: null },
    ],
  };

  it('三种状态字段归一化', () => {
    const [unlocked, inprog, noprog] = parseHonorsDetailed(detailed);
    expect(unlocked).toEqual({ id: 260, unlocked: true, ts: 1747021440, tracked: true, prog: null });
    expect(inprog).toEqual({ id: 249, unlocked: false, ts: null, tracked: true, prog: { current: 74322, target: 100000 } });
    expect(noprog).toEqual({ id: 241, unlocked: false, ts: null, tracked: false, prog: null });
  });

  it('已解锁时 progress 恒置 null（即使 API 误返回）', () => {
    const rows = parseHonorsDetailed({ honors: [{ id: 1, is_unlocked: true, timestamp: 5, progress: { current: 1, target: 2 } }] });
    expect(rows[0].prog).toBeNull();
  });

  it('字段防御：is_tracked 缺失 → null；progress 非法对象 → null；target ≤ 0 → null', () => {
    const rows = parseHonorsDetailed({ honors: [
      { id: 1, is_unlocked: false },
      { id: 2, is_unlocked: false, progress: 'bad' },
      { id: 3, is_unlocked: false, progress: { current: 5, target: 0 } },
    ] });
    expect(rows[0].tracked).toBeNull();
    expect(rows[0].prog).toBeNull();
    expect(rows[1].prog).toBeNull();
    expect(rows[2].prog).toBeNull();
    expect(rows[2].tracked).toBeNull();
  });
});

describe('parseMedalsDetailed（奖章：无 is_tracked 字段，恒 null）', () => {
  it('与荣誉同构，tracked 恒为 null', () => {
    const rows = parseMedalsDetailed({ medals: [
      { id: 44, name: 'Busts 2,500', is_unlocked: false, timestamp: null, progress: { current: 2481, target: 2500 } },
      { id: 26, is_unlocked: true, timestamp: 1648000000, progress: null },
    ] });
    expect(rows[0]).toEqual({ id: 44, unlocked: false, ts: null, tracked: null, prog: { current: 2481, target: 2500 } });
    expect(rows[1]).toEqual({ id: 26, unlocked: true, ts: 1648000000, tracked: null, prog: null });
  });
});
