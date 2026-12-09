// catalog schema 3：官方 details / description 的保留与防御性归一
// 数据源形态见 lib/catalog/types.ts 的 RawItem；这里用合成数据，不依赖磁盘快照。
import { describe, expect, it } from 'vitest';
import { buildCatalog, type CatalogSource } from '../lib/catalog';

const base = {
  name: 'X', type: 'Weapon', subType: 'Rifle', category: 'Primary',
  effect: null, requirement: null, tradable: true, shops: [],
};

function source(items: Record<string, unknown>): CatalogSource {
  return {
    items: { schema: 3, generatedAt: '2026-12-09T00:00:00.000Z', count: Object.keys(items).length, items } as CatalogSource['items'],
    stocks: { schema: 1, generatedAt: '2026-12-09T00:00:00.000Z', count: 0, stocks: {} },
    shops: { schema: 1, generatedAt: '2026-12-09T00:00:00.000Z', count: 0, shops: {} },
    meta: { schema: 1, generatedAt: '2026-12-09T00:00:00.000Z', sources: [], itemImageRule: 'https://example.test/{id}.png' },
  };
}

describe('catalog schema 3 · details', () => {
  it('武器：baseStats / category / stealth / ammo / mods 全部保留', () => {
    const cat = buildCatalog(source({
      487: {
        ...base, name: 'Thompson', subType: 'SMG',
        description: 'An American blowback SMG.',
        details: {
          kind: 'weapon',
          baseStats: { damage: 45, accuracy: 50, armor: 0 },
          category: 'Primary',
          stealth: 1,
          ammo: { name: '9mm', rounds: 30, rofMin: 3, rofMax: 5 },
          mods: [1, 5],
        },
      },
    }));
    const it487 = cat.item(487);
    expect(it487?.description).toBe('An American blowback SMG.');
    expect(it487?.details).toEqual({
      kind: 'weapon',
      baseStats: { damage: 45, accuracy: 50, armor: 0 },
      category: 'Primary',
      stealth: 1,
      ammo: { name: '9mm', rounds: 30, rofMin: 3, rofMax: 5 },
      mods: [1, 5],
    });
  });

  it('防具：coverage 逐部位保留', () => {
    const cat = buildCatalog(source({
      30: {
        ...base, name: 'Leather Vest', type: 'Armor', subType: null,
        details: {
          kind: 'armor',
          baseStats: { damage: 0, accuracy: 0, armor: 12 },
          coverage: [{ name: 'Torso', value: 100 }, { name: 'Head', value: 0 }],
        },
      },
    }));
    expect(cat.item(30)?.details).toEqual({
      kind: 'armor',
      baseStats: { damage: 0, accuracy: 0, armor: 12 },
      coverage: [{ name: 'Torso', value: 100 }, { name: 'Head', value: 0 }],
    });
  });

  it('老快照（schema 2，没有 description/details）→ 归一成 null，不抛错', () => {
    const cat = buildCatalog(source({ 1: { ...base, name: 'Hammer', details: undefined } }));
    expect(cat.item(1)?.description).toBeNull();
    expect(cat.item(1)?.details).toBeNull();
  });

  it('脏 details（缺 base_stats / kind 不认识 / 数值非数）→ null', () => {
    const cat = buildCatalog(source({
      2: { ...base, details: { kind: 'weapon' } },
      3: { ...base, details: { kind: 'spaceship', baseStats: { damage: 1, accuracy: 1, armor: 1 } } },
      4: { ...base, details: { kind: 'weapon', baseStats: { damage: '1', accuracy: 1, armor: 1 } } },
    }));
    expect(cat.item(2)?.details).toBeNull();
    expect(cat.item(3)?.details).toBeNull();
    expect(cat.item(4)?.details).toBeNull();
  });

  it('非武器/防具类型即使带了 details 也不认（官方只会返回 null，防御手改数据）', () => {
    const cat = buildCatalog(source({
      206: {
        ...base, name: 'Xanax', type: 'Drug', subType: null, category: null,
        details: { kind: 'weapon', baseStats: { damage: 1, accuracy: 1, armor: 1 } },
      },
    }));
    expect(cat.item(206)?.details).toBeNull();
  });
});
