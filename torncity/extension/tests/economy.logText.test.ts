// 官方日志分类中文映射（logText）与「科目跟官方类别走」的回归测试。
// 依据 docs/经济收益/需求文档.md §6.1：官方日志只给一份标签目录 + 每条日志的 category/title，
// 科目由我们按 (官方类别, 方向) 定，标题只做口径细分。
import { describe, expect, it } from 'vitest';
import fs from 'node:fs';
import { classifyByCatalog } from '../lib/economy/classify';
import { CATEGORY_ZH, catZh, titleZh } from '../lib/economy/logText';
import { CASH_LABEL, type CashCategory, type RawLogEntry } from '../lib/economy/types';

interface CensusClass { id: number; cat: string; title: string; count: number; data?: Record<string, unknown> }
interface Census { classes: CensusClass[] }
const census: Census = JSON.parse(fs.readFileSync('tests/fixtures/log-census.json', 'utf8'));

const entryOf = (c: CensusClass): RawLogEntry => ({
  id: `x${c.id}`,
  timestamp: 1_700_000_000,
  details: { id: c.id, title: c.title, category: c.cat },
  data: c.data ?? {},
});

describe('官方类别中文表', () => {
  it('官方 229 个标签全部有中文（不留英文原样）', () => {
    expect(Object.keys(CATEGORY_ZH)).toHaveLength(229);
    for (const [en, zh] of Object.entries(CATEGORY_ZH)) expect(zh, en).not.toBe(en);
  });

  it('400 天实测出现过的官方类别都在表里', () => {
    const seen = [...new Set(census.classes.map((c) => c.cat))];
    expect(seen.length).toBeGreaterThan(40);
    for (const cat of seen) expect(CATEGORY_ZH[cat], cat).toBeTruthy();
    expect(catZh('Casino')).toBe('赌场');
    expect(catZh('Company')).toBe('公司');
    expect(catZh('')).toBe('');
    expect(catZh('Some New Category')).toBe('Some New Category');
  });
});

describe('官方类型标题中文说明', () => {
  it('去掉类别前缀，只翻动作那一段', () => {
    expect(titleZh('Casino lottery bet')).toBe('彩票下注');
    expect(titleZh('Bazaar buy')).toBe('集市买入');
    expect(titleZh('Company employee pay')).toBe('公司发薪');
    expect(titleZh('Racing upgrade car')).toBe('改装车辆');
    expect(titleZh('Job pay')).toBe('打工发薪');
    expect(titleZh('Missions complete')).toBe('完成任务');
    expect(titleZh('Points market buy')).toBe('买入点数');
    // 精确表优先：这类标题组合拼出来会含糊，直接写全（不再是「获得现金（新版）」）
    expect(titleZh('Crime success money gain (new)')).toBe('犯罪成功获得现金');
    expect(titleZh('Attack mug')).toBe('抢劫得手');
  });

  it('使用物品直接用物品 id 的中文名', () => {
    // 物品名跟界面其它地方一致用官方英文名（项目没有物品中文表），动作词才是我们翻的
    expect(titleZh('Item use xanax', { item: 206 })).toBe('使用 Xanax');
    expect(titleZh('Item use alcohol')).toBe('使用酒精');
  });

  it('未知词保留英文，不瞎猜中文', () => {
    expect(titleZh('Racing flibbertigibbet')).toBe('flibbertigibbet');
    expect(titleZh('')).toBe('');
  });
});

describe('科目粒度：一个科目只装一种官方类型', () => {
  it('普查里出现的价值类型，不会把多个官方类型塞进同一个科目（赌场族与内部转移除外）', () => {
    const byCat: Record<string, Set<string>> = {};
    for (const c of census.classes) {
      const out = classifyByCatalog(entryOf(c));
      if (!out || out === 'ignore' || !out.cashCategory) continue;
      (byCat[out.cashCategory] = byCat[out.cashCategory] ?? new Set()).add(c.title);
    }
    // 赌场：六种玩法共用「赌场 / 赌场赢」两个科目（同一件事的不同玩法）；内部转移不分日志类型
    const FAMILY = new Set(['casino', 'casino_win', 'internal']);
    const merged = Object.entries(byCat).filter(([k, v]) => !FAMILY.has(k) && v.size > 1);
    expect(merged.map(([k, v]) => `${k}: ${[...v].join(' + ')}`)).toEqual([]);
  });

  it('科目名字里不再出现「/」或「、」这类把两件事拼在一起的写法', () => {
    const compound = Object.entries(CASH_LABEL)
      .filter(([, v]) => /\s\/\s|、/.test(v.label))
      .map(([k, v]) => `${k}=${v.label}`);
    expect(compound).toEqual([]);
  });

  it('同一官方类别下的不同类型分开记（Bazaars / Shops / Racing 都验证过）', () => {
    const catOf = (title: string, category: string, data: Record<string, unknown>) => {
      const out = classifyByCatalog({ id: 'x', timestamp: 1, details: { id: 0, title, category }, data });
      return out && out !== 'ignore' ? out.cashCategory : undefined;
    };
    expect(catOf('Bazaar buy', 'Bazaars', { cost: 1 })).toBe('bazaar_buy');
    expect(catOf('Bazaar sell', 'Bazaars', { cost_total: 1 })).toBe('bazaar_sell');
    expect(catOf('Item shop buy', 'Shops', { cost_total: 1 })).toBe('shop_buy');
    expect(catOf('Item shop sell', 'Shops', { total_value: 1 })).toBe('shop_sell');
    expect(catOf('Racing upgrade car', 'Racing', { cost: 1 })).toBe('racing');
    expect(catOf('Racing pay join fee', 'Racing', { cost: 1 })).toBe('racing_fee');
    expect(catOf('Job pay', 'Job', { pay: 1 })).toBe('job_pay');
    expect(catOf('Company employee pay', 'Company', { pay: 1 })).toBe('company_pay');
  });
});

describe('科目跟官方类别走', () => {
  const catOf = (title: string, category: string, data: Record<string, unknown> = {}) => {
    const out = classifyByCatalog({
      id: 'x', timestamp: 1, details: { id: 0, title, category }, data,
    });
    return out && out !== 'ignore' ? out.cashCategory : undefined;
  };

  it('实测普查里没有一条价值流水落进「其他」', () => {
    const others: string[] = [];
    for (const c of census.classes) {
      const out = classifyByCatalog(entryOf(c));
      if (!out || out === 'ignore') continue;
      if (out.cashCategory === 'other' || out.cashCategory === 'other_in') others.push(`${c.cat} · ${c.title}`);
    }
    expect(others).toEqual([]);
  });

  it('官方类别 → 科目（方向由官方位置标记决定）', () => {
    expect(catOf('Company employee pay', 'Company', { pay: 1000 })).toBe('company_pay');
    expect(catOf('Job pay', 'Job', { pay: 500 })).toBe('job_pay');
    expect(catOf('Missions complete', 'Missions', { reward: 100 })).toBe('mission');
    expect(catOf('Points market buy', 'Points market', { cost: 100 })).toBe('points_buy');
    expect(catOf('Property sell', 'Property', { cost: 100 })).toBe('asset_sell');
    expect(catOf('Stock buy', 'Stocks', { cost: 100 })).toBe('stock_buy');
    expect(catOf('Stock special money', 'Stocks', { money: 100 })).toBe('stock_cash');
    expect(catOf('Trade money incoming', 'Trades', { money: 100 })).toBe('trade_sell');
    expect(catOf('Trade money outgoing', 'Trades', { money: 100 })).toBe('trade_buy');
    expect(catOf('Money receive', 'Money sending', { money: 100 })).toBe('transfer_in');
    expect(catOf('Money send', 'Money sending', { money: 100 })).toBe('transfer_out');
    expect(catOf('Gym purchase', 'Gym', { cost: 100 })).toBe('gym');
  });

  it('海外买货记海外买入，与旅行费用分开', () => {
    expect(catOf('Item abroad buy', 'Travel', { cost: 100 })).toBe('abroad_buy');
    expect(catOf('Travel fee', 'Travel', { cost: 100 })).toBe('travel');
  });

  it('同一官方类别下的不同官方类型不共用一个科目', () => {
    expect(catOf('Racing upgrade car', 'Racing', { cost: 100 })).toBe('racing');
    expect(catOf('Racing pay join fee', 'Racing', { cost: 100 })).toBe('racing_fee');
    expect(catOf('Bazaar buy', 'Bazaars', { cost: 100 })).toBe('bazaar_buy');
    expect(catOf('Bazaar sell', 'Bazaars', { cost: 100 })).toBe('bazaar_sell');
    expect(catOf('Item shop buy', 'Shops', { cost: 100 })).toBe('shop_buy');
    expect(catOf('Item shop sell', 'Shops', { total_value: 100 })).toBe('shop_sell');
    expect(catOf('Item market buy', 'Item market', { cost: 100 })).toBe('itemmarket_buy');
    expect(catOf('Item market sell', 'Item market', { total_value: 100 })).toBe('itemmarket_sell');
  });

  it('新科目都有中文标签与方向', () => {
    for (const key of ['gym', 'travel_in', 'racing', 'racing_fee', 'racing_win', 'racing_refund'] as CashCategory[]) {
      expect(CASH_LABEL[key].label).toBeTruthy();
      expect(['in', 'out']).toContain(CASH_LABEL[key].dir);
    }
  });

  it('早期缓存没存 category 时按标题兜底，不炸', () => {
    const out = classifyByCatalog({
      id: 'old', timestamp: 1, details: { id: 8340, title: 'Casino lottery bet' },
      data: { cost: 100 },
    } as unknown as RawLogEntry);
    expect(out && out !== 'ignore' ? out.cashCategory : undefined).toBe('casino');
  });
});
