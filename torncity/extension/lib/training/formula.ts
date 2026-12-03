// Vladar 健身增益公式（纯函数，Node 可测）—— 口径：docs/训练规划/需求文档.md §5
// 来源：SPGoding 运动科学手册 §2.1（公式图片转录）；软上限 log10 底数与 A/B/C 常数经
// 冰蛙宝鉴 v3.4.19「NEW 锻炼公式」分支交叉验证；量级经 torntraining.com 实测核对（~5%）
// 实现约定（技术文档 §3）：① rand(−C,C) 期望 0，省略；② Happy 档位项向下取整 ⌊ln(1+H/250)⌋；
// ③ 多次 train = 一次大 train，能量线性叠加（尾数舍入不计）
import { STAT_CONSTANTS, type StatKey } from './gyms';
import type { TornJson } from '../core/api';

const SOFT_CAP = 50_000_000;
const SOFT_CAP_K = 8.77635;

/** 软上限修正后的 S 系数：≥50m 时增长急剧放缓（近似线性区），<50m 恒等 */
export function softCapS(stat: number): number {
  const s = Number(stat);
  if (!Number.isFinite(s) || s <= 0) return 0;
  if (s < SOFT_CAP) return s;
  return SOFT_CAP + (s - SOFT_CAP) / (SOFT_CAP_K * Math.log10(s));
}

/**
 * S_p 项（手册公式第二行）：Happy 档位项 + Happy 主项 + 属性常数项
 * S=基础属性（未过软上限）、H=Happy
 */
export function spTerm(s: number, happy: number, stat: StatKey): number {
  const h = Math.max(0, Number(happy) || 0);
  // ⚠ Happy 项是**连续**的 ln(1+H/250)，不是向下取整的分档（2026-11-29 用 8 枪实练日志证伪）：
  // 取整版预测连练时单枪恒定，实测却每次 −11 点；连续版把 15 happy/枪 的消耗自动换算成 −13 点/枪。
  const happyTerm = Math.log(1 + h / 250);
  const { A, B } = STAT_CONSTANTS[stat];
  return (
    softCapS(s) * (1 + 0.07 * happyTerm)
    + 8 * Math.pow(h, 1.05)
    + (1 - Math.pow(h / 99999, 2)) * A
    + B
  );
}

/** 单枪增益 dS；dots ≤ 0（该馆不可练此属性）或参数无效 → 0；mult = ∏(1+Pᵢ) */
export function gainPerTrain(
  s: number, happy: number, dots: number, energy: number, mult: number, stat: StatKey,
): number {
  const g = Number(dots) || 0;
  const e = Number(energy) || 0;
  const m = Number(mult) || 0;
  if (g <= 0 || e <= 0 || m <= 0) return 0;
  return (spTerm(s, happy, stat) / 200_000) * g * e * m;
}

/** 每日可完成的枪数（能量尾数不计） */
export function trainsPerDay(dailyEnergy: number, energyPerTrain: number): number {
  const de = Number(dailyEnergy) || 0;
  const e = Number(energyPerTrain) || 0;
  if (de <= 0 || e <= 0) return 0;
  return Math.floor(de / e);
}

/**
 * perks API（v1 selections=perks）→ 每属性增益连乘积 ∏(1+Pᵢ)
 *
 * 匹配四种真实写法（2026-11-29 实测 + 2026-12-03 补物品文案）：
 *   ① API 实际文案：`+ 10% strength gym gains` / `+ 2% gym gains`
 *   ② 官方 wiki 文案：`+ Increases Strength gym gains by 30% for 31 days`
 *   ②' 物品 / 增强剂文案（Sports Sneakers）：`Increases speed gains in the gym by 5%`
 *   ③ 教育课程文案：`Gain a 1% bonus to strength gains in the gym` / `Gain a further 1% boost in all gym gains`
 * 以及 `+ 20% all gym gains`（带 all 的写法，旧正则漏匹配）。
 * 负值按减益连乘。
 *
 * ⚠ 不匹配「passive bonus to strength」这类**被动属性**加成——它提高的是属性本身，
 * 不作用于每次训练的增益，混进来会重复计算。
 *
 * 书本（book_perks）/ Sports Sneakers 等物品类加成：若 API 返回在 book_perks / enhancer_perks 组内
 * 则自动计入，否则由清单里的同名手填行确认（需求 §6.5）。
 */
const PERK_PATTERNS: Array<{ re: RegExp; inverted?: boolean }> = [
  // ① 百分比在前，可选 "to" / "all"
  { re: /([+-]?\d+(?:\.\d+)?)\s*%\s*(?:to\s+)?(?:all\s+)?(strength|defense|speed|dexterity)?\s*gym\s*gains?/i },
  // ② 倒装：Increases Strength gym gains by 30%
  { re: /(?:increases?\s+)?(?:all\s+)?(strength|defense|speed|dexterity)?\s*gym\s*gains?\s+by\s+([+-]?\d+(?:\.\d+)?)\s*%/i, inverted: true },
  // ②' 物品 / 增强剂倒装：speed gains in the gym by 5%
  { re: /(?:increases?\s+)?(?:all\s+)?(strength|defense|speed|dexterity)?\s*gains?\s+in\s+the\s+gym\s+by\s+([+-]?\d+(?:\.\d+)?)\s*%/i, inverted: true },
  // ③ 教育：bonus/boost to <stat> gains in the gym
  { re: /([+-]?\d+(?:\.\d+)?)\s*%\s*(?:bonus|boost)\s+to\s+(?:all\s+)?(strength|defense|speed|dexterity)?\s*gains?\s+in\s+the\s+gym/i },
  // ③' 教育学士：Gain a further 1% boost in all gym gains
  { re: /([+-]?\d+(?:\.\d+)?)\s*%\s*(?:bonus|boost)\s+in\s+(?:all\s+)?(strength|defense|speed|dexterity)?\s*gym\s*gains?/i },
];

/** 单条 perk 文案 → { pct, stat }（stat 为 null = 作用全部属性）；不匹配返回 null */
export function parsePerkLine(text: string): { pct: number; stat: StatKey | null } | null {
  const raw = String(text ?? '');
  if (!raw) return null;
  // 被动属性加成不是训练增益，明确排除
  if (/passive\s+bonus\s+to\s+(strength|defense|speed|dexterity)/i.test(raw)) return null;
  // 归一化「- 5%」这类符号与数字间带空格的写法（API 文案里常见）
  const s = raw.replace(/([+-])\s+(\d)/g, '$1$2');
  for (const { re, inverted } of PERK_PATTERNS) {
    const m = s.match(re);
    if (!m) continue;
    // 倒装写法的百分比在最后，其余在最前
    const pct = Number(inverted ? m[2] : m[1]);
    const statRaw = (inverted ? m[1] : m[2])?.toLowerCase();
    if (!Number.isFinite(pct)) continue;
    return { pct, stat: (statRaw as StatKey) || null };
  }
  return null;
}

export function parseGymGainPerks(perks: TornJson | null | undefined): Record<StatKey, number> {
  const out = { strength: 1, defense: 1, speed: 1, dexterity: 1 } as Record<StatKey, number>;
  if (!perks || typeof perks !== 'object') return out;
  for (const group of Object.values(perks)) {
    if (!Array.isArray(group)) continue;
    for (const raw of group) {
      const hit = parsePerkLine(String(raw ?? ''));
      if (!hit) continue;
      const factor = (100 + hit.pct) / 100;
      if (hit.stat) {
        out[hit.stat] *= factor;
      } else {
        for (const k of Object.keys(out) as StatKey[]) out[k] *= factor;
      }
    }
  }
  return out;
}

/** 加成来源明细（UI 对账用）：每条命中的 perk 一行 */
export interface PerkHit { group: string; text: string; pct: number; stat: StatKey | null }

/** 按 perks 组的字段名 → 中文来源标签 */
export const PERK_GROUP_LABELS: Record<string, string> = {
  faction_perks: '帮派',
  job_perks: '公司/工作',
  company_perks: '公司',
  property_perks: '房产',
  education_perks: '教育',
  enhancer_perks: '增强剂',
  book_perks: '书本',
  stock_perks: '股票',
  merit_perks: 'Merit',
};

/** 列出所有命中 gym gains 的 perk（含来源组），供 UI 展示「加成从哪来」 */
export function listGymGainPerks(perks: TornJson | null | undefined): PerkHit[] {
  const out: PerkHit[] = [];
  if (!perks || typeof perks !== 'object') return out;
  for (const [group, arr] of Object.entries(perks)) {
    if (!Array.isArray(arr)) continue;
    for (const raw of arr) {
      const text = String(raw ?? '');
      const hit = parsePerkLine(text);
      if (!hit) continue;
      out.push({ group, text, pct: hit.pct, stat: hit.stat });
    }
  }
  return out;
}
