// 行业分析 · 静态资料数据自校验（技术文档 §10.2）
// 直接读真实 JSON：catalog 由脚本生成，这里保证"发布出去的那份数据"结构正确。
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';import { must } from './must';


const FILE = join(__dirname, '../public/data/catalog/company-types.json');

interface Doc {
  schema: number;
  generatedAt: string;
  source: string;
  types: Record<string, {
    id: number; name: string; cost: number; employees: number;
    positions: Array<{ name: string; ability: string; required: Record<string, number>; dailyGains: Record<string, number>; descriptionCN?: string }>;
    specials: Array<{ rating: number; name: string; cost: number; passive: boolean; description: string; effectCN?: string }>;
  }>;
}

const doc = JSON.parse(readFileSync(FILE, 'utf8')) as Doc;
const list = Object.values(doc.types);

describe('company-types.json', () => {
  it('39 类、id 唯一、不含 17、成本与默认人数为正', () => {
    expect(list).toHaveLength(39);
    const ids = list.map((t) => t.id);
    expect(new Set(ids).size).toBe(39);
    expect(ids).not.toContain(17);
    for (const t of list) {
      expect(t.cost).toBeGreaterThan(0);
      expect(t.employees).toBeGreaterThan(0);
      expect(t.name.length).toBeGreaterThan(0);
    }
  });

  it('特殊能力 4–5 档，星级取自 {1,3,5,7,10} 且不重复', () => {
    for (const t of list) {
      expect(t.specials.length).toBeGreaterThanOrEqual(4);
      expect(t.specials.length).toBeLessThanOrEqual(5);
      const stars = t.specials.map((s) => s.rating).sort((a, b) => a - b);
      expect(new Set(stars).size).toBe(stars.length);
      for (const v of stars) expect([1, 3, 5, 7, 10]).toContain(v);
      for (const s of t.specials) {
        expect(s.name.length).toBeGreaterThan(0);
        expect(Number.isFinite(s.cost)).toBe(true);
      }
    }
  });

  it('岗位行（有则字段完整）', () => {
    for (const t of list) {
      for (const p of t.positions) {
        expect(p.name.length).toBeGreaterThan(0);
        for (const k of ['manual_labor', 'intelligence', 'endurance']) {
          expect(Number.isFinite(p.required[k])).toBe(true);
          expect(Number.isFinite(p.dailyGains[k])).toBe(true);
        }
      }
    }
  });

  it('岗位说明与特殊能力效果都带中文（scripts/company-i18n.json 合并进 catalog）', () => {
    let pos = 0;
    let sp = 0;
    for (const t of list) {
      for (const p of t.positions) { expect(p.descriptionCN ?? '').not.toBe(''); pos++; }
      for (const e of t.specials) { expect(e.effectCN ?? '').not.toBe(''); sp++; }
    }
    expect(pos).toBeGreaterThan(300);
    expect(sp).toBe(192);
    // 抽查译文
    expect(must(doc.types['37'].specials.find((x) => x.name === 'Mercenary')).effectCN).toBe('3 个任务点数');
  });

  it('关键样本：Private Security Firm 与 Mining Corporation', () => {
    const psf = doc.types['37'];
    expect(psf.cost).toBe(950_000_000);
    expect(psf.employees).toBe(6);
    expect(psf.specials.map((s) => s.name)).toEqual([
      'Off the Grid', 'Tactical Breach', 'Open Arsenal', 'Regulation', 'Mercenary',
    ]);

    const mining = doc.types['38'];
    expect(mining.cost).toBe(4_500_000_000);
    expect(mining.employees).toBe(8);
  });
});
