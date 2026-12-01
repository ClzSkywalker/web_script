// 训练加成来源清单（需求 §6.5）—— 影响 gym gains 的全部外因，逐项可勾选、可对账
//
// 证据来源（2026-11-29 核对）：
//   · 官方 wiki /wiki/Perks：Book（全部 gym gains +20% / 单属性 +30%，31 天）、
//     Faction Steadfast（每属性最高 +10%，1%/级）、Company（如 Fitness Center +3% gym gains、
//     Gents +10% dexterity gym gains）、Property（+2% gym gains）
//   · 官方 wiki /wiki/Education:Sports_Science：四门课各 +1%（力量/速度/防御/敏捷）、
//     学士 +1% 全部 → 每属性合计 +2%
//   · 用户 2026-11-29 实测 perks 响应：帮派 力量+10%/速度+18%/防御+10%/敏捷+15%、
//     房产 +2% 全部、教育 四维各 +1% + 全部 +1%
//
// 叠加口径：全部**相乘**（wiki + weav3r 训练指南一致），不是相加。
// ⚠ 被动属性加成（`passive bonus to strength` 等）不在本表——它提高属性本身，不作用于每次训练。
import type { StatKey } from './gyms';
import type { PerkHit } from './formula';
import { PERK_GROUP_LABELS } from './formula';

export type BonusScope = StatKey | 'all';

export interface BonusSource {
  id: string;
  label: string;
  group: string;
  scope: BonusScope;
  pct: number;
  note?: string;
}

/**
 * 书本加成（官方 wiki /wiki/Perks Book 条目）。
 * ⚠ 书本是否出现在 perks API 的 `book_perks` 组内**未经实测确认**——检出则自动勾选并采用 API 值，
 * 未检出则在此手填。注意区分两类书本：本表只收「gym gains」类；
 * 「passive 100% bonus to Strength」类书本提高属性本身，不是训练增益，不在本表。
 */
export const BOOK_SOURCES: BonusSource[] = [
  { id: 'book_all20', label: '书本：全部 gym gains +20%', group: 'book_perks', scope: 'all', pct: 20, note: '31 天有效' },
  { id: 'book_str30', label: '书本：力量 gym gains +30%', group: 'book_perks', scope: 'strength', pct: 30, note: '31 天有效' },
  { id: 'book_def30', label: '书本：防御 gym gains +30%', group: 'book_perks', scope: 'defense', pct: 30, note: '31 天有效' },
  { id: 'book_spd30', label: '书本：速度 gym gains +30%', group: 'book_perks', scope: 'speed', pct: 30, note: '31 天有效' },
  { id: 'book_dex30', label: '书本：敏捷 gym gains +30%', group: 'book_perks', scope: 'dexterity', pct: 30, note: '31 天有效' },
];

/** 其他手填项（书本之外、API 也拿不到的任何加成，如 Sports Sneakers） */
export const MANUAL_SOURCE: BonusSource = {
  id: 'manual:extra', label: '其他手填（Sports Sneakers 等物品类）', group: 'manual', scope: 'all', pct: 0,
};

export interface BonusRow {
  id: string;
  label: string;          // 主标签（来源组名或清单名）
  detail: string;         // 副标签（原始 perk 文案 / 说明）
  groupLabel: string;     // 中文来源名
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

/**
 * 组装清单行：
 *   ① perks API 检出的条目 → detected=true，默认勾选，幅度取 API 值
 *   ② 书本清单中未被 API 覆盖的 → detected=false，默认不勾选，幅度取清单默认值
 *   ③ 其他手填 → detected=false，幅度取 extraMultPct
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
    rows.push({
      id,
      label: PERK_GROUP_LABELS[h.group] ?? h.group,
      detail: h.text,
      groupLabel: PERK_GROUP_LABELS[h.group] ?? h.group,
      scope: h.stat ?? 'all',
      pct: Number.isFinite(ov.pct) ? Number(ov.pct) : h.pct,
      detected: true,
      enabled: ov.enabled ?? true,
    });
  });

  // ② 书本：API 已覆盖的同作用域条目不再重复列出
  const bookCovered = new Set<BonusScope>(
    hits.filter((h) => h.group === 'book_perks').map((h) => h.stat ?? 'all'),
  );
  for (const src of BOOK_SOURCES) {
    if (bookCovered.has(src.scope)) continue;
    const ov = overrides[src.id] ?? {};
    rows.push({
      id: src.id,
      label: src.label,
      detail: src.note ?? '',
      groupLabel: '书本',
      scope: src.scope,
      pct: Number.isFinite(ov.pct) ? Number(ov.pct) : src.pct,
      detected: false,
      enabled: ov.enabled ?? false,
      note: src.note,
    });
  }

  // ③ 其他手填
  const mov = overrides[MANUAL_SOURCE.id] ?? {};
  rows.push({
    id: MANUAL_SOURCE.id,
    label: MANUAL_SOURCE.label,
    detail: 'perks API 拿不到的物品类加成',
    groupLabel: '手填',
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
