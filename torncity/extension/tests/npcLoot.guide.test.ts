// NPC Loot 域 · 指南常量与静态目录单测（关键数字锁口径 / 外链 URL / 降级名单 / 不掉合规边界）
import { describe, expect, it } from 'vitest';
import {
  DROPS_ORDER, GUIDE, NPC_META, attackUrl, fallbackNpcIds, profileUrl, seasonLabelOf,
  type GuideBlock,
} from '../lib/npc-loot';
import { must } from './must';

function tableBlocks(): Extract<GuideBlock, { kind: 'table' }>[] {
  return GUIDE.flatMap((s) => s.blocks.filter((b): b is Extract<GuideBlock, { kind: 'table' }> => b.kind === 'table'));
}

describe('GUIDE 结构', () => {
  it('固定 6 块，顺序与 id 固定，摘要非空', () => {
    expect(GUIDE.map((s) => s.id)).toEqual(['when', 'levels', 'steps', 'tickets', 'drops', 'source']);
    expect(GUIDE.map((s) => s.title)).toEqual(['什么时候一起打', 'Loot 等级时间表', '参与步骤与时机', '奖励与票券规则', '掉落池速查', '数据来源与说明']);
    for (const s of GUIDE) {
      expect(s.summary.length).toBeGreaterThan(0);
      expect(s.blocks.length).toBeGreaterThan(0);
    }
  });

  it('关键数字 / 术语锁在内容里：等级阈值、四个时段、件数、票券、干扰值', () => {
    const text = JSON.stringify(GUIDE);
    for (const kw of ['30 – 90 分钟', '90 – 210 分钟', '210 – 450 分钟', '450', '06:00', '12:00', '~17:30', '~23:00',
      '每级 1 件', '伤害命中', 'temp', '干扰值（Distraction，上限 25）', '10 分钟', '5 分钟', '20+ 人', 'next=false',
      '比北京时间慢 8 小时', '北京时间 14:00 / 20:00 / 次日 01:30 / 07:00', 'time.clear = 0']) {
      expect(text, `指南缺少要点：${kw}`).toContain(kw);
    }
  });

  it('指南只有纯文本 Discord 地址（不带协议头，避免扩大合规白名单）', () => {
    const text = JSON.stringify(GUIDE);
    expect(text).toContain('discord.gg/lootrangers');
    expect(text).not.toMatch(/https?:\/\//);
    expect(text).not.toContain('http://');
  });

  it('等级表 5 行；步骤有有序列表 + 风险表；掉落表 7 行（常驻 5 + 2 季节）', () => {
    const tables = tableBlocks();
    const level = must(tables.find((t) => t.head[0] === '等级'));
    expect(level.rows).toHaveLength(5);
    expect(level.rows.map((r) => r.cells[0])).toEqual(['I', 'II', 'III', 'IV', 'V']);
    expect(level.rows[3]?.cells[2]).toContain('常规目标');

    const risk = must(tables.find((t) => t.head[0] === '时点'));
    expect(risk.rows).toHaveLength(3);
    expect(risk.rows[1]?.cells[1]).toBe('最佳入队窗口');

    const drops = must(tables.find((t) => t.head[0] === 'NPC'));
    expect(drops.rows).toHaveLength(DROPS_ORDER.length);
    expect(drops.rows[0]?.cells[0]).toBe('Duke');
    expect(drops.rows[0]?.cells[2]).toContain('Rheinmetall MG 3');
    expect(drops.rows[5]?.cells[0]).toContain('Scrooge');
    expect(drops.rows[5]?.cells[2]).toBe('—');

    const steps = must(GUIDE.find((s) => s.id === 'steps'));
    expect(steps.blocks.some((b) => b.kind === 'list' && b.ordered === true && b.items.length === 5)).toBe(true);
  });
});

describe('静态目录 catalog', () => {
  it('NPC_META：常驻 5 + 季节 2，最大生命与 Wiki 一致', () => {
    expect(Object.keys(NPC_META).map(Number).sort((a, b) => a - b)).toEqual([4, 10, 15, 17, 19, 20, 21]);
    expect(NPC_META[4]?.maxHp).toBe(5_500_000);
    expect(NPC_META[15]?.maxHp).toBe(4_000_000);
    expect(NPC_META[19]?.maxHp).toBe(2_000_000);
    expect(NPC_META[20]?.maxHp).toBe(2_500_000);
    expect(NPC_META[21]?.maxHp).toBe(4_500_000);
    expect(NPC_META[10]?.maxHp).toBe(9_500_000);
    expect(NPC_META[17]?.maxHp).toBe(8_500_000);
    expect(seasonLabelOf(10)).toBe('12 月');
    expect(seasonLabelOf(17)).toBe('复活节');
    expect(seasonLabelOf(4)).toBeNull();
    expect(seasonLabelOf(999)).toBeNull();
  });

  it('fallbackNpcIds：当月季节 / 上一轮 LZPT 名单优先 / 未知 id 过滤', () => {
    expect(fallbackNpcIds(12)).toEqual([4, 15, 19, 20, 21, 10]);
    expect(fallbackNpcIds(4)).toEqual([4, 15, 19, 20, 21, 17]);
    expect(fallbackNpcIds(7)).toEqual([4, 15, 19, 20, 21]);
    expect(fallbackNpcIds(12, [15, 10, 10, 999, 0])).toEqual([15, 10]);
    expect(fallbackNpcIds(12, [999, -1])).toEqual([4, 15, 19, 20, 21, 10]);
  });

  it('外链 URL：资料页 + 攻击页（新 page.php 形态）', () => {
    expect(profileUrl(4)).toBe('https://www.torn.com/profiles.php?XID=4');
    expect(attackUrl(4)).toBe('https://www.torn.com/page.php?sid=attack&user2ID=4');
    expect(attackUrl(17)).toBe('https://www.torn.com/page.php?sid=attack&user2ID=17');
  });
});
