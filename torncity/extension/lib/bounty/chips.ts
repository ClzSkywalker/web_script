// 悬赏域 · 移动档筛选 chips（纯函数，零 I/O）：激活条件 → 可展示 / 可一键移除的 chip。
// 判定口径 = 「与默认值不同」（与帮派战 TargetsFilterBar 同口径）：默认开启的「未过期」不挂 chip，
// 用户取消勾选时挂「含过期」；默认排序（key=null）不挂 chip。桌面端不消费本模块（只给移动抽屉/工具行用）。
import type { BountyFilter } from './types';
import { REGION_UNKNOWN, regionName, type Region } from '../utils/regions';
import { kfmt } from '../utils/format';

export interface FilterChip {
  key: string;
  label: string;
  /** 点掉该 chip 时对 filter 的补丁（移动档直接 store.setFilter(patch)） */
  patch: Partial<BountyFilter>;
}

export interface BountySortOption {
  key: string;
  label: string;
}

/** 移动抽屉「排序」下拉的字段表（key 与 BountyView 的列 key 一致；默认序由 value='' 表达） */
export const BOUNTY_SORT_OPTIONS: BountySortOption[] = [
  { key: 'target', label: '目标（等级）' },
  { key: 'reward', label: '赏金' },
  { key: 'quantity', label: '份数' },
  { key: 'reason', label: '事由' },
  { key: 'lister', label: '挂单' },
  { key: 'until', label: '到期' },
  { key: 'bs', label: '战力' },
  { key: 'ff', label: 'FF' },
  { key: 'state', label: '状态' },
  { key: 'discharge', label: '出院' },
];

const money = (v: number): string => '$' + kfmt(v);

/** 区间 chip 文案：只下界 = ≥x，只上界 = ≤x，两端 = x~y */
function rangeLabel(min: number | null, max: number | null, fmt: (v: number) => string): string {
  if (min != null && max != null) return `${fmt(min)}~${fmt(max)}`;
  if (min != null) return `≥${fmt(min)}`;
  return `≤${fmt(max as number)}`;
}

const ANONYMITY_LABEL: Record<'named' | 'anon', string> = { named: '实名', anon: '匿名' };
const LOCATION_LABEL: Record<'town' | 'flying' | 'abroad', string> = { town: '城内', flying: '飞行中', abroad: '海外' };

/** 当前 filter 的激活条件（与 emptyFilter() 的默认值比较）；空 filter → 空数组 */
export function activeFilterChips(f: BountyFilter): FilterChip[] {
  const chips: FilterChip[] = [];

  if (f.amountMin != null || f.amountMax != null) {
    chips.push({
      key: 'amount',
      label: `金额 ${rangeLabel(f.amountMin, f.amountMax, money)}`,
      patch: { amountMin: null, amountMax: null },
    });
  }
  if (f.levelMin != null || f.levelMax != null) {
    chips.push({
      key: 'level',
      label: `Lv ${rangeLabel(f.levelMin, f.levelMax, String)}`,
      patch: { levelMin: null, levelMax: null },
    });
  }
  const kw = f.reasonKeyword.trim();
  if (kw) {
    chips.push({ key: 'reason', label: `事由：${kw}`, patch: { reasonKeyword: '' } });
  }
  if (f.anonymity !== 'any') {
    chips.push({ key: 'anonymity', label: `挂单：${ANONYMITY_LABEL[f.anonymity]}`, patch: { anonymity: 'any' } });
  }
  if (!f.excludeExpired) {
    chips.push({ key: 'expired', label: '含过期', patch: { excludeExpired: true } });
  }
  if (f.excludeMine) {
    chips.push({ key: 'mine', label: '排除我挂的', patch: { excludeMine: false } });
  }
  if (f.statusFilter !== 'any') {
    const label = f.statusFilter === 'attackable'
      ? '只看可行动'
      : f.statusFilter === 'excludeHospital'
        ? '排除住院中'
        : `住院 ≤${f.hospitalWithinMin ?? 10} 分`;
    chips.push({ key: 'status', label: `状态：${label}`, patch: { statusFilter: 'any', hospitalWithinMin: null } });
  }
  if (f.locationFilter !== 'any') {
    chips.push({
      key: 'location',
      label: `位置：${LOCATION_LABEL[f.locationFilter]}`,
      patch: { locationFilter: 'any' },
    });
  }
  for (const r of f.regions) {
    chips.push({
      key: `region:${r}`,
      label: `城市：${r === REGION_UNKNOWN ? '认不出国家' : regionName(r as Region)}`,
      patch: { regions: f.regions.filter((x) => x !== r) },
    });
  }
  if (f.ffMin != null || f.ffMax != null) {
    chips.push({
      key: 'ff',
      label: `FF ${rangeLabel(f.ffMin, f.ffMax, String)}`,
      patch: { ffMin: null, ffMax: null },
    });
  }
  if (f.bsMin != null || f.bsMax != null) {
    chips.push({
      key: 'bs',
      label: `战力 ${rangeLabel(f.bsMin, f.bsMax, money)}`,
      patch: { bsMin: null, bsMax: null },
    });
  }
  if (f.ffFilter !== 'any') {
    chips.push({
      key: 'ffData',
      label: `数据：${f.ffFilter === 'has' ? '有数据' : '未收录'}`,
      patch: { ffFilter: 'any' },
    });
  }
  return chips;
}

/** 排序 chip 文案：默认序（key=null / dir=0）不挂 chip，返回 null */
export function sortChipLabel(key: string | null, dir: 0 | 1 | 2): string | null {
  if (!key || !dir) return null;
  const opt = BOUNTY_SORT_OPTIONS.find((o) => o.key === key);
  return `排序：${opt?.label ?? key} ${dir === 1 ? '升' : '降'}`;
}
