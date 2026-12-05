// 成员列表获取与归一化（官方 API 只读；1000ms 串行限速由 lib/core/api.ts 保证）
// 请求面（2 次/帮派）：v1 /faction/{id}/?selections=basic（帮派名/Tag，字段与冰蛙宝鉴同源）
//                     + v2 /faction/{id}/members（成员明细，含 is_revivable / has_early_discharge，
//                       字段已对照本地 docs/torn-openapi.json 的 FactionMember schema 确认）
import { API, type TornJson } from '../core/api';
import type { FactionMemberRow, FactionSnapshot, FfStat, Location } from './types';
import { regionOf, statusText } from './region';

/**
 * 位置归类：Traveling（在飞机上）/ Abroad（已落地海外）分开，其余都算城内（含城内医院/监狱）。
 * 海外住院例外：官方把海外医院也标成 state=Hospital（城内「In hospital for 16 mins」、
 * 海外「In a Mexican hospital for 11 mins」，同枚举值），只能靠状态文本区分——
 * regionOf 认出海外医院（或只看得出在海外）即 ≠ Torn → 海外（判定在 region.ts）。
 */
export function locationOf(state: string, text = ''): Location {
  if (state === 'Traveling') return 'flying';
  if (state === 'Abroad') return 'abroad';
  if (state === 'Hospital' && regionOf(state, text) !== 'Torn') return 'abroad';
  return 'town';                                   // Okay/Hospital/Jail/Awoken/Dormant/Fallen/Federal…
}

/** 归一化（纯函数）：v2 FactionMember → 看板行 */
export function normalizeMember(raw: TornJson): FactionMemberRow {
  const status = (raw?.status ?? {}) as TornJson;
  const last = (raw?.last_action ?? {}) as TornJson;
  const state = String(status.state ?? '');
  const details = String(status.details ?? '');
  const statusDesc = String(status.description ?? '');
  // 住院判定：state=Hospital（官方对城内/海外医院都给这个 state）；Abroad 落地住院靠 details 兜底
  const hospital = state === 'Hospital' || /hospital/i.test(details);
  const until = Number(status.until) || 0;
  return {
    xid: Number(raw?.id) || 0,
    name: String(raw?.name ?? ''),
    level: Number(raw?.level) || 0,
    position: String(raw?.position ?? ''),
    daysInFaction: Number(raw?.days_in_faction) || 0,
    lastActionTs: Number(last.timestamp) || 0,
    online: String(last.status ?? 'Offline'),
    state,
    statusDesc,
    details,
    hospital,
    hospitalUntil: hospital ? until : 0,
    location: locationOf(state, statusText(statusDesc, details)),
    revivable: !!raw?.is_revivable,
    earlyDischarge: !!raw?.has_early_discharge,
    noData: true,
    bs: null,
    bsHuman: null,
    ff: null,
    ffUpdatedAt: null,
  };
}

/** v2 members 响应 → 行数组（容错：members 缺失时顶层为数组也接受） */
export function normalizeMembers(j: TornJson): FactionMemberRow[] {
  const arr = Array.isArray(j?.members) ? (j.members as TornJson[]) : (Array.isArray(j) ? (j as TornJson[]) : []);
  return arr.map(normalizeMember);
}

export interface FactionBasic {
  name: string;
  tag: string;
  tagImage: string;
}

/** v1 basic → 帮派名/Tag（name/tag/tag_image，冰蛙宝鉴同款字段） */
export function parseBasic(j: TornJson): FactionBasic {
  return {
    name: String(j?.name ?? ''),
    tag: String(j?.tag ?? ''),
    tagImage: j?.tag_image ? `https://factiontags.torn.com/${j.tag_image}` : '',
  };
}

/** 官方拉取帮派名册（2 次请求，限速客户端串行） */
export async function fetchFactionBoard(factionId: number): Promise<{ basic: FactionBasic; rows: FactionMemberRow[] }> {
  const basic = await API.raw('faction', 'basic', factionId);
  const members = await API.v2(`/faction/${factionId}/members`);
  return { basic: parseBasic(basic), rows: normalizeMembers(members) };
}

/** 从旧快照提取各成员的 ffscouter 数据（重拉成员列表时保留既有 BS/FF，不重扫） */
export function statsFromSnapshot(s: FactionSnapshot | null | undefined): Map<number, FfStat> {
  const m = new Map<number, FfStat>();
  if (!s) return m;
  for (const r of s.members) {
    if (r.noData || r.bs == null) continue;
    m.set(r.xid, { playerId: r.xid, fairFight: r.ff, bsEstimate: r.bs, bsHuman: r.bsHuman, lastUpdated: r.ffUpdatedAt, noData: false });
  }
  return m;
}

/** 合并 ffscouter 结果（纯函数）：有新数据 → 覆盖；无新数据 → 沿用旧值（新旧皆无 → noData=true） */
export function mergeStats(members: FactionMemberRow[], stats: Map<number, FfStat>): FactionMemberRow[] {
  return members.map((m) => {
    const st = stats.get(m.xid);
    if (st && !st.noData) {
      return { ...m, noData: false, bs: st.bsEstimate, bsHuman: st.bsHuman, ff: st.fairFight, ffUpdatedAt: st.lastUpdated };
    }
    return m.bs != null ? { ...m, noData: false } : { ...m, noData: true };
  });
}
