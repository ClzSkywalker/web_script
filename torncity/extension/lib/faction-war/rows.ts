// 过滤 / 排序 / CSV（纯函数，Node 可测）
// 排序默认序 = 出院时间升序（在院在前按出院时间、不在院在后）；无数据行在 bs/ff 排序时恒排最后。
import { LOCATION_LABEL, type FactionMemberRow, type SortDir, type SortKey, type TargetsFilters } from './types';
import { REGIONS, regionKey, regionOfRow, type Region } from './region';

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
 * - 住院剩余过滤（hospMin/hospMax 任一端非 null 启用）：不在院（正常）视为剩余 0 分钟，
 *   与住院中成员一起参与区间比较（含两端；只填一端 = 单边阈值）。
 *   因此「0 至 5」/「只填上界 4」都包含正常成员；「只填下界 N>0」只命中住院中剩余 ≥ N 的成员
 * - 地区过滤（region 非 null 启用；入口是分布条的胶囊单选）：成员「人在 / 正飞往 / 住院」的目的地 = 所选地区，
 *   即「开曼群岛」= 已在开曼 + 正飞往开曼 + 在开曼医院住院；与「位置」叠加
 *   （再勾「飞行中」= 只看飞往该地区的）。选「认不出国家」（REGION_UNKNOWN）= 只看海外但状态文本认不出国名的成员
 */
export function filterMembers(rows: FactionMemberRow[], f: TargetsFilters, nowMs = Date.now(), scanned = true): FactionMemberRow[] {
  const q = f.q.trim().toLowerCase();
  return rows.filter((r) => {
    if (scanned && !f.showNoData && r.noData) return false;
    if (q && !r.name.toLowerCase().includes(q) && !String(r.xid).includes(q)) return false;
    if (f.online.length && !f.online.some((v) => v === r.online)) return false;
    if (f.locations.length && !f.locations.includes(r.location)) return false;
    if (f.region != null && regionKey(regionOfRow(r)) !== f.region) return false;
    if (f.revivableOnly && !r.revivable) return false;
    if (f.levelMin != null && r.level < f.levelMin) return false;
    if (f.levelMax != null && r.level > f.levelMax) return false;
    // BS/FF 过滤：无数据（含未收录）视为不满足条件 → 排除（等级来自帮派名册，不受此影响）
    if (f.bsMin != null && (r.bs == null || r.bs < f.bsMin)) return false;
    if (f.bsMax != null && (r.bs == null || r.bs > f.bsMax)) return false;
    if (f.ffMin != null && (r.ff == null || r.ff < f.ffMin)) return false;
    if (f.ffMax != null && (r.ff == null || r.ff > f.ffMax)) return false;
    if (f.hospMin != null || f.hospMax != null) {
      const rem = hospRemainingSec(r, nowMs) ?? 0;        // 不在院 = 正常可打，视为剩余 0 分钟
      if (rem < (f.hospMin ?? 0) * 60) return false;
      if (f.hospMax != null && rem > f.hospMax * 60) return false;
    }
    return true;
  });
}

// ── 地区分组 / 分布统计（统计条与分组标题行共用同一份汇总）──

/** 单个地区的汇总 */
export interface RegionSummary {
  count: number;      // 成员数：人在 / 正飞往 / 住院 该地区都算同一地区
  flying: number;     // 在飞（正飞往该地区，落地后才可攻击）
  hospital: number;   // 住院中（在该地区医院且剩余时间 > 0）
  active: number;     // 在线 + 闲置
  ff2: number;        // FF ≥ 2（非弱目标）
  ffData: number;     // 有 ffscouter 数据的人数（ff2 的分母）
}

/** 地区分组：汇总 + 该组成员 */
export interface RegionGroup extends RegionSummary {
  region: Region | null;          // null = 海外但认不出国家
  rows: FactionMemberRow[];
}

function summarize(rows: FactionMemberRow[], nowMs: number): RegionSummary {
  const s = { count: rows.length, flying: 0, hospital: 0, active: 0, ff2: 0, ffData: 0 };
  for (const r of rows) {
    if (r.state === 'Traveling') s.flying++;
    const rem = hospRemainingSec(r, nowMs);
    if (rem != null && rem > 0) s.hospital++;
    if (r.online === 'Online' || r.online === 'Idle') s.active++;
    if (r.ff != null) {
      s.ffData++;
      if (r.ff >= 2) s.ff2++;
    }
  }
  return s;
}

/**
 * 按地区分组：顺序同 REGIONS，认不出国家的排最后；只返回有成员的地区。
 * 组内保持传入顺序（= 当前排序）——排序照常生效，分组只负责「谁和谁挨在一起」。
 */
export function regionGroups(rows: FactionMemberRow[], nowMs = Date.now()): RegionGroup[] {
  const by = new Map<Region | null, FactionMemberRow[]>();
  for (const r of rows) {
    const rg = regionOfRow(r);
    const arr = by.get(rg);
    if (arr) arr.push(r); else by.set(rg, [r]);
  }
  const out: RegionGroup[] = [];
  for (const rg of [...REGIONS, null] as Array<Region | null>) {
    const g = by.get(rg);
    if (g) out.push({ region: rg, rows: g, ...summarize(g, nowMs) });
  }
  return out;
}

/**
 * 地区分布（统计条用）：12 个目的地全列出（没人的记 0）——位置固定，不随人数变化跳动；
 * 认不出国家的有人才列在最后。
 */
export function regionDistribution(rows: FactionMemberRow[], nowMs = Date.now()): Array<{ region: Region | null; summary: RegionSummary }> {
  const by = new Map(regionGroups(rows, nowMs).map((g) => [g.region, g] as const));
  const one = (region: Region | null): { region: Region | null; summary: RegionSummary } => {
    const g = by.get(region);
    const zero: RegionSummary = { count: 0, flying: 0, hospital: 0, active: 0, ff2: 0, ffData: 0 };
    return { region, summary: g ? { count: g.count, flying: g.flying, hospital: g.hospital, active: g.active, ff2: g.ff2, ffData: g.ffData } : zero };
  };
  const out = REGIONS.map(one);
  if (by.has(null)) out.push(one(null));
  return out;
}

/** 汇总文案（统计条悬停 / 分组标题行共用） */
export function regionSummaryText(s: RegionSummary): string {
  return `在飞 ${s.flying} · 住院 ${s.hospital} · 在线/闲置 ${s.active} · FF≥2 ${s.ff2} 人 / ${s.ffData} 人有数据`;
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
