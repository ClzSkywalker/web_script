// 监视域 · 官方响应 → 归一化快照（纯函数，Node 可测）
// 字段口径以 2026-12-02 实测为准（docs/监视/需求文档.md §10 F1/F3/F4）：
//   v1 user/{id}?selections=profile → 顶层 { player_id, name, level, status:{state,description,details,until}, last_action:{status,timestamp,relative} }
//   v1 user/{id}?selections=bazaar  → { bazaar_is_open, bazaar_exists, bazaar_timestamp, bazaar_delay, bazaar: [] }（他人恒空）
//   v2 /user/{id}/bounties          → { bounties:[{lister_id,lister_name,reward,reason,quantity,valid_until,is_anonymous}], bounties_timestamp, bounties_delay }
import type { WatchSnapshot } from './types';

export type TornJson = Record<string, any>;

/** v1 返回顶层字段；v2 风格（profile.xxx）也兜住，免得以后换端点再改一遍 */
function profileNode(j: TornJson): TornJson {
  return j?.profile && typeof j.profile === 'object' ? j.profile : j ?? {};
}

/** 飞行文案实测为 `Traveling from Torn to Japan`（也可能是 `Traveling from Japan to Torn`） */
const TRAVEL_RE = /Traveling from (.+?) to (.+)/i;

export function parseTravel(description: string): { origin: string; destination: string } | null {
  const m = TRAVEL_RE.exec(description || '');
  return m ? { origin: m[1].trim(), destination: m[2].trim() } : null;
}

/** 展示用细节：飞行取目的地，海外取国家名（"In United Kingdom" → "United Kingdom"） */
export function detailOf(state: string, description: string): string {
  if (state === 'Traveling') return parseTravel(description)?.destination ?? '';
  if (state === 'Abroad') {
    const m = /^In (.+)$/i.exec((description || '').trim());
    return m ? m[1] : '';
  }
  return '';
}

export function parseProfile(j: TornJson): Omit<WatchSnapshot, 'bazaar' | 'bounty'> & { name: string; level: number; xid: number } {
  const p = profileNode(j);
  const st = p.status ?? {};
  const la = p.last_action ?? {};
  const state = typeof st.state === 'string' ? st.state : 'Unknown';
  const description = typeof st.description === 'string' ? st.description : '';
  return {
    xid: Number(p.player_id ?? p.id ?? 0),
    name: typeof p.name === 'string' ? p.name : '',
    level: Number(p.level ?? 0),
    state,
    description,
    detail: detailOf(state, description),
    until: Number(st.until ?? 0) || 0,
    online: typeof la.status === 'string' ? la.status : 'Unknown',
    lastActionTs: Number(la.timestamp ?? 0) || 0,
  };
}

/** 他人摊位只有开/关；`bazaar` 数组实测恒为空，忽略 */
export function parseBazaar(j: TornJson): WatchSnapshot['bazaar'] {
  if (!j || j.error) return null;
  return {
    open: !!j.bazaar_is_open,
    exists: j.bazaar_exists !== false,
    ts: Number(j.bazaar_timestamp ?? 0) || 0,
  };
}

/** 悬赏条目集合的稳定键：同一悬赏人 + 同因由 + 同金额才算同一条 */
export function bountyKey(b: TornJson): string {
  const who = b?.is_anonymous ? 'anon' : String(b?.lister_id ?? 'anon');
  return `${who}:${b?.reason ?? ''}:${b?.reward ?? 0}`;
}

export function parseBounties(j: TornJson): WatchSnapshot['bounty'] {
  if (!j || j.error) return null;
  const list: TornJson[] = Array.isArray(j.bounties) ? j.bounties : [];
  return {
    count: list.length,
    total: list.reduce((sum, b) => sum + (Number(b?.reward ?? 0) || 0), 0),
    keys: list.map(bountyKey).sort(),
    ts: Number(j.bounties_timestamp ?? 0) || 0,
  };
}

/** 状态归类：医院 / 监狱（含联邦）分开判，其余原样 */
export const isHospital = (s: string): boolean => s === 'Hospital';
export const isJail = (s: string): boolean => s === 'Jail' || s === 'Federal';
export const KNOWN_STATES = new Set(['Okay', 'Hospital', 'Jail', 'Federal', 'Traveling', 'Abroad']);

/** 永久联邦监禁给的是远期时间戳，展示时按「永久」处理（阈值 5 年） */
export function untilLabel(until: number, nowMs: number): string {
  if (!until) return '';
  if (until - nowMs / 1000 > 5 * 365 * 86_400) return '永久';
  return '';
}
