// 悬赏域 · 解析（纯函数，零 I/O）——官方响应 → 归一化结构
import type { TornJson } from '../core/api';
import { regionOf, statusText, travelOrigin } from '../utils/regions';
import type { Bounty, BountyLocation, BountyState, BountyStatusInfo } from './types';

const num = (v: unknown): number => {
  const n = Number(v);
  return Number.isFinite(n) ? n : 0;
};
const numOrNull = (v: unknown): number | null => {
  if (v == null) return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
};
const strOrNull = (v: unknown): string | null => (v == null ? null : String(v));

/** 单条官方悬赏 → 归一化；结构不成立（无 target_id）返回 null */
export function normalizeBounty(raw: TornJson): Bounty | null {
  const targetId = num(raw?.target_id);
  if (!Number.isInteger(targetId) || targetId <= 0) return null;
  const isAnonymous = !!raw?.is_anonymous;
  return {
    targetId,
    targetName: String(raw?.target_name ?? ''),
    targetLevel: num(raw?.target_level),
    listerId: isAnonymous ? null : numOrNull(raw?.lister_id),
    listerName: isAnonymous ? null : strOrNull(raw?.lister_name),
    isAnonymous,
    reward: num(raw?.reward),
    quantity: num(raw?.quantity) || 1,
    reason: strOrNull(raw?.reason),
    validUntil: num(raw?.valid_until),
  };
}

export function normalizeBounties(rawList: unknown): Bounty[] {
  if (!Array.isArray(rawList)) return [];
  const out: Bounty[] = [];
  for (const r of rawList) {
    const b = normalizeBounty(r as TornJson);
    if (b) out.push(b);
  }
  return out;
}

/** 稳定键：目标 + 挂单人 + 事由 + 金额 + 到期（跨轮不变） */
export function bountyKey(b: Bounty): string {
  const who = b.isAnonymous ? 'anon' : String(b.listerId ?? 'anon');
  return `${b.targetId}:${who}:${b.reason ?? ''}:${b.reward}:${b.validUntil}`;
}

const STATE_MAP: Record<string, BountyState> = {
  Okay: 'okay', Hospital: 'hospital', Jail: 'jail', Federal: 'jail',
  Traveling: 'traveling', Abroad: 'abroad',
};

/**
 * 位置归类（与帮派战 locationOf 同口径）：Traveling = 飞行中；Abroad = 已落地海外；
 * 海外医院（state=Hospital 但状态文本指向海外）也算 abroad。
 */
function locationOf(state: string, text: string): BountyLocation {
  if (state === 'Traveling') return 'flying';
  if (state === 'Abroad') return 'abroad';
  if (state === 'Hospital' && regionOf(state, text) !== 'Torn') return 'abroad';
  return 'town';
}

/**
 * v1 user profile（顶层 status / last_action；部分形态包在 profile 下）→ 归一化状态。
 * 只读 status.state/description/details/until 与 last_action，不做语义猜测：枚举外一律 unknown。
 * 位置 / 地区 / 出发地复用公共层 lib/utils/regions（与帮派战看板同源）。
 */
export function parseStatus(raw: TornJson): BountyStatusInfo {
  const status = (raw?.status ?? raw?.profile?.status ?? {}) as TornJson;
  const lastAction = (raw?.last_action ?? raw?.profile?.last_action ?? {}) as TornJson;
  const rawState = String(status.state ?? '');
  const description = String(status.description ?? '');
  const details = String(status.details ?? '');
  const text = statusText(description, details);
  return {
    state: STATE_MAP[rawState] ?? 'unknown',
    raw: rawState,
    description,
    details,
    location: locationOf(rawState, text),
    region: regionOf(rawState, text),
    origin: rawState === 'Traveling' ? travelOrigin(text) : null,
    hospital: rawState === 'Hospital' || /hospital/i.test(details),
    until: num(status.until),
    online: String(lastAction.status ?? ''),
    lastActionTs: num(lastAction.timestamp),
    at: Date.now(),
  };
}
