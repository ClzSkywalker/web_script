// 训练加成的教育课程表 ↔ 官方目录（public/data/catalog/education.json）一致性回归
// 口径：SPT 课程代码 / 英文名 / 官方效果文案一律以 `v2 /torn/education` 为准（v0.9.9 起），
// 目录由 `TORN_API_KEY=xxx node scripts/gen-catalog.mjs --only education` 生成。
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { EDUCATION_COURSES, perkSourceName } from '../lib/training';

interface CourseEntry { name: string; degree: string | null; effect: string | null }

const DIR = join(dirname(fileURLToPath(import.meta.url)), '..', 'public', 'data', 'catalog');
const catalog = JSON.parse(readFileSync(join(DIR, 'education.json'), 'utf8')) as {
  count: number;
  degrees: number;
  courses: Record<string, CourseEntry>;
};

describe('教育课程表与官方目录一致（education.json）', () => {
  it('五门 gym 增益课的代码 / 名称 / 效果文案都等于官方下发值', () => {
    for (const [scope, c] of Object.entries(EDUCATION_COURSES)) {
      const api = catalog.courses[c.code];
      expect(api, `${scope} 对应的 ${c.code} 在官方目录里缺失`).toBeTruthy();
      expect(c.name, `${c.code} 课程名`).toBe(api.name);
      expect(c.effect, `${c.code} 官方效果文案`).toBe(api.effect);
      expect(api.degree).toBe('Sports Science');
    }
  });

  it('官方目录里带 gym gains 的课程恰好就是这五门（不多不少）', () => {
    const gymCourses = Object.entries(catalog.courses)
      .filter(([, c]) => /gym/i.test(c.effect ?? ''))
      .map(([code]) => code)
      .sort();
    expect(gymCourses).toEqual(Object.values(EDUCATION_COURSES).map((c) => c.code).sort());
  });

  it('perkSourceName 用课程代码 + 英文名回答「哪门课」', () => {
    expect(perkSourceName('education_perks', 1, 'speed')).toContain('SPT2450');
    expect(perkSourceName('education_perks', 1, 'speed')).toContain('Physiological Testing');
    expect(perkSourceName('education_perks', 1, 'all')).toContain('SPT3510');
  });
});
