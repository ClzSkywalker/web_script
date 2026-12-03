import { describe, expect, it } from 'vitest';
import census from './fixtures/log-census.json';
import { parseLogEntry } from '../lib/economy/parse';
import type { RawLogEntry } from '../lib/economy/types';import { must } from './must';


// 真实日志普查回归网：fixtures/log-census.json 是 2026-11-30 从 /v2/user/log 拉的 400 天全量
// （900 页、89,916 条、279 个类别，每类保留一条原始 payload 与官方日志类型 id）。
// 先前的 30 天窗口（178 类）是它的子集，包裹三类（4000 create / 4001 open / 4002 wrap）按 400 天窗口
// 之外的用户实测 payload 补入。
// 目标：这套真实数据里不该再有任何一类落进「未识别池」——要么规则表认得，要么官方索引兜底认得，
// 要么官方索引判定为无价值流动自动忽略。新增未识别类别说明新日志类型出现或提取器有缺口。
// 重新采集：node scripts/ census / 见 docs/经济收益/日志类型对照.md。

interface CencusClass { id: number; cat: string; title: string; count: number; data: Record<string, unknown> }
const classes = (census as { classes: CencusClass[] }).classes;

const entryOf = (c: CencusClass): RawLogEntry => ({
  id: 'C' + c.id + c.title,
  timestamp: 1_700_000_000,
  details: { id: c.id, title: c.title, category: c.cat },
  data: c.data ?? {},
});

/** 已知仍留待人工归类的类别（extractor 取不到金额 / 单位存疑），出现在这里必须写明原因 */
const PENDING: Record<string, string> = {};

describe('真实日志普查：279 类全部有归属', () => {
  it('没有一类落进未识别池（除 PENDING 明列项）', () => {
    const unknown = classes
      .filter((c) => !PENDING[c.title])
      .filter((c) => {
        const r = parseLogEntry(entryOf(c), { pointsPrice: null });
        return !r.event && !r.ignored;
      })
      .map((c) => `${c.title} (#${c.id}, ${c.count} 条)`);
    expect(unknown).toEqual([]);
  });

  it('有金额的类别都真的记了钱，方向与官方索引一致', () => {
    const cashTitles = classes
      .map((c) => ({ c, r: parseLogEntry(entryOf(c), { pointsPrice: null }) }))
      .filter((x) => x.r.event?.posts.some((p) => p.kind === 'cash'));
    // 抽查几条口径容易反的
    const byTitle = new Map(cashTitles.map((x) => [x.c.title, must(x.r.event)]));
    expect(must(byTitle.get('Attack mug')).posts[0]).toMatchObject({ dir: 'in' });
    expect(must(byTitle.get('Attack mug receive')).posts[0]).toMatchObject({ dir: 'out' });
    expect(must(byTitle.get('Item shop sell')).posts.some((p) => p.kind === 'cash' && p.dir === 'in')).toBe(true);
    expect(must(byTitle.get('Item abroad buy')).posts.some((p) => p.kind === 'cash' && p.dir === 'out')).toBe(true);
    expect(must(byTitle.get('Faction give money receive')).posts[0]).toMatchObject({ dir: 'in' });
    expect(must(byTitle.get('Bank invest')).internal).toBe(true);
  });
});
