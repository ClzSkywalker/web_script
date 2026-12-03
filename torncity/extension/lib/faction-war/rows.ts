// 过滤 / 排序 / CSV（纯函数，Node 可测）
// 排序默认序 = 出院时间升序（在院在前按出院时间、不在院在后）；无数据行在 bs/ff 排序时恒排最后。
import { LOCATION_LABEL, type FactionMemberRow, type SortDir, type SortKey, type TargetsFilters } from './types';

const ONLINE_ORDER = ['Online', 'Idle', 'Offline'];

/** 住院剩余秒数（不在院 → null；已过出院时间 → 0） */
export function hospRemainingSec(r: FactionMemberRow, nowMs = Date.now()): number | null {
  if (!r.hospital || !r.hospitalUntil) return null;
  return Math.max(0, r.hospitalUntil - nowMs / 1000);
}

/**
 * 过滤（需求 §4，全部可叠加）：
 * - 未收录成员默认隐藏（showNoData=true 才显示）；但仅在已阅兵（scanned=true）时生效——
 *   阅兵前全员都标记 noData，此时不做未收录隐藏，避免表格全空
 * - 住院剩余过滤（hospMin/hospMax 任一端非 null 启用）语义与冰蛙宝鉴一致：仅显示「住院中」
 *   且剩余分钟落在区间内的成员（含两端；只填一端 = 单边阈值）
 */
export function filterMembers(rows: FactionMemberRow[], f: TargetsFilters, nowMs = Date.now(), scanned = true): FactionMemberRow[] {
  const q = f.q.trim().toLowerCase();
  return rows.filter((r) => {
    if (scanned && !f.showNoData && r.noData) return false;
    if (q && !r.name.toLowerCase().includes(q) && !String(r.xid).includes(q)) return false;
    if (f.online.length && !f.online.some((v) => v === r.online)) return false;
    if (f.locations.length && !f.locations.includes(r.location)) return false;
    if (f.revivableOnly && !r.revivable) return false;
    if (f.levelMin != null && r.level < f.levelMin) return false;
    if (f.levelMax != null && r.level > f.levelMax) return false;
    // BS/FF 过滤：无数据（含未收录）视为不满足条件 → 排除（等级来自帮派名册，不受此影响）
    if (f.bsMin != null && (r.bs == null || r.bs < f.bsMin)) return false;
    if (f.bsMax != null && (r.bs == null || r.bs > f.bsMax)) return false;
    if (f.ffMin != null && (r.ff == null || r.ff < f.ffMin)) return false;
    if (f.ffMax != null && (r.ff == null || r.ff > f.ffMax)) return false;
    if (f.hospMin != null || f.hospMax != null) {
      const rem = hospRemainingSec(r, nowMs);
      if (rem == null) return false;                      // 不在院 → 被住院过滤隐藏（冰蛙同款）
      if (rem < (f.hospMin ?? 0) * 60) return false;
      if (f.hospMax != null && rem > f.hospMax * 60) return false;
    }
    return true;
  });
}

function sortVal(r: FactionMemberRow, key: SortKey): number | null {
  switch (key) {
    case 'bs': return r.bs;
    case 'ff': return r.ff;
    case 'level': return r.level;
    case 'lastActionTs': return r.lastActionTs;
    default: return null;
  }
}

/** 默认序（key=null 或 dir=0）：在院在前按出院时间升序，不在院按 XID 升序 */
export function defaultOrder(rows: FactionMemberRow[]): FactionMemberRow[] {
  return [...rows].sort((a, b) => {
    const ah = a.hospitalUntil > 0, bh = b.hospitalUntil > 0;
    if (ah !== bh) return ah ? -1 : 1;
    if (ah) return a.hospitalUntil - b.hospitalUntil;
    return a.xid - b.xid;
  });
}

/** 三态排序（dir 1=升 2=降）：null 值（无数据/不在院）恒排最后；稳定键 = XID */
export function sortMembers(rows: FactionMemberRow[], key: SortKey | null, dir: SortDir): FactionMemberRow[] {
  if (!key || !dir) return defaultOrder(rows);
  const sign = dir === 1 ? 1 : -1;
  const byXid = (a: FactionMemberRow, b: FactionMemberRow) => a.xid - b.xid;
  return [...rows].sort((a, b) => {
    if (key === 'hospitalUntil') {
      const ah = a.hospitalUntil > 0, bh = b.hospitalUntil > 0;
      if (ah !== bh) return ah ? -1 : 1;                  // 在院者总在前（空值靠后）
      if (!ah) return byXid(a, b);
      return sign * (a.hospitalUntil - b.hospitalUntil);
    }
    if (key === 'name') return sign * a.name.localeCompare(b.name, 'zh') || byXid(a, b);
    if (key === 'online') {
      return sign * (ONLINE_ORDER.indexOf(a.online) - ONLINE_ORDER.indexOf(b.online)) || byXid(a, b);
    }
    const av = sortVal(a, key), bv = sortVal(b, key);
    if (av == null && bv == null) return byXid(a, b);
    if (av == null) return 1;                             // 无数据恒排最后
    if (bv == null) return -1;
    return sign * (av - bv) || byXid(a, b);
  });
}

/** CSV 行构建（当前筛选全集；住院剩余为导出时刻值） */
export function buildCsvRows(rows: FactionMemberRow[], nowMs = Date.now()): { headers: string[]; data: unknown[][] } {
  const headers = ['名字', 'XID', '等级', '职位', '在线', '状态', '位置', '住院剩余(s)', 'BS估算', 'FF', '最后行动(s)', '可复活', 'BS更新时间'];
  const data = rows.map((r) => [
    r.name, r.xid, r.level, r.position, r.online, r.state || r.statusDesc,
    LOCATION_LABEL[r.location] ?? '',
    hospRemainingSec(r, nowMs) ?? '',
    r.bs ?? '', r.ff ?? '', r.lastActionTs,
    r.revivable ? '是' : '否',
    r.ffUpdatedAt ? new Date(r.ffUpdatedAt).toISOString() : '',
  ]);
  return { headers, data };
}
