// 扫货域 · bazaar 侧栏卖家信息（纯函数，Node 可测；禁 DOM / 存储 / 网络，见 eslint PURE_LAYER_FILES）
// 数据来源（SW 取数后传入）：
//   Torn v1 GET /user/{id}?selections=profile,personalstats → 等级 / 在线 / 敌人 / 好友 / 个人统计
//   ffscouter get-stats → fair_fight / bs_estimate
// 坏比指数口径照搬 torncity/scripts/online/冰蛙宝鉴.js（个人页敌人数量旁同款显示）：
//   score = parseInt(enemies/10 - friends/20 + moneymugged/2e8 + bountiesreceived/50)
//   <=0 大善人 / 1-10 好人 / 11-100 坏人 / >100 大恶人

/** 内容脚本 → SW 的卖家信息请求消息类型（与 MSG_BAZAAR_EVAL 同机制） */
export const MSG_BAZAAR_OWNER = 'deals:bazaar-owner';

const num = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) ? v : null);

export type OwnerTier = '大善人' | '好人' | '坏人' | '大恶人';

/** v1 /user/{id}?selections=profile,personalstats 归一化后的卖家档案 */
export interface BazaarOwnerProfile {
  ownerId: number;
  name: string;
  level: number | null;
  /** last_action.status：Online / Idle / Offline（缺失为空串） */
  online: string;
  /** last_action.timestamp（Unix 秒） */
  onlineTs: number | null;
  /** status.state：Okay / Hospital / Jail / Traveling / Abroad 等 */
  state: string;
  enemies: number | null;
  friends: number | null;
  /** personalstats.moneymugged */
  mugged: number | null;
  /** personalstats.bountiesreceived（收到悬赏次数） */
  bountiesReceived: number | null;
  /** 坏比指数（整数）；缺少敌人/好友数时为 null */
  score: number | null;
  tier: OwnerTier | null;
}

export interface BazaarOwnerInfo extends BazaarOwnerProfile {
  /** ffscouter fair_fight（按 key 持有者 BS 由服务端估算） */
  ff: number | null;
  /** ffscouter bs_estimate */
  bs: number | null;
  /** ffscouter bs_estimate_human（如 "2.5m"） */
  bsHuman: string | null;
  /** '' = FF 已取到；否则为不可用原因（未授权 / 未收录 / 接口错误） */
  ffNote: string;
}

export interface BazaarOwnerResponse {
  info?: BazaarOwnerInfo;
  error?: string;
}

/** 从 bazaar 页 URL 的 userId 参数取店主（空店不触发 tt-fetch 时仍能展示卖家信息） */
export function ownerIdFromBazaarUrl(href: string): number | null {
  try {
    const raw = new URL(href).searchParams.get('userId');
    if (!raw) return null;
    const n = Number(raw);
    return Number.isInteger(n) && n > 0 ? n : null;
  } catch {
    return null;
  }
}

/** 坏比指数：敌人/10 - 好友/20 + mug额/2e8 + 收到悬赏/50，parseInt 截断取整（同冰蛙宝鉴） */
export function evilScore(enemies: number, friends: number, mugged: number, bountiesReceived: number): number {
  let p = 0;
  p += enemies / 10;
  p -= friends / 20;
  p += mugged / 2e8;
  p += bountiesReceived / 50;
  return Math.trunc(p) || 0;
}

/** 分级：<=0 大善人 / <=10 好人 / <=100 坏人 / >100 大恶人（100 整归坏人，同冰蛙宝鉴源码） */
export function evilTier(score: number): OwnerTier {
  if (score <= 0) return '大善人';
  if (score <= 10) return '好人';
  if (score <= 100) return '坏人';
  return '大恶人';
}

/** 在线状态中文（profile.last_action.status） */
export function onlineZh(status: string): string {
  if (status === 'Online') return '在线';
  if (status === 'Idle') return '闲置';
  if (status === 'Offline') return '离线';
  return '未知';
}

/** v1 /user/{id}?selections=profile,personalstats 响应 → 卖家档案归一化；畸形 / 错误体返回 null */
export function parseOwnerProfile(json: unknown, ownerId: number): BazaarOwnerProfile | null {
  if (!json || typeof json !== 'object') return null;
  const j = json as Record<string, unknown>;
  if (j.error) return null;
  const st = (j.status && typeof j.status === 'object' ? j.status : {}) as Record<string, unknown>;
  const la = (j.last_action && typeof j.last_action === 'object' ? j.last_action : {}) as Record<string, unknown>;
  const ps = (j.personalstats && typeof j.personalstats === 'object' ? j.personalstats : {}) as Record<string, unknown>;
  const enemies = num(j.enemies);
  const friends = num(j.friends);
  const mugged = num(ps.moneymugged);
  const bountiesReceived = num(ps.bountiesreceived);
  const score = enemies != null && friends != null
    ? evilScore(enemies, friends, mugged ?? 0, bountiesReceived ?? 0)
    : null;
  return {
    ownerId,
    name: typeof j.name === 'string' ? j.name : '',
    level: num(j.level),
    online: typeof la.status === 'string' ? la.status : '',
    onlineTs: num(la.timestamp),
    state: typeof st.state === 'string' ? st.state : '',
    enemies,
    friends,
    mugged,
    bountiesReceived,
    score,
    tier: score != null ? evilTier(score) : null,
  };
}
