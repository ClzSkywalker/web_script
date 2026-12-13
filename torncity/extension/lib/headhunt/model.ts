// 挖人域 · 纯计算（排序 / 覆盖率 / 预估 / 图标映射 / 文案 / CSV）——技术文档 §7 / §8
// 约束：不读 DOM、不读 DB、不读时间以外的全局状态，Node 可单测。
import type { Candidate, CompanyFilter, CompanyRef, CustomFilter, ResultRow, SysFilter } from './types';

const HOUR = 3600_000;
const DAY = 24 * HOUR;

/**
 * 官方状态图标 sprite：id N 固定在 x=(N-1)*18 的位置（1636 = 18*90+16，实测 91 格全部有图）。
 * 图标由 Torn 官方 sprite 提供，本地打包在 public/icons/torn-status.svg，运行时不请求 torn.com。
 */
export const ICON_SPRITE_PITCH = 18;

/** 图标 id → sprite 的 x 偏移（px，取负即为 background-position-x） */
export function iconOffset(id: number): number {
  const n = Math.floor(Number(id));
  return Number.isFinite(n) && n > 0 ? (n - 1) * ICON_SPRITE_PITCH : 0;
}

/** 「Level 100」→ 100；其它图标返回 null（sprite 里的等级格子数字是写死的 100，真实等级要自己画） */
export function iconLevel(icon: { title?: string }): number | null {
  const m = /^level\s+(\d+)/i.exec(String(icon?.title ?? ''));
  const n = m ? Number(m[1]) : NaN;
  return Number.isFinite(n) && n > 0 ? n : null;
}

/** 任职天数本地换算：缓存里的天数 + 经过天数（缓存多旧都准） */
export function tenureDays(daysAtFetch: number | null, fetchedAt: number, now = Date.now()): number | null {
  if (daysAtFetch == null) return null;
  return Math.max(0, Math.floor(daysAtFetch + (now - fetchedAt) / DAY));
}

/** 最后活跃（分钟）；未知返回 null，UI 显示「—」 */
export function lastActiveMinutes(tsSeconds: number | null, now = Date.now()): number | null {
  const ts = Number(tsSeconds);
  if (!Number.isFinite(ts) || ts <= 0) return null;
  return Math.max(0, Math.floor((now / 1000 - ts) / 60));
}

/** 覆盖率（0..1）；分母无效返回 0，不除零 */
export function coverage(scanned: number, total: number): number {
  if (!Number.isFinite(scanned) || !Number.isFinite(total) || total <= 0) return 0;
  return Math.min(1, Math.max(0, scanned / total));
}

export interface EstimateInput {
  /** 可枚举的候选人数（公司档：Σhired；搜索档：total） */
  total: number;
  /** 已经核验过、0 请求可复用的人数 */
  pooledCount: number;
  /** 每人请求数（1 = 只查 hof；2 = job+hof；3 = job+hof+profile） */
  perPerson: number;
  /** 期望命中数 */
  maxResults: number;
  /** 预计通过率（历史观测，缺省 0.2） */
  passRate?: number;
  /** 公司档的公司数（每家 1 请求拿名单）；搜索档传 0 */
  companies?: number;
  /** 时长上限（ms），用于估算覆盖 */
  maxDurationMs: number;
  /** 观测值：平均每家公司能核验到多少人（缺省按候选总数/公司数均摊） */
  perCompany?: number;
}

export interface EstimateResult {
  people: number;
  requests: number;
  minutes: number;
  /** 预计覆盖比例（0..1） */
  coverage: number;
}

/**
 * 预估（与 demo 同一套口径）：先算凑够 maxResults 大约要核验多少人，
 * 再按时长上限截断，最后换算请求数与分钟数。
 */
export function estimateScan(i: EstimateInput): EstimateResult {
  const passRate = Math.min(1, Math.max(i.passRate ?? 0.2, 0.02));
  const fresh = Math.max(0, i.total - i.pooledCount);
  const need = Math.ceil(i.maxResults / passRate);
  // 公司数只算「凑够命中需要扫的那几家」，不是把整个行业都算进去
  const perCompany = i.perCompany && i.perCompany > 0 ? i.perCompany : null;
  const companiesNeeded = perCompany
    ? Math.min(i.companies ?? 0, Math.max(1, Math.ceil(need / perCompany)))
    : (i.companies ?? 0);
  const budgetPeople = Math.floor((i.maxDurationMs / 1200 - companiesNeeded) / Math.max(1, i.perPerson));
  const people = Math.max(0, Math.min(need, fresh, budgetPeople));
  const requests = Math.max(0, companiesNeeded) + people * Math.max(1, i.perPerson);
  return {
    people,
    requests,
    minutes: Math.max(1, Math.round((requests * 1.2) / 60)),
    coverage: coverage(people, Math.max(1, i.total)),
  };
}

/** 公司快照行（行业快照的最小字段集） */
export interface CompanyRowLike {
  id: number;
  name: string;
  rating: number;
  hired: number;
}

/**
 * 公司层筛选（唯一口径）：星级区间 → 范围（全行业 / 指定公司）→ 有员工。
 * 视图与扫描器都调它，避免「界面改了条件、扫描还用旧列表」这类漂移（v0.15 修的 bug）。
 */
export function filterCompanies(all: CompanyRowLike[], f: CompanyFilter): CompanyRef[] {
  const lo = Math.min(f.starsMin, f.starsMax);
  const hi = Math.max(f.starsMin, f.starsMax);
  const picked = new Set(f.companyIds);
  return all
    .filter((r) => r.rating >= lo && r.rating <= hi && (r.hired ?? 0) > 0)
    .filter((r) => f.scope !== 'picked' || picked.size === 0 || picked.has(r.id))
    .map((r) => ({ id: r.id, name: r.name, rating: r.rating, hired: r.hired }));
}

/** 公司档扫描顺序：星级↓ → 任职↓ → 最后活跃↑（只决定先查谁，不影响谁达标） */
export function sortCompanyCandidates<T extends Pick<Candidate, 'rating' | 'tenureDays' | 'lastActive'>>(list: T[]): T[] {
  return list.slice().sort((a, b) => {
    const r = (b.rating ?? 0) - (a.rating ?? 0);
    if (r !== 0) return r;
    const t = (b.tenureDays ?? -1) - (a.tenureDays ?? -1);
    if (t !== 0) return t;
    return (a.lastActive ?? Number.POSITIVE_INFINITY) - (b.lastActive ?? Number.POSITIVE_INFINITY);
  });
}

/**
 * 「已点私信」标记的清理（当天有效 + 容量上限）：floor 之前的一律丢，容量按最旧淘汰。
 * 纯函数供 store 与单测共用；标记只是视觉提示，丢一条不影响任何过滤逻辑。
 */
export function prunePitched(
  m: Record<number, number>, floorMs: number, cap = 500,
): Record<number, number> {
  const keep = Object.entries(m)
    .map(([k, ts]) => ({ id: Number(k), ts: Number(ts) }))
    .filter((e) => Number.isInteger(e.id) && e.id > 0 && Number.isFinite(e.ts) && e.ts >= floorMs)
    .sort((a, b) => a.ts - b.ts)
    .slice(-cap);
  const out: Record<number, number> = {};
  for (const e of keep) out[e.id] = e.ts;
  return out;
}

/** 当天有效的下界：本地时区的今天 00:00 */
export function dayStartMs(now = Date.now()): number {
  const d = new Date(now);
  d.setHours(0, 0, 0, 0);
  return d.getTime();
}

/** 结果表排序；dir 1 = 升序，-1 = 降序；缺失值永远排在后面 */
export function sortRows(rows: ResultRow[], key: string, dir: 1 | -1): ResultRow[] {
  const pick = (r: ResultRow): number | string => {
    // 「最后活跃」列 key 与字段名不同名（列 key lastActive → 字段 lastActiveTs）——
    // 此前直接按 key 取值拿到 undefined，表头点「最后活跃」排序一直无效（全 NaN 原序）
    const v = key === 'lastActive' ? r.lastActiveTs : (r as unknown as Record<string, unknown>)[key];
    return typeof v === 'string' ? v.toLowerCase() : Number(v ?? Number.NaN);
  };
  return rows.slice().sort((a, b) => {
    const va = pick(a);
    const vb = pick(b);
    const aNaN = typeof va === 'number' && Number.isNaN(va);
    const bNaN = typeof vb === 'number' && Number.isNaN(vb);
    if (aNaN && bNaN) return 0;
    if (aNaN) return 1;
    if (bNaN) return -1;
    if (va === vb) return 0;
    return (va > vb ? 1 : -1) * dir;
  });
}

/** 私聊文案（只写剪贴板，不发送；红线见需求 §0.1） */
export function buildPitch(r: ResultRow): string {
  const where = r.jobKind === 'system' && r.jobName
    ? `做 ${r.jobName}`
    : r.companyName
      ? `在 ${r.companyName}${r.position ? ` 做 ${r.position}` : ''}`
      : '找工作';
  return `Hi ${r.name}，看到你目前${where}。我们公司在招人，收入和培训都不错，有兴趣了解一下吗？`;
}

export const CSV_HEADER = [
  'id', 'name', 'ws', 'wsAt', 'jobKind', 'jobName', 'company', 'position',
  'tenure', 'level', 'age', 'dailyXan', 'streak', 'lastActiveMin', 'note',
].join(',');

function csvCell(v: unknown): string {
  if (v == null) return '';
  const s = String(v);
  return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

export function toCsv(rows: ResultRow[]): string {
  const lines = rows.map((r) => [
    r.playerId, r.name, r.ws, new Date(r.wsAt).toISOString(), r.jobKind, r.jobName,
    r.companyName, r.position, r.tenure, r.level, r.age, r.xan, r.streak,
    r.lastActiveTs != null ? lastActiveMinutes(r.lastActiveTs) : null, r.note,
  ].map(csvCell).join(','));
  return [CSV_HEADER, ...lines].join('\n');
}

export interface RunDiffEntry {
  playerId: number;
  /** new = 这次新出现；gone = 上次有这次没有；ws = WS 变了；mine = 已是我司员工 */
  tag: 'new' | 'gone' | 'ws' | 'mine';
  ws?: number;
  delta?: number;
}

export interface RunDiff {
  entries: RunDiffEntry[];
  byPlayer: Map<number, RunDiffEntry>;
  summary: { added: number; removed: number; wsUp: number; wsDown: number; joinedMine: number };
}

/**
 * 两次运行的差异：新人 / 消失 / WS 变化 / 已入职。
 * 以 playerId 对齐（不是按名字），mine 来自我司员工快照。
 */
export function diffRuns(prev: ResultRow[], next: ResultRow[], mine: Set<number>): RunDiff {
  const entries: RunDiffEntry[] = [];
  const byPlayer = new Map<number, RunDiffEntry>();
  const prevMap = new Map(prev.map((r) => [r.playerId, r]));
  const nextMap = new Map(next.map((r) => [r.playerId, r]));

  for (const r of next) {
    if (mine.has(r.playerId)) {
      const e: RunDiffEntry = { playerId: r.playerId, tag: 'mine', ws: r.ws };
      entries.push(e);
      byPlayer.set(r.playerId, e);
      continue;
    }
    const before = prevMap.get(r.playerId);
    if (!before) {
      const e: RunDiffEntry = { playerId: r.playerId, tag: 'new', ws: r.ws };
      entries.push(e);
      byPlayer.set(r.playerId, e);
      continue;
    }
    const delta = r.ws - before.ws;
    if (delta !== 0) {
      const e: RunDiffEntry = { playerId: r.playerId, tag: 'ws', ws: r.ws, delta };
      entries.push(e);
      byPlayer.set(r.playerId, e);
    }
  }

  for (const r of prev) {
    if (nextMap.has(r.playerId)) continue;
    const e: RunDiffEntry = { playerId: r.playerId, tag: 'gone', ws: r.ws };
    entries.push(e);
    byPlayer.set(r.playerId, e);
  }

  return {
    entries,
    byPlayer,
    summary: {
      added: entries.filter((e) => e.tag === 'new').length,
      removed: entries.filter((e) => e.tag === 'gone').length,
      wsUp: entries.filter((e) => e.tag === 'ws' && (e.delta ?? 0) > 0).length,
      wsDown: entries.filter((e) => e.tag === 'ws' && (e.delta ?? 0) < 0).length,
      joinedMine: entries.filter((e) => e.tag === 'mine').length,
    },
  };
}

/** +12.3k / −4.1k */
export function fmtDelta(v: number): string {
  const a = Math.abs(v);
  const s = a >= 1e6 ? (a / 1e6).toFixed(1) + 'm' : a >= 1e3 ? Math.round(a / 1e3) + 'k' : String(Math.round(a));
  return (v > 0 ? '+' : '−') + s;
}

/** 第几页（搜索档 25 人/页，用于进度里的「已翻 X 页」） */
export function pagesScanned(verified: number, baseline: number): number {
  return Math.ceil(Math.max(0, verified - baseline) / 25);
}

/** 系统条件指纹（断点续扫的 cursor 按它分桶，§6.4） */
export function sysFingerprint(sys: SysFilter, custom: CustomFilter): string {
  const payload = JSON.stringify({ sys, ban: custom.banJobs, wsMin: custom.wsMin, wsMax: custom.wsMax });
  let h = 0;
  for (let i = 0; i < payload.length; i++) h = (h * 31 + payload.charCodeAt(i)) | 0;
  return (h >>> 0).toString(36);
}
