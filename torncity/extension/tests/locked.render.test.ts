// 锁定物品 · 详情卡视图模型（两层展示：L1 catalog 永远在 + L2 锁时快照有什么显示什么）
import { describe, expect, it } from 'vitest';
import { catalogItem } from '../lib/catalog';
import { displayOf, statusOf, summarize, type LockedItem } from '../lib/locked';

const now = Date.UTC(2026, 11, 9, 12, 0, 0);
const base = (over: Partial<LockedItem> = {}): LockedItem => ({
  key: 'u:13532478588', scope: 'instance', itemId: 26, instanceId: 13532478588,
  name: 'AK-47', lockedAt: now - 1000, updated: now - 1000, lastSeenAt: now - 2000, ...over,
});

describe('statusOf · 三态（方案 §4.2：文案不说「已消失」）', () => {
  it('未校验 / 在库 / 未在库存见到', () => {
    expect(statusOf(base(), now, 0)).toBe('unknown');
    expect(statusOf(base({ lastSeenAt: now - 100 }), now, now - 200)).toBe('stock');
    expect(statusOf(base({ lastSeenAt: now - 5000 }), now, now - 200)).toBe('missing');
  });
});

describe('displayOf · 基线 vs 实例 + 区块装配', () => {
  it('AK-47：Damage 59.25 与官方基础 56 并列，加成与来源都在', () => {
    const d = displayOf(base({
      snapshot: {
        itemId: 26, name: 'AK-47', instanceId: 13532478588, source: 'row', capturedAt: now - 1000,
        stats: { damage: 59.25, accuracy: 54.78 }, bonuses: [{ name: 'Warlord', desc: '15% respect' }],
        rarity: 'yellow', value: 506,
      },
    }), catalogItem(26), now, now - 200);
    expect(d.sections.map((s) => s.title)).toContain('数值 · 基线 vs 实例');
    const stats = d.sections.find((s) => s.title === '数值 · 基线 vs 实例');
    expect(stats?.rows.find((r) => r.k.includes('Damage'))).toMatchObject({ v: '59.25', hint: '基础 56' });
    expect(d.sections.find((s) => s.title === '加成')?.rows[0]).toMatchObject({ k: 'Warlord' });
    expect(d.scopeLabel).toContain('#13532478588');
  });

  it('非武器消失后仍有 L1：药品的 effect 与整类粒度照常展示', () => {
    const d = displayOf(base({ key: 't:732', scope: 'type', itemId: 732, instanceId: null, name: 'Blood Bag' }), catalogItem(732), now, now - 200);
    expect(d.sections.find((s) => s.title === '身份')?.rows.some((r) => r.v === 'Medical')).toBe(true);
    expect(d.sections.some((s) => s.rows.some((r) => r.v.length > 0))).toBe(true);
  });

  it('catalog 查不到也不空白：用锁时名字与 rawText 兜底', () => {
    const d = displayOf(base({
      itemId: 999999, name: 'Unknown Item',
      snapshot: {
        itemId: 999999, name: 'Unknown Item', source: 'identity', capturedAt: now,
        rawText: '行内原文 Some raw text',
      },
    }), null, now, 0);
    expect(d.name).toBe('Unknown Item');
    expect(d.sections.some((s) => s.rows.some((r) => r.v.includes('行内原文')))).toBe(true);
  });

  it('防具按 coverage 区块 + Armor 优先排序', () => {
    const armor = catalogItem(32);   // Leather Vest，schema 3 里有 coverage
    expect(armor?.details?.kind).toBe('armor');
    const d = displayOf(base({ itemId: 32, name: armor?.name ?? 'Leather Vest', snapshot: {
      itemId: 32, name: armor?.name ?? 'Leather Vest', source: 'row', capturedAt: now, stats: { armor: 120 },
    } }), armor, now, 0);
    expect(d.sections.find((s) => s.title === '覆盖率')?.rows.length).toBeGreaterThan(0);
    expect(d.sections.find((s) => s.title === '数值 · 基线 vs 实例')?.rows[0]?.k).toContain('Armor');
  });
});

describe('summarize · 列表一行摘要', () => {
  it('整类锁讲类型 / 效果；实例锁讲前几个数值与加成', () => {
    expect(summarize(base({ key: 't:732', scope: 'type', itemId: 732, instanceId: null }), catalogItem(732))).toContain('Medical');
    expect(summarize(base({ snapshot: {
      itemId: 26, name: 'AK-47', source: 'row', capturedAt: now,
      stats: { damage: 59.25, accuracy: 54.78 }, bonuses: [{ name: 'Warlord' }],
    } }), catalogItem(26))).toContain('damage 59.25');
    expect(summarize(base(), catalogItem(26))).toBe('仅记录身份');
  });
});
