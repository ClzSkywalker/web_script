// 悬赏域 · 同目标合并（纯函数，零 I/O）
// 官方 /torn/bounties 每条悬赏一行，同一目标可被多人挂多条悬赏；展示层按 targetId 合并成一行：
// 赏金 = 最高单条 reward（一次命中只能领一条赏金；官方悬赏列表同口径：同一目标多条时显示最高那条）；
// 份数 = Σ quantity（该目标全部悬赏记录的份数合计）；总池子 = Σ reward × quantity（放悬停明细）。
import type { Bounty, BountyStatusInfo } from './types';
import type { FfStat } from '../utils/ffstats';

export interface MergeInputRow {
  b: Bounty;
  st: BountyStatusInfo | undefined;
  remain: number | null;
  ff: FfStat | undefined;
}

export interface MergedBountyRow extends MergeInputRow {
  /** 该目标通过当前过滤的全部悬赏（首条 = b） */
  bounties: Bounty[];
  /** 最高单条赏金 = max(reward)：一次命中只能领一条赏金，默认领最高这条（官方悬赏列表同口径） */
  maxReward: number;
  /** 总池子 = Σ reward × quantity（全部份数打完的总钱） */
  poolReward: number;
  /** 合计份数 = Σ quantity */
  totalQuantity: number;
  /** 最早到期时刻（Unix 秒；0 = 全部未知） */
  earliestUntil: number;
  /** 去重后的事由（展示用，' / ' 连接；全空 = null） */
  reasonText: string | null;
  /** 去重后的挂单人（展示用，匿名 = '匿名'，'、' 连接） */
  listerText: string;
  /** 实名挂单人（排序用；全匿名 / 无 = null → 沉底） */
  listerSort: string | null;
}

function listerLabel(b: Bounty): string {
  if (b.isAnonymous) return '匿名';
  return b.listerName || (b.listerId != null ? `#${b.listerId}` : '未知');
}

/**
 * 按 targetId 合并悬赏行（输入 = 已过滤的逐条行）。
 * - 默认顺序：按最高单条赏金降序（同额保持首次出现顺序，稳定排序）
 * - 状态 / 出院 / 战力 / FF 是目标级数据（同目标各条一致），取首条
 */
export function mergeBountyRows<T extends MergeInputRow>(rows: T[]): MergedBountyRow[] {
  const byTarget = new Map<number, T[]>();
  for (const r of rows) {
    const arr = byTarget.get(r.b.targetId);
    if (arr) arr.push(r); else byTarget.set(r.b.targetId, [r]);
  }
  const out: MergedBountyRow[] = [];
  for (const group of byTarget.values()) {
    const first = group[0];
    let maxReward = 0;
    let poolReward = 0;
    let totalQuantity = 0;
    let earliestUntil = 0;
    const reasons: string[] = [];
    const listers: string[] = [];
    const namedListers: string[] = [];
    for (const r of group) {
      const qty = r.b.quantity > 0 ? r.b.quantity : 1;
      if (r.b.reward > maxReward) maxReward = r.b.reward;
      poolReward += r.b.reward * qty;
      totalQuantity += qty;
      if (r.b.validUntil > 0 && (earliestUntil === 0 || r.b.validUntil < earliestUntil)) earliestUntil = r.b.validUntil;
      const reason = (r.b.reason ?? '').trim();
      if (reason && !reasons.includes(reason)) reasons.push(reason);
      const label = listerLabel(r.b);
      if (!listers.includes(label)) listers.push(label);
      if (!r.b.isAnonymous) {
        const named = r.b.listerName || (r.b.listerId != null ? `#${r.b.listerId}` : '');
        if (named && !namedListers.includes(named)) namedListers.push(named);
      }
    }
    out.push({
      b: first.b,
      st: first.st,
      remain: first.remain,
      ff: first.ff,
      bounties: group.map((r) => r.b),
      maxReward,
      poolReward,
      totalQuantity,
      earliestUntil,
      reasonText: reasons.length ? reasons.join(' / ') : null,
      listerText: listers.join('、'),
      listerSort: namedListers.length ? namedListers.join('、') : null,
    });
  }
  out.sort((a, b) => b.maxReward - a.maxReward);
  return out;
}
