// 悬赏看板 · 展示层纯函数（桌面表格 BountyView 与移动卡片 BountyCards 共用，避免两套口径漂移）。
// 只做字符串/格式化，不碰 DOM 与 store；数值口径与 lib/bounty 的 merge/sort 保持一致。
import { fmtClockAuto, fmtMoney, fmtShort, fmtTimeSecMs, kfmt } from '../../lib/utils/format';
import { regionName } from '../../lib/utils/regions';
import type { Bounty, BountyState, BountyStatusInfo, MergedBountyRow } from '../../lib/bounty';
import type { FfStat } from '../../lib/utils/ffstats';

export function profileUrl(id: number): string { return `https://www.torn.com/profiles.php?XID=${id}`; }
// Torn 已把攻击页从 loader.php 迁到 page.php（旧地址返回 "This endpoint is no longer available"）
export function attackUrl(id: number): string { return `https://www.torn.com/page.php?sid=attack&user2ID=${id}`; }

export function shortMoney(v: number): string { return '$' + kfmt(v); }
export function fullMoney(v: number): string { return fmtMoney(v); }
export function fmtUntil(ts: number): string { return ts > 0 ? fmtClockAuto(ts) : '—'; }

/**
 * 赏金列悬停：主值 = 最高单条赏金（一次命中只能领一条，官方悬赏列表同口径显示最高那条）；
 * 多条时列出每条 + 总池子（Σ reward×quantity）。
 */
export function rewardTitle(r: MergedBountyRow): string {
  const pool = `总池子 ${fullMoney(r.poolReward)}（reward×份数，全部份数打完）`;
  if (r.bounties.length <= 1) {
    return `单次可得 ${fullMoney(r.maxReward)}（×${r.totalQuantity} 份）；${pool}`;
  }
  const parts = r.bounties.map((b) => `${fullMoney(b.reward)}×${b.quantity}`);
  return `${r.bounties.length} 条记录：${parts.join(' + ')}\n最高单条 ${fullMoney(r.maxReward)}（一次命中只领一条赏金，默认领最高这条）；${pool}`;
}

/** 单条悬赏明细行（移动卡片展开区 / 桌面悬停共用同一口径） */
export function bountyDetailLine(b: Bounty): string {
  const who = b.isAnonymous ? '匿名' : (b.listerName || `#${b.listerId ?? '?'}`);
  const exp = b.validUntil > 0 ? fmtUntil(b.validUntil) : '未知';
  return `$${kfmt(b.reward)}×${b.quantity} · ${who} · ${b.reason || '—'} · 到期 ${exp}`;
}

/** 事由 / 挂单 / 到期悬停：逐条列出明细（每条：赏金×份 · 挂单人 · 事由 · 到期） */
export function detailTitle(r: MergedBountyRow): string {
  return r.bounties.map(bountyDetailLine).join('\n');
}

export function fmtRemain(sec: number): string {
  if (sec <= 0) return '已到达';
  const h = Math.floor(sec / 3600);
  const m = Math.floor((sec % 3600) / 60);
  const s = sec % 60;
  if (h > 0) return `${h}h ${m}m`;
  if (m > 0) return `${m}m ${s}s`;
  return `${s}s`;
}

const STATE_LABEL: Record<BountyState, string> = {
  okay: '可行动', hospital: '住院', jail: '监狱', traveling: '飞行中', abroad: '海外', unknown: '未知',
};
export function stateLabel(s: BountyState): string { return STATE_LABEL[s] ?? String(s); }
export function stateClass(s: BountyState): string {
  switch (s) {
    case 'okay': return 'b-green';
    case 'hospital': return 'b-orange';
    case 'jail': return 'b-purple';
    case 'traveling': case 'abroad': return 'b-blue';
    default: return 'b-gray';
  }
}

/** 状态悬停：官方原文，便于排查（不猜语义） */
export function stateTip(st: BountyStatusInfo): string {
  const parts = [st.description || st.raw];
  if (st.details) parts.push(`详情：${st.details}`);
  return parts.filter(Boolean).join('\n');
}

/** 出院 / 出狱倒计时悬停：精确时刻（HH:mm:ss） */
export function dischargeTip(st: BountyStatusInfo): string {
  if (!st.until) return '';
  const label = st.hospital ? '出院时刻' : '解除时刻';
  return `${label} ${fmtTimeSecMs(st.until * 1000)}`;
}

/** 状态列里的地名要短：Torn → 「城内」，其余用中文名 */
export function shortRegion(r: string | null): string {
  if (r == null) return '认不出国家';
  return r === 'Torn' ? '城内' : regionName(r as never);
}

/** 位置文案：飞行中显示「出发 → 目的地」，海外显示城市，城内不重复占位 */
export function locText(st: BountyStatusInfo): string {
  const dest = shortRegion(st.region);
  if (st.location === 'flying') {
    const from = st.origin == null ? '?' : shortRegion(st.origin);
    return `${from} → ${dest}`;
  }
  if (st.location === 'abroad') return dest;
  return '';
}
export function locTip(st: BountyStatusInfo): string {
  if (st.location === 'flying') return '在飞机上（官方不给落地时间）';
  if (st.location === 'abroad') return '已在海外';
  return '在 Torn 城内（含城内医院/监狱）';
}

/* ── 战力 / FF（ffscouter） ── */
export function bsText(ff: FfStat | undefined): string {
  if (!ff || ff.noData || ff.bsEstimate == null) return '—';
  // 优先用服务端给的 bs_estimate_human（它自己的展示口径，如 "900k"）；
  // 本地 fmtShort 只在缺该字段时兜底（"900k" → 会渲染成 "900.0k"，不如服务端形态干净）
  return ff.bsHuman || fmtShort(ff.bsEstimate);
}
export function bsTitle(ff: FfStat | undefined): string {
  if (!ff) return '尚未取到（ffscouter 未收录或未刷新）';
  if (ff.noData || ff.bsEstimate == null) return 'ffscouter 未收录该玩家';
  const human = ff.bsHuman ? `（${ff.bsHuman}）` : '';
  const at = ff.lastUpdated ? ` · 更新于 ${fmtClockAuto(Math.floor(ff.lastUpdated / 1000))}` : '';
  return `战力估算 ${fmtMoney(ff.bsEstimate)}${human}${at}`;
}
export function ffText(ff: FfStat | undefined): string {
  if (!ff || ff.noData || ff.fairFight == null) return '—';
  return String(ff.fairFight);
}
export function ffTitle(ff: FfStat | undefined): string {
  if (!ff) return '尚未取到（ffscouter 未收录或未刷新）';
  if (ff.noData || ff.fairFight == null) return 'ffscouter 未收录该玩家';
  return `FF（fair_fight，由 ffscouter 按你的 key 计算）：${ff.fairFight}`;
}
