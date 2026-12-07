// 荣誉奖项域 · 翻译查询测试（三层兜底，需求 §5.3）+ 词典覆盖率（D4 验收，目录生成后自动生效）
import { readFileSync, existsSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import {
  applyTemplates, catZh, displayCats, lookupDesc, lookupName, NO_PROGRESS_CARD, noProgressDetail,
  numWordsToNumber, rarityInfo,
} from '../lib/awards';
import type { AwardsDict, AwardKind, CatalogEntry, CatalogFile } from '../lib/awards';

const DATA = join(dirname(fileURLToPath(import.meta.url)), '..', 'public/data/awards');

describe('三层兜底（§5.3：kind:id 命中 → 正则模板 → 英文）', () => {
  const dict: AwardsDict = { 'honor:1': { n: '砰!', d: '造成超过 100,000 点总伤害', s: 'torn-cn' } };

  it('名称：kind:id 命中 → 词典中文；未命中 → 英文原文；荣誉/奖章 id 空间独立不串名', () => {
    expect(lookupName(dict, 'honor', 1, 'Wham!')).toEqual({ zh: '砰!', source: 'dict' });
    expect(lookupName(dict, 'honor', 9, 'Fury')).toEqual({ zh: 'Fury', source: 'en' });
    expect(lookupName(dict, 'medal', 1, 'Beginner')).toEqual({ zh: 'Beginner', source: 'en' });   // medal:1 不在词典
  });

  it('条件：kind:id 命中 → 词典；未命中但模板命中 → 模板中文；都不中 → 英文', () => {
    expect(lookupDesc(dict, 'honor', 1, 'Deal over 100,000 total damage')).toEqual({ zh: '造成超过 100,000 点总伤害', source: 'dict' });
    expect(lookupDesc(dict, 'honor', 9, 'Bust 2,500 people from the Torn City jail')).toEqual({ zh: '从 Torn 城监狱劫狱 2,500 人', source: 'regex' });
    expect(lookupDesc(dict, 'honor', 9, 'Awarded during the 2016 Halloween event')).toEqual({ zh: 'Awarded during the 2016 Halloween event', source: 'en' });
  });
});

describe('正则模板（句式口径参考 Torn CN 词典，数字词统一转阿拉伯数字）', () => {
  it('数字词映射', () => {
    expect(numWordsToNumber('Fifty')).toBe(50);
    expect(numWordsToNumber('Twenty Five')).toBe(25);
    expect(numWordsToNumber('1,000')).toBe(1000);
    expect(numWordsToNumber('Two Thousand Five Hundred')).toBe(2500);
    expect(numWordsToNumber('tomorrow')).toBeNull();
  });

  it('常见达成条件句式', () => {
    expect(applyTemplates('Reach level\nFifty')).toBe('达到 50 级');
    expect(applyTemplates('Live in Torn for\nTen years')).toBe('在 Torn 生活 10 年');
    expect(applyTemplates('Win 1,000 attacks')).toBe('赢得 1,000 次攻击');
    expect(applyTemplates('Successfully defend against 1,500 attacks')).toBe('成功防御 1,500 次攻击');
    expect(applyTemplates('Commit a total of 10,000 criminal offenses')).toBe('总共犯下 10,000 次犯罪行为');
    expect(applyTemplates('Commit 1,000 Fraud offenses')).toBe('犯下 1,000 次欺诈行为');
    expect(applyTemplates('Commit 5,000 Vandalism offenses')).toBe('犯下 5,000 次破坏行为');
    expect(applyTemplates('Bust 2,500 people from the Torn City jail')).toBe('从 Torn 城监狱劫狱 2,500 人');
    expect(applyTemplates('Use 500 medical items')).toBe('使用 500 个医疗物品');
    expect(applyTemplates('Travel abroad 1,000 times')).toBe('出国旅行 1,000 次');
    expect(applyTemplates('Acquire a kill streak of 100')).toBe('获得 100 连杀');
    expect(applyTemplates('Achieve 25 critical hits')).toBe('达成 25 次暴击');
    expect(applyTemplates('Collect 250 bounties')).toBe('完成 250 个悬赏');
    expect(applyTemplates('Earn 100 or more respect for your faction')).toBe('为你的帮派赚取 100 点以上面子');
    expect(applyTemplates('Earn 10 respect for your faction')).toBe('为你的帮派赚取 10 点面子');
    expect(applyTemplates('Fire 100,000 rounds')).toBe('射击 100,000 发子弹');
    expect(applyTemplates('Find 100 items in the city')).toBe('在城市中找到 100 件物品');
    expect(applyTemplates('Serve 100 days in a single faction')).toBe('在一个帮派服役 100 天');
    expect(applyTemplates('Be a donator for 365 days')).toBe('成为捐赠者 365 天');
    expect(applyTemplates('Train 10,000 times')).toBe('训练 10,000 次');
    expect(applyTemplates('Gain 100,000 strength')).toBe('获得 100,000 点力量');
    expect(applyTemplates('Gain 5,000 dexterity')).toBe('获得 5,000 点敏捷');
    expect(applyTemplates('Attain 10,000,000 total stats')).toBe('达到 10,000,000 总属性');
    expect(applyTemplates('Achieve 100 finishing hits with rifles')).toBe('用步枪达成 100 次终结命中');
    expect(applyTemplates('Achieve 100 finishing hits with clubbing weapons')).toBe('用钝器达成 100 次终结命中');
    expect(applyTemplates('Have a recorded networth value of 1,000,000,000 for at least 30 days')).toBe('至少 30 天内记录的净资产达到 1,000,000,000');
    expect(applyTemplates('Successfully escape from 100 foes')).toBe('成功逃脱 100 次');
    expect(applyTemplates('Assist in 250 attacks')).toBe('在 250 次攻击中助攻');
    expect(applyTemplates('Participate in a\n100 length chain')).toBe('参与一个 100 长度的连击');
    expect(applyTemplates('Use 1,000 rounds of special ammunition')).toBe('使用 1,000 发特殊弹药');
  });

  it('非规则句式不硬翻（留给词典层），模板未命中返回 null', () => {
    expect(applyTemplates('Awarded during the 2016 Halloween event')).toBeNull();
    expect(applyTemplates('Participate in the defeat of Lootable NPC\'s')).toBeNull();
  });
});

describe('固定词条内建（§5.4：类别/稀有度/状态，不进词典快照）', () => {
  it('稀有度 7 档 + 未知', () => {
    expect(rarityInfo('Extremely Rare')).toEqual({ zh: '极其稀有', lv: 1 });
    expect(rarityInfo('Very Common')).toEqual({ zh: '非常常见', lv: 7 });
    expect(rarityInfo('Unknown')).toEqual({ zh: '未知', lv: 0 });
    expect(rarityInfo('瞎写的')).toEqual({ zh: '未知', lv: 0 });
  });

  it('类别：双枚举都有中文（展示类别的目录枚举 + 拉取类别的 user 端点枚举）；未知透传原文', () => {
    expect(catZh('honor', 'attacking')).toBe('攻击');
    expect(catZh('honor', 'misc')).toBe('杂项');
    expect(catZh('honor', 'default')).toBe('其他');
    expect(catZh('medal', 'networth')).toBe('净资产');
    expect(catZh('medal', 'general')).toBe('常规');      // user 端点枚举（拉取用）
    expect(catZh('medal', 'combat')).toBe('攻击');        // 目录枚举（展示用）
    expect(catZh('medal', 'crime')).toBe('犯罪');
    expect(catZh('medal', 'miscellaneous')).toBe('杂项');
    expect(catZh('honor', '不存在')).toBe('不存在');
  });

  it('无进度文案区分荣誉（is_tracked）与奖章（progress=null）', () => {
    expect(NO_PROGRESS_CARD).toContain('官方未提供');
    expect(noProgressDetail('honor')).toContain('该荣誉官方不追踪进度');
    expect(noProgressDetail('medal')).not.toContain('不追踪');
  });
});

// ── 词典覆盖率（D4 验收 / 需求 §5.5）：目录为空骨架时自动跳过，gen 脚本跑完后生效 ──
const honorsRaw = existsSync(join(DATA, 'honors.json')) ? JSON.parse(readFileSync(join(DATA, 'honors.json'), 'utf8')) : { items: [] };
const medalsRaw = existsSync(join(DATA, 'medals.json')) ? JSON.parse(readFileSync(join(DATA, 'medals.json'), 'utf8')) : { items: [] };
const dictZh: AwardsDict = existsSync(join(DATA, 'zh.json')) ? JSON.parse(readFileSync(join(DATA, 'zh.json'), 'utf8')) : {};
// 键为 kind:id 复合键（荣誉与奖章 id 空间独立）
const items: Array<CatalogEntry & { dictKey: string }> = [
  ...(honorsRaw.items as CatalogFile['items']).map((x) => ({ ...x, dictKey: `honor:${x.id}` })),
  ...(medalsRaw.items as CatalogFile['items']).map((x) => ({ ...x, dictKey: `medal:${x.id}` })),
];

// ── 类别双枚举防漂移（2026-12-07 修复：目录枚举与 user 端点枚举曾混用，270 奖章 + 140 荣誉不可见）──
// 目录若出现 DISPLAY_CATS 之外的类别 → 按钮条/区块渲染不到该类别 → 测试红，倒逼同步 DISPLAY_CATS。
describe('类别双枚举防漂移（目录 cat ⊆ 展示类别，且每个展示类别有中文词条）', () => {
  const catalogPairs: Array<readonly [string, { items: CatalogEntry[] }]> = [
    ['honors.json', honorsRaw], ['medals.json', medalsRaw],
  ];

  for (const [file, raw] of catalogPairs) {
    it(`${file}：目录中出现的所有 cat 都可展示且有中文`, () => {
      const rows: CatalogEntry[] = raw.items;
      if (!rows.length) return;   // 空骨架跳过
      const kind: AwardKind = file === 'honors.json' ? 'honor' : 'medal';
      const disp = displayCats(kind, rows);
      for (const cat of new Set(rows.map((e) => e.cat))) {
        expect(disp, `目录类别 ${cat} 不在展示清单中——同步 model.ts DISPLAY_CATS`).toContain(cat);
        expect(catZh(kind, cat), `展示类别 ${cat} 缺中文词条——同步 translate.ts CAT_ZH`).not.toBe(cat);
      }
    });
  }
});

// ── 词典覆盖率（D4 / 需求 §5.5）：全量人工翻译基线（2026-12-07）——名称 100% / 条件 100% ──
// scripts/data/awards-zh-hand.json（kind:id 复合键）提供全量名称与模板未覆盖条件；
// 运行时三层：词典 → 模板 → 英文。阈值=防回退基线：覆盖率只能随词典完善上升，跌回基线以下即测试红。
// 官方新增奖项 → 重跑 gen + merge 脚本 → 补翻 hand 文件。
const BASELINE_NAME = 0.99;
const BASELINE_DESC = 0.99;

describe('词典覆盖率（全量人工翻译基线：名称/条件均 100%，2026-12-07）', () => {
  it('名称覆盖率 ≥ 基线（模板不算名称命中——奖项名是专有名词，只认词典/人工）', () => {
    // 数据文件缺失 / 生成脚本未跑时必须变红，否则覆盖率验收形同虚设（空目录静默通过）
    expect(items.length, 'public/data/awards/*.json 缺失或为空：请先跑 gen-awards-catalog.mjs + merge-awards-zh.mjs 并提交数据文件').toBeGreaterThan(0);
    const hit = items.filter((t) => dictZh[t.dictKey]?.n).length;
    expect(hit / items.length, `名称覆盖率 ${(hit / items.length * 100).toFixed(1)}%（基线 ${(BASELINE_NAME * 100).toFixed(1)}%）——补翻 zh.json 后同步上调基线`).toBeGreaterThanOrEqual(BASELINE_NAME);
  });

  it('条件覆盖率 ≥ 基线（词典 + 模板任一命中算覆盖）', () => {
    expect(items.length, '奖项目录数据缺失：覆盖率断言不能空跑').toBeGreaterThan(0);
    const withDesc = items.filter((t: CatalogEntry) => t.desc);
    const hit = withDesc.filter((t) => dictZh[t.dictKey]?.d || applyTemplates(t.desc)).length;
    expect(hit / withDesc.length, `条件覆盖率 ${(hit / withDesc.length * 100).toFixed(1)}%（基线 ${(BASELINE_DESC * 100).toFixed(1)}%）——补翻后上调基线`).toBeGreaterThanOrEqual(BASELINE_DESC);
  });
});
