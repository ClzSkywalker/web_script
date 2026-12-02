// 监视域 · 类型与默认值（需求见 docs/监视/需求文档.md）
// v0.7.27 起规则 = 状态条件（不是事件）：每个维度勾要盯的「状态值」，
// 值变成勾选项时通知，值当前就在勾选项里 = 命中（徽标计数）。
// 口径来源：2026-12-02 实测（§10）——v1 profile 顶层 status/last_action；飞行无 ETA；他人 bazaar 只有开/关；悬赏 5–10 分钟缓存。

/** 规则：每个维度勾「要盯的状态值」 */
export interface WatchRules {
  bounty: { has: boolean; none: boolean };                      // 有悬赏 / 无悬赏
  state: { hospital: boolean; jail: boolean; okay: boolean };   // 住院 / 监狱 / OK
  loc: { torn: boolean; flying: boolean; abroad: boolean };     // Torn / 飞机上 / 海外
  online: { online: boolean; offline: boolean };                // 在线 / 离线
  bazaar: { open: boolean; closed: boolean };                   // 开门 / 关门
}

/** 一拍归一化后的目标状态：状态判定与通知的唯一依据 */
export interface WatchSnapshot {
  state: string;                 // Okay / Hospital / Jail / Federal / Traveling / Abroad / 其它原文
  description: string;
  detail: string;                // 飞行目的地 / 所在国家
  until: number;                 // 出院 / 出狱时刻；飞行与 Okay 恒为 0（官方不给 ETA）
  online: string;                // Online / Idle / Offline
  lastActionTs: number;
  bazaar: { open: boolean; exists: boolean; ts: number } | null;
  bounty: { count: number; total: number; keys: string[]; ts: number } | null;
}

/** 通知口径：inherit = 跟随全局设置；on/off = 该目标的开/关覆盖（记录照常，只影响弹窗） */
export type NotifyMode = 'inherit' | 'on' | 'off';

export interface WatchTarget {
  xid: number;
  name: string;
  level: number;
  note: string;
  enabled: boolean;
  intervalOverride: number | null;   // 秒；null = 继承默认
  rules: WatchRules;                 // 每个目标各自盯哪些状态
  notify: NotifyMode;                // 该目标要不要弹系统通知
  snapshot: WatchSnapshot | null;    // null = 首拍未完成（只作基线，不产生通知）
  lastPollAt: number;
  lastSlowAt: number;                // 悬赏（官方缓存 300s）；摆摊已并入快车道，不再单独记账
  failCount: number;
  lastError: string | null;
  addedAt: number;
}

/** 记录类型：`hit.<维度>` —— 表示该目标「进入了你盯的状态」 */
export type WatchEventType =
  | 'hit.bounty' | 'hit.state' | 'hit.loc' | 'hit.online' | 'hit.bazaar'
  | 'sys.recovered';

export interface WatchEvent {
  id?: number;
  xid: number;
  type: WatchEventType;
  at: number;                       // 探测到的时刻（ms）
  occurredAt: number | null;        // 推断的真实时刻（医院 until 等），未知为 null
  data: Record<string, unknown>;    // { value, label, from, until? }
  read: boolean;
}

export interface WatchSettings {
  enabled: boolean;
  interval: number;        // 快车道周期（秒）
  cap: number;             // 监视可占用的请求上限（次/分）
  slowInterval: number;    // 悬赏周期（秒）：官方全局缓存 300s，低于 300 只是白花请求，故固定 300
                           // 摆摊不占独立周期：v1 支持 selection 合并，已并进快车道同一次请求
  notify: boolean;
  quiet: { on: boolean; from: string; to: string };
}

/** 新建目标的规则起点：**全部不勾**——每个目标盯什么本来就不一样，创建时至少选一项 */
export const DEFAULT_RULES: WatchRules = {
  bounty: { has: false, none: false },
  state: { hospital: false, jail: false, okay: false },
  loc: { torn: false, flying: false, abroad: false },
  online: { online: false, offline: false },
  bazaar: { open: false, closed: false },
};

export function hasAnyRule(r: WatchRules): boolean {
  return r.bounty.has || r.bounty.none
    || r.state.hospital || r.state.jail || r.state.okay
    || r.loc.torn || r.loc.flying || r.loc.abroad
    || r.online.online || r.online.offline
    || r.bazaar.open || r.bazaar.closed;
}

export const DEFAULT_SETTINGS: WatchSettings = {
  enabled: true,
  interval: 60,
  cap: 30,
  slowInterval: 300,
  notify: true,
  quiet: { on: true, from: '23:00', to: '08:00' },
};

/** 快车道可选周期（30s = chrome.alarms 下限；页面可见时可更短，见需求 §4.2） */
export const INTERVAL_OPTIONS = [30, 60, 120, 300] as const;
/** 单页目标上限（需求 D9） */
export const MAX_TARGETS = 50;

export function cloneRules(r: WatchRules): WatchRules {
  return {
    bounty: { ...r.bounty },
    state: { ...r.state },
    loc: { ...r.loc },
    online: { ...r.online },
    bazaar: { ...r.bazaar },
  };
}

/** 老数据迁移：v0.7.26 之前的规则是「事件开关」（hosp/clear/depart…），映射到新的状态值。
 *  语义等价：勾过某事件的，等价于「盯它落到那个状态」。 */
export function migrateRules(raw: any): WatchRules {
  const r = cloneRules(DEFAULT_RULES);
  if (!raw || typeof raw !== 'object') return r;
  // 已经是新结构（存在 state.okay 这种布尔字段）就直接 clone
  if (raw.state && typeof raw.state.okay === 'boolean') return { ...cloneRules(raw as WatchRules) };
  const b = raw.bounty ?? {};
  const st = raw.st ?? {};
  const tr = raw.travel ?? {};
  const bz = raw.bz ?? {};
  r.bounty.has = !!b.add;
  r.bounty.none = !!(b.clear || b.change);   // 老「清零」= 盯「没有悬赏」这个状态
  r.state.hospital = !!st.hosp;
  r.state.jail = !!st.jail;
  r.state.okay = !!(st.hospOut || st.jailOut);
  r.loc.flying = !!tr.depart;
  r.loc.abroad = !!tr.abroad;
  r.loc.torn = !!tr.torn;
  r.online.online = !!st.online;
  r.online.offline = !!st.offline;
  r.bazaar.open = !!bz.open;
  r.bazaar.closed = !!bz.close;
  return r;
}
