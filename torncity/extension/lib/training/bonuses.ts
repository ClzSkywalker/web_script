// 训练加成来源清单（需求 §6.5）—— 影响 gym gains 的全部外因，逐项可勾选、可对账
//
// 证据来源（2026-11-29 核对，2026-12-03 补具体条目名）：
//   · 官方 wiki /wiki/Perks：Book（全部 gym gains +20% / 单属性 +30%，31 天）、
//     Faction Steadfast（四维各一条训练线，Strength/Defense/Speed/Dexterity Training）、
//     Company（Fitness Center「Training Regime」+3% gym gains、Gents「Pilates」+10% dexterity、
//     Ladies「Boxercise」+10% defense）、Property（Swimming Pool 泳池 +2% gym gains）
//   · 官方 v2 /torn/education：SPT2440/2450/2460/2470 各 +1%（力量/速度/防御/敏捷）、
//     学士 SPT3510 全部 +1% → 每属性合计 +2%（课程代码/名称/效果原文见 catalog/education.json）
//   · 官方 wiki /wiki/Battle_Stats：Sports Sneakers +5% 速度 gym gains（物品类）
//   · 用户 2026-11-29 实测 perks 响应：帮派 力量+10%/速度+18%/防御+10%/敏捷+15%、
//     房产 +2% 全部、教育 四维各 +1% + 全部 +1%
//
// 叠加口径：全部**相乘**（wiki + weav3r 训练指南一致），不是相加。
// ⚠ 被动属性加成（`passive bonus to strength` 等）不在本表——它提高属性本身，不作用于每次训练。
//
// ⚠ perks API 只下发**功效文案**（如 `+ 18% speed gym gains`），不含条目名。
// 因此「具体名字」靠 `perkSourceName` 按「来源组 + 幅度 + 属性」映射回官方条目；
// 映射不上的保守显示「未识别具体条目」，原始文案保留在 detail 里供对账，绝不猜。
import type { StatKey } from './gyms';
import type { PerkHit } from './formula';
import { PERK_GROUP_LABELS } from './formula';

export type BonusScope = StatKey | 'all';

export interface BonusSource {
  id: string;
  label: string;   // 具体条目名（书名 / 物品名 / 特技名）
  group: string;   // perks 组名（book_perks / enhancer_perks / manual）
  scope: BonusScope;
  pct: number;
  note?: string;
}

/**
 * 书本加成（官方 wiki /wiki/Perks 的 5 本订阅书，游戏内物品 id 757–761）。
 * ⚠ 书本是否出现在 perks API 的 `book_perks` 组内**未经实测确认**——检出则自动勾选并采用 API 值，
 * 未检出则在此手填。注意区分两类书本：本表只收「gym gains」类；
 * 「passive 100% bonus to Strength」类书本提高属性本身，不是训练增益，不在本表。
 */
export const BOOK_SOURCES: BonusSource[] = [
  { id: 'book_all20', label: '《Get Hard Or Go Home》', group: 'book_perks', scope: 'all', pct: 20, note: '全部 gym gains +20%，31 天' },
  { id: 'book_str30', label: '《Gym Grunting - Shouting To Success》', group: 'book_perks', scope: 'strength', pct: 30, note: '力量 gym gains +30%，31 天' },
  { id: 'book_def30', label: '《Self Defense In The Workplace》', group: 'book_perks', scope: 'defense', pct: 30, note: '防御 gym gains +30%，31 天' },
  { id: 'book_spd30', label: '《Speed 3 - The Rejected Script》', group: 'book_perks', scope: 'speed', pct: 30, note: '速度 gym gains +30%，31 天' },
  { id: 'book_dex30', label: '《Limbo Lovers 101》', group: 'book_perks', scope: 'dexterity', pct: 30, note: '敏捷 gym gains +30%，31 天' },
];

/** 物品类加成（perks API 在 `enhancer_perks` 组可能返回，也可能拿不到） */
export const ITEM_SOURCES: BonusSource[] = [
  { id: 'item:sneakers', label: 'Sports Sneakers 运动鞋', group: 'enhancer_perks', scope: 'speed', pct: 5, note: '速度 gym gains +5%，背包内即生效' },
];

/** 清单之外、API 也拿不到的任何加成（自建公司特技额外等级等） */
export const MANUAL_SOURCE: BonusSource = {
  id: 'manual:extra', label: '其他手填（上表未列出的加成）', group: 'manual', scope: 'all', pct: 0,
};

export interface BonusRow {
  id: string;
  groupLabel: string;     // 类别（帮派 / 公司 / 教育 / 房产 / 书本 / 增强剂 / 手填）
  sourceName: string;     // 具体来源名（Steadfast · Speed Training / 书名 / 课程代码 / 公司特技）
  detail: string;         // 副标签（原始 perk 文案 / 说明）
  scope: BonusScope;
  pct: number;
  detected: boolean;      // true = perks API 检出（自动勾选）
  enabled: boolean;       // 是否计入乘数
  note?: string;
}

/** 用户对某一行的覆盖（勾选状态 / 幅度）；未覆盖则用默认值 */
export interface BonusOverride { enabled?: boolean; pct?: number }
export type BonusOverrides = Record<string, BonusOverride>;

const scopeLabel = (s: BonusScope): string => (s === 'all' ? '全部属性' : s);
export const SCOPE_LABELS: Record<BonusScope, string> = {
  all: '全部属性', strength: '力量', defense: '防御', speed: '速度', dexterity: '敏捷',
};

const groupLabelOf = (group: string): string =>
  (group === 'manual' ? '手填' : PERK_GROUP_LABELS[group] ?? group);

/**
 * 来源组 → 具体条目名的映射表。
 * 两种口径：属性单键（条目幅度可变，如帮派训练线 / 书名），或「幅度|属性」双键
 * （条目幅度固定，用来区分同组里的不同课程 / 公司特技）。
 */
const STAT_KEYED_SOURCES: Record<string, Partial<Record<BonusScope, string>>> = {
  // /wiki/Faction#Steadfast：四维各一条训练线，1%/级，最高 20%
  faction_perks: {
    strength: 'Steadfast · Strength Training（力量训练）',
    defense: 'Steadfast · Defense Training（防御训练）',
    speed: 'Steadfast · Speed Training（速度训练）',
    dexterity: 'Steadfast · Dexterity Training（敏捷训练）',
    all: 'Steadfast（帮派特技）',
  },
  // 五本 gym 增益书（游戏内物品 id 757–761）
  book_perks: {
    all: '《Get Hard Or Go Home》',
    strength: '《Gym Grunting - Shouting To Success》',
    defense: '《Self Defense In The Workplace》',
    speed: '《Speed 3 - The Rejected Script》',
    dexterity: '《Limbo Lovers 101》',
  },
};

/**
 * 教育 Sports Science 的五门 gym 增益课——**官方 v2 `/torn/education` 下发**（course code / name / effect 原文），
 * 目录见 `public/data/catalog/education.json`；`tests/education.catalog.test.ts` 逐字段对齐，别手改。
 */
export const EDUCATION_COURSES: Record<BonusScope, { code: string; name: string; cn: string; effect: string }> = {
  strength: { code: 'SPT2440', name: 'Strength and Conditioning', cn: '力量与体能', effect: 'Gain a 1% bonus to strength gains in the gym' },
  defense: { code: 'SPT2460', name: 'Human Movement Analysis', cn: '人体运动分析', effect: 'Gain a 1% bonus to defense gains in the gym' },
  speed: { code: 'SPT2450', name: 'Physiological Testing', cn: '生理测试', effect: 'Gain a 1% bonus to speed gains in the gym' },
  dexterity: { code: 'SPT2470', name: 'Bio Mechanical Determinants of Skill', cn: '技能生物力学', effect: 'Gain a 1% bonus to dexterity gains in the gym' },
  all: { code: 'SPT3510', name: 'Bachelor of Sports Science', cn: '运动科学学士', effect: 'Gain a further 1% boost in all gym gains' },
};

const COMPANY_SPECIALS: Record<string, string> = {
  '3|all': 'Fitness Center 健身中心 · Training Regime（训练制度）',
  '10|defense': 'Ladies Strip Club 女脱衣舞俱乐部 · Boxercise（拳击操）',
  '10|dexterity': 'Gents Strip Club 男脱衣舞俱乐部 · Pilates（普拉提）',
};

const PCT_STAT_KEYED_SOURCES: Record<string, Record<string, string>> = {
  // 四门单维课各 +1%、学士 +1% 全维（文案与代码见 EDUCATION_COURSES，取自官方 /torn/education）
  education_perks: Object.fromEntries(
    Object.entries(EDUCATION_COURSES).map(([scope, c]) => [`1|${scope}`, `${c.code} ${c.name}（${c.cn}）`]),
  ),
  company_perks: COMPANY_SPECIALS,
  job_perks: COMPANY_SPECIALS,        // 在职员工拿公司特技，与 company_perks 同一张表
  property_perks: {
    '2|all': 'Swimming Pool 泳池（房产升级）',
  },
  enhancer_perks: {
    '5|speed': 'Sports Sneakers 运动鞋',
  },
};

const pctStatKey = (pct: number, scope: BonusScope): string => `${pct}|${scope}`;

/** 一条 gym gains 加成 → 具体来源名；映射不上返回 null（调用方显示「未识别」，不猜） */
export function perkSourceName(group: string, pct: number, scope: BonusScope): string | null {
  const byStat = STAT_KEYED_SOURCES[group];
  if (byStat) return byStat[scope] ?? null;
  const byPct = PCT_STAT_KEYED_SOURCES[group];
  if (byPct) return byPct[pctStatKey(pct, scope)] ?? null;
  return null;
}

/**
 * 组装清单行：
 *   ① perks API 检出的条目 → detected=true，默认勾选，幅度取 API 值，名字按官方条目反查
 *   ② 书本清单中未被 API 覆盖的 → detected=false，默认不勾选，幅度取清单默认值
 *   ③ 物品清单（Sports Sneakers）未被 enhancer_perks 覆盖的 → 同上，默认不勾选
 *   ④ 其他手填 → detected=false，幅度取 extraMultPct
 * 覆盖优先级：overrides > API 值 / 清单默认值
 */
export function buildBonusRows(
  perkHits: PerkHit[],
  overrides: BonusOverrides,
  extraMultPct: number,
): BonusRow[] {
  const rows: BonusRow[] = [];
  const hits = Array.isArray(perkHits) ? perkHits : [];

  // ① API 检出
  hits.forEach((h, i) => {
    const id = `api:${i}`;
    const ov = overrides[id] ?? {};
    const scope: BonusScope = h.stat ?? 'all';
    const groupLabel = groupLabelOf(h.group);
    rows.push({
      id,
      groupLabel,
      sourceName: perkSourceName(h.group, h.pct, scope) ?? `${groupLabel} · 未识别具体条目`,
      detail: h.text,
      scope,
      pct: Number.isFinite(ov.pct) ? Number(ov.pct) : h.pct,
      detected: true,
      enabled: ov.enabled ?? true,
    });
  });

  // ② / ③ 清单条目：API 已覆盖同作用域的组不再重复列出
  const covered = (group: string): Set<BonusScope> =>
    new Set(hits.filter((h) => h.group === group).map((h) => h.stat ?? 'all'));
  const bookCovered = covered('book_perks');
  const enhancerCovered = covered('enhancer_perks');

  const manualRows: Array<{ src: BonusSource; hidden: boolean }> = [
    ...BOOK_SOURCES.map((src) => ({ src, hidden: bookCovered.has(src.scope) })),
    ...ITEM_SOURCES.map((src) => ({ src, hidden: enhancerCovered.has(src.scope) || enhancerCovered.has('all') })),
  ];
  for (const { src, hidden } of manualRows) {
    if (hidden) continue;
    const ov = overrides[src.id] ?? {};
    rows.push({
      id: src.id,
      groupLabel: groupLabelOf(src.group),
      sourceName: src.label,
      detail: src.note ?? '',
      scope: src.scope,
      pct: Number.isFinite(ov.pct) ? Number(ov.pct) : src.pct,
      detected: false,
      enabled: ov.enabled ?? false,
      note: src.note,
    });
  }

  // ④ 其他手填
  const mov = overrides[MANUAL_SOURCE.id] ?? {};
  rows.push({
    id: MANUAL_SOURCE.id,
    groupLabel: groupLabelOf(MANUAL_SOURCE.group),
    sourceName: MANUAL_SOURCE.label,
    detail: 'perks API 与上方清单都拿不到的加成',
    scope: 'all',
    pct: Number.isFinite(mov.pct) ? Number(mov.pct) : (Number(extraMultPct) || 0),
    detected: false,
    enabled: mov.enabled ?? (Number(extraMultPct) || 0) > 0,
  });

  return rows;
}

/** 某属性的加成乘数 = ∏(1 + pct/100)，只计已勾选且作用域命中的行 */
export function bonusMultiplier(rows: BonusRow[], stat: StatKey): number {
  return (rows || []).reduce((m, r) => {
    if (!r.enabled) return m;
    if (r.scope !== 'all' && r.scope !== stat) return m;
    return m * (1 + (Number(r.pct) || 0) / 100);
  }, 1);
}

/** 某属性已勾选加成的幅度合计（仅展示用；实际叠加是相乘） */
export function bonusPctSum(rows: BonusRow[], stat: StatKey): number {
  return (rows || []).reduce((s, r) => {
    if (!r.enabled) return s;
    if (r.scope !== 'all' && r.scope !== stat) return s;
    return s + (Number(r.pct) || 0);
  }, 0);
}

export { scopeLabel };
