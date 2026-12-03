// 健身房静态表 ↔ 官方目录（public/data/catalog/gyms.json）一致性回归
// 口径：dots / 会费 / 单枪能量 / 类别 / note 一律以官方 `v2 /torn/gyms` 为准（v0.9.8 起），
// 目录由 `TORN_API_KEY=xxx node scripts/gen-catalog.mjs --only gyms` 生成；本测试防止两边漂移。
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { GYM_TABLE, gymById } from '../lib/training';
import { must } from './must';

interface GymEntry {
  name: string;
  apiName: string;
  class: string;
  stage: number;
  special: boolean;
  cost: number;
  energy: number;
  dots: Record<'strength' | 'speed' | 'defense' | 'dexterity', number>;
  note: string | null;
}

const DIR = join(dirname(fileURLToPath(import.meta.url)), '..', 'public', 'data', 'catalog');
const catalog = JSON.parse(readFileSync(join(DIR, 'gyms.json'), 'utf8')) as {
  schema: number;
  count: number;
  gyms: Record<string, GymEntry>;
};

describe('健身房静态表与官方目录一致（gyms.json）', () => {
  it('33 家馆数量与 id 集合一致', () => {
    expect(catalog.count).toBe(33);
    expect(GYM_TABLE.length).toBe(33);
    expect(GYM_TABLE.map((g) => g.id).sort((a, b) => a - b))
      .toEqual(Object.keys(catalog.gyms).map(Number).sort((a, b) => a - b));
  });

  it('dots / 会费 / 单枪能量 / 档位 / 专业馆标记 / note 全部与官方下发值相同', () => {
    for (const gym of GYM_TABLE) {
      const api = catalog.gyms[String(gym.id)];
      expect(api, `#${gym.id} 在官方目录里缺失`).toBeTruthy();
      expect(gym.name, `#${gym.id} 名字`).toBe(api.name);
      expect(gym.stage, `#${gym.id} 档位`).toBe(api.stage);
      expect(gym.special, `#${gym.id} 是否专业馆`).toBe(api.special);
      expect(gym.cost, `#${gym.id} 会费`).toBe(api.cost);
      expect(gym.energy, `#${gym.id} 单枪能量`).toBe(api.energy);
      expect(gym.note, `#${gym.id} 官方 note`).toBe(api.note ?? '');
      for (const stat of ['strength', 'speed', 'defense', 'dexterity'] as const) {
        expect(gym.dots[stat], `#${gym.id} ${stat} dots`).toBe(api.dots[stat]);
      }
    }
  });

  it('邀请制馆的官方 name 是 Unknown，表里用社区通用名', () => {
    const fight = must(gymById(32));
    expect(catalog.gyms['32'].apiName).toBe('Unknown');
    expect(fight.name).toBe('Fight Club');
  });
});
