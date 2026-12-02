// 监视域 · 状态模型（v0.7.27 起：规则 = 状态条件，不是事件）
// 每个维度只有有限的几个「状态值」，规则 = 勾选要盯的值；
// 通知在「值变成勾选值」时触发；徽标/命中 = 当前值就在勾选值里。
import type { WatchRules, WatchSnapshot } from './types';

export type Dim = 'bounty' | 'state' | 'loc' | 'online' | 'bazaar';

export const DIM_LABEL: Record<Dim, string> = {
  bounty: '悬赏',
  state: '状态',
  loc: '位置',
  online: '在线',
  bazaar: '摆摊',
};

/** 每个维度可选的「状态值」及中文名；顺序即界面顺序 */
export const DIM_VALUES: Record<Dim, { value: string; label: string }[]> = {
  bounty: [
    { value: 'has', label: '有悬赏' },
    { value: 'none', label: '无悬赏' },
  ],
  state: [
    { value: 'hospital', label: '住院' },
    { value: 'jail', label: '监狱' },
    { value: 'okay', label: 'OK（可行动）' },
  ],
  loc: [
    { value: 'torn', label: 'Torn' },
    { value: 'flying', label: '飞机上' },
    { value: 'abroad', label: '海外' },
  ],
  online: [
    { value: 'online', label: '在线' },
    { value: 'offline', label: '离线' },
  ],
  bazaar: [
    { value: 'open', label: '开门' },
    { value: 'closed', label: '关门' },
  ],
};

export interface StateView {
  bounty: string;   // has | none | unknown
  state: string;    // hospital | jail | okay | other
  loc: string;      // torn | flying | abroad | unknown
  online: string;   // online | idle | offline | unknown
  bazaar: string;   // open | closed | none | unknown
}

/** 快照 → 各维度的当前值。位置在住院/监狱时**不猜**（官方只给 state，不给坐标） */
export function statesOf(s: WatchSnapshot | null): StateView {
  if (!s) return { bounty: 'unknown', state: 'other', loc: 'unknown', online: 'unknown', bazaar: 'unknown' };
  const bounty = s.bounty ? (s.bounty.count > 0 ? 'has' : 'none') : 'unknown';
  let state = 'other';
  if (s.state === 'Hospital') state = 'hospital';
  else if (s.state === 'Jail' || s.state === 'Federal') state = 'jail';
  else if (s.state === 'Okay') state = 'okay';
  let loc = 'unknown';
  if (s.state === 'Traveling') loc = 'flying';
  else if (s.state === 'Abroad') loc = 'abroad';
  else if (s.state === 'Okay') loc = 'torn';
  let online = 'unknown';
  if (s.online === 'Online') online = 'online';
  else if (s.online === 'Offline') online = 'offline';
  else if (s.online === 'Idle') online = 'idle';
  let bazaar = 'unknown';
  if (s.bazaar) bazaar = !s.bazaar.exists ? 'none' : (s.bazaar.open ? 'open' : 'closed');
  return { bounty, state, loc, online, bazaar };
}

/** 规则 → 每个维度勾了哪些值 */
export function watchedOf(r: WatchRules): Record<Dim, string[]> {
  return {
    bounty: DIM_VALUES.bounty.filter((v) => (r.bounty as Record<string, boolean>)[v.value]).map((v) => v.value),
    state: DIM_VALUES.state.filter((v) => (r.state as Record<string, boolean>)[v.value]).map((v) => v.value),
    loc: DIM_VALUES.loc.filter((v) => (r.loc as Record<string, boolean>)[v.value]).map((v) => v.value),
    online: DIM_VALUES.online.filter((v) => (r.online as Record<string, boolean>)[v.value]).map((v) => v.value),
    bazaar: DIM_VALUES.bazaar.filter((v) => (r.bazaar as Record<string, boolean>)[v.value]).map((v) => v.value),
  };
}

/** 这个目标是否在盯某个维度（决定卡片上出不出这一行、要不要发对应请求） */
export function watchesDim(r: WatchRules, dim: Dim): boolean {
  return watchedOf(r)[dim].length > 0;
}

export interface Hit { dim: Dim; value: string; label: string }

/** 当前命中：某维度的值正好是勾选值。命中任意一条即「符合要求」 */
export function hitsOf(r: WatchRules, snap: WatchSnapshot | null): Hit[] {
  if (!snap) return [];
  const cur = statesOf(snap);
  const want = watchedOf(r);
  const out: Hit[] = [];
  (Object.keys(want) as Dim[]).forEach((dim) => {
    const v = cur[dim];
    if (want[dim].includes(v)) {
      const label = DIM_VALUES[dim].find((x) => x.value === v)?.label ?? v;
      out.push({ dim, value: v, label });
    }
  });
  return out;
}

export function isHit(r: WatchRules, snap: WatchSnapshot | null): boolean {
  return hitsOf(r, snap).length > 0;
}

/** 值的中文名（通知文案用） */
export function valueLabel(dim: Dim, value: string): string {
  return DIM_VALUES[dim].find((x) => x.value === value)?.label ?? value;
}
