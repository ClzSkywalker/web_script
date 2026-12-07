// 荣誉奖项域 · 视图模型（纯函数层：合并/三态/排序/过滤，需求 §3.3/§6.1）
// 口径：状态/时间/进度以 user 端为准（权威）；稀有度/描述以目录为准（目录版稳定且稀有度只有目录有）。
// 目录有而 user 各类别都没出现的条目 → 归入"未解锁·无进度"，不丢弃。
import { catZh, lookupDesc, lookupName, rarityInfo, STATE_ZH } from './translate';
import type {
  AwardDetail, AwardFilters, AwardKind, AwardState, AwardView, AwardsDict,
  CatalogEntry, CategoryBlock,
} from './types';

/** circulation 百分比基数常量（D6：详情弹窗标注"约"；F4 实测后校准） */
export const CIRC_BASE = 70_000;

export function circPct(circ: number | null): number | null {
  if (circ == null || circ < 0) return null;
  return Math.round((circ / CIRC_BASE) * 1000) / 10;   // 一位小数
}

/** 进度百分比（0-100 取整）；target ≤ 0 的脏数据按 null 处理 */
export function pctOf(prog: { current: number; target: number } | null): number | null {
  if (!prog || prog.target <= 0) return null;
  const p = Math.round((prog.current / prog.target) * 100);
  return Math.max(0, Math.min(100, p));
}

/** 三态判定（需求 §6.2）：medal 的 progress=null 与 honor 的 is_tracked=false 展示同口径 */
export function stateOf(detail: AwardDetail | undefined): AwardState {
  if (detail?.unlocked) return 'unlocked';
  return detail?.prog ? 'inprog' : 'noprog';
}

/** 合并单条：目录条目 + user 详情 + 词典 → AwardView（缺 user 详情时全部归未解锁·无进度） */
export function mergeAward(kind: AwardKind, entry: CatalogEntry, detail: AwardDetail | undefined, dict: AwardsDict): AwardView {
  const rar = rarityInfo(entry.rarity);
  const name = lookupName(dict, kind, entry.id, entry.name);
  const desc = lookupDesc(dict, kind, entry.id, entry.desc);
  const state = stateOf(detail);
  const prog = detail?.prog ?? null;
  const pct = state === 'unlocked' ? null : pctOf(prog);
  const settled = state !== 'unlocked' && prog != null && prog.current >= prog.target;
  return {
    id: entry.id,
    kind,
    cat: entry.cat,
    nameZh: name.zh,
    nameEn: entry.name,
    nameSource: name.source,
    descZh: desc.zh,
    descEn: entry.desc,
    descSource: desc.source,
    rarityLv: rar.lv,
    rarityZh: rar.zh,
    circ: entry.circ,
    equipped: entry.equipped,
    crimesV: entry.crimesV,
    state,
    ts: detail?.ts ?? null,
    prog,
    pct,
    settled,
  };
}

/** 全量合并：目录 × (user 逐类别结果 ∪ roster) → AwardView[] */
export function buildViews(
  kind: AwardKind,
  catalog: CatalogEntry[],
  roster: Map<number, number>,
  progress: Map<number, AwardDetail>,
  dict: AwardsDict,
): AwardView[] {
  return catalog.map((entry) => {
    const detail = progress.get(entry.id)
      ?? (roster.has(entry.id)
        ? { id: entry.id, unlocked: true, ts: roster.get(entry.id) ?? null, tracked: null, prog: null }
        : undefined);
    return mergeAward(kind, entry, detail, dict);
  });
}

/** 筛选（状态/稀有度多选 + 中英文搜索；全部空 = 不过滤） */
export function filterAwards(views: AwardView[], f: AwardFilters): AwardView[] {
  const q = f.q.trim().toLowerCase();
  return views.filter((v) => {
    if (f.states.size && !f.states.has(v.state)) return false;
    if (f.rarities.size && !f.rarities.has(v.rarityLv)) return false;
    if (!q) return true;
    return (
      v.nameZh.toLowerCase().includes(q) ||
      v.nameEn.toLowerCase().includes(q) ||
      v.descZh.toLowerCase().includes(q) ||
      v.descEn.toLowerCase().includes(q)
    );
  });
}

/** 组内排序（需求 §6.1）：
 *  unlocked = 解锁时间倒序（新拿的在前）；
 *  inprog   = 完成百分比倒序（接近达成在前，平局按 current 倒序）；
 *  noprog   = 稀有度等级升序（稀有的在前），同级按官方 id 升序 */
export function sortGroup(items: AwardView[], state: AwardState): AwardView[] {
  const arr = [...items];
  if (state === 'unlocked') arr.sort((a, b) => (b.ts ?? 0) - (a.ts ?? 0) || a.id - b.id);
  else if (state === 'inprog') {
    arr.sort((a, b) => {
      const pa = a.prog ? a.prog.current / a.prog.target : 0;
      const pb = b.prog ? b.prog.current / b.prog.target : 0;
      return pb - pa || (b.prog?.current ?? 0) - (a.prog?.current ?? 0) || a.id - b.id;
    });
  } else arr.sort((a, b) => a.rarityLv - b.rarityLv || a.id - b.id);
  return arr;
}

/** 「按稀有度」视图（D3 可切换）：已解锁在前，组内稀有 → 常见，同级按 id */
export function sortByRarity(items: AwardView[]): AwardView[] {
  return [...items].sort((a, b) => (b.state === 'unlocked' ? 1 : 0) - (a.state === 'unlocked' ? 1 : 0)
    || a.rarityLv - b.rarityLv || a.id - b.id);
}

const GROUP_ORDER: AwardState[] = ['unlocked', 'inprog', 'noprog'];

// ── 类别双枚举分治（F2 修正：原实现把 user 端点枚举当成目录枚举用，导致 270 奖章 + 140 荣誉不可见） ──
// 两套官方口径**有意分离**：
//   展示类别（此处）＝ 目录枚举，来自 /v2/torn/honors|medals 的 type.title，用于 UI 按钮/分组；
//   拉取类别（api.ts HONOR_CATS/MEDAL_CATS）＝ user 端点枚举，只用于 /user/...?cat= 请求。
// 进度合并按 id join，两套枚举无需互转。奖章对应关系（实测 2026-12-07，见 docs §4.5）：
//   rank↔rank、level↔level、combat↔attacking、crime↔crimes、commitment↔commitment、
//   networth↔networth、miscellaneous↔general（F1：user?cat=general 16 条 = 目录 miscellaneous 16 条）。
const DISPLAY_CATS: Record<AwardKind, readonly string[]> = {
  honor: [
    'attacking', 'camo', 'weapons', 'education', 'crimes', 'drugs', 'jail', 'hospital',
    'travel', 'gym', 'level', 'competitions', 'money', 'items', 'commitment', 'casino',
    'missions', 'misc', 'default',   // default = 官方未分类（事件类荣誉，无 user 端进度，140 条）
  ],
  medal: ['rank', 'level', 'combat', 'crime', 'commitment', 'networth', 'miscellaneous'],
};

/** 展示类别清单（纯）：按固定顺序取目录中实际存在的类别；目录新出现的类别追加末尾，不丢条目 */
export function displayCats(kind: AwardKind, catalog: CatalogEntry[]): string[] {
  const present = new Set(catalog.map((e) => e.cat));
  const out = DISPLAY_CATS[kind].filter((c) => present.has(c));
  const seen = new Set(out);
  for (const e of catalog) {
    if (!seen.has(e.cat)) { out.push(e.cat); seen.add(e.cat); }
  }
  return out;
}

/** 类别区块（D8：cat='all' 传全部类别；单类别视图只传该类别）
 *  sort='rarity' 时区块内不分状态组、整体稀有度排序（标题行走"全部（稀有度排序）"） */
export function buildBlocks(
  kind: AwardKind,
  views: AwardView[],
  cats: readonly string[],
  sort: 'group' | 'rarity',
): CategoryBlock[] {
  const blocks: CategoryBlock[] = [];
  for (const cat of cats) {
    const all = views.filter((v) => v.cat === cat);
    if (!all.length) continue;
    const unlocked = all.filter((v) => v.state === 'unlocked').length;
    const block: CategoryBlock = { cat, catZh: catZh(kind, cat), total: all.length, unlocked, groups: [] };
    if (sort === 'rarity') {
      block.groups.push({ state: 'unlocked', items: sortByRarity(all) });
    } else {
      for (const st of GROUP_ORDER) {
        const items = sortGroup(all.filter((v) => v.state === st), st);
        if (items.length) block.groups.push({ state: st, items });
      }
    }
    blocks.push(block);
  }
  return blocks;
}

export { STATE_ZH, catZh, rarityInfo };
