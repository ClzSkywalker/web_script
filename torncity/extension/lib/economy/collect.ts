// 经济收益模块 · 采集（需求 §5.2 / §9）
// 本文件 = 日志通道的 L0 引擎（fetch / save / read / coverage）；何时抓、抓哪段、抓完通知谁的
// 编排已收敛到日志公共模块 lib/loghub（docs/common/日志公共模块-技术方案.md）。
// key = 主 key（fetchLogs 走 API.getKey()；读日志须 Full Access 且勾选 user → log），
// 快照（钱/净资产/累计量）同为业务 key。两条都经 core/api 的串行限速客户端，只访问 api.torn.com。
import { API, ApiError } from '../core/api';
import { CONFIG } from '../core/config';
import { DB, getSetting, setSetting } from '../core/db';
import { logger } from '../core/log';
import { addCoverage, coverageGaps, createSerialQueue, normalizeCoverage, type Coverage } from './coverage';
import type { EconSnapshot, RawLogEntry } from './types';

const log = logger('economy');

interface LogResponse {
  log?: RawLogEntry[];
  _metadata?: { links?: { prev?: string | null }; nanostamp?: string };
}

const V2_PREFIX = CONFIG.API_BASE + '/v2';

/** 官方 prev 链接是绝对 URL；转成 API.v2 需要的 path（去掉 host 前缀），key 由客户端统一追加 */
function toV2Path(url: string): string {
  return url.startsWith(V2_PREFIX) ? url.slice(V2_PREFIX.length) : url;
}

function friendly(e: unknown): string {
  if (e instanceof ApiError) {
    if (e.code === 16) return '日志 key 权限不足：需要 Full Access 且勾选 user → log';
    if (e.code === 2) return '日志 key 无效';
    return e.message;
  }
  return (e as Error).message;
}

/**
 * 拉取 [from, to] 区间日志（按 prev 游标向过去翻页）。
 * 实测：活跃账号约 290 条/天，每页 100 条。
 */
export async function fetchLogs(
  from: number, to: number,
  onProgress?: (info: { pages: number; fetched: number }) => void,
  maxPages = 120,
): Promise<RawLogEntry[]> {
  const r = await fetchLogsPaged(from, to, onProgress, maxPages);
  return r.entries;
}

/** 同 fetchLogs，但额外告诉你「是否翻到了底」——覆盖表只认翻到底（或被页数上限截断）的部分 */
async function fetchLogsPaged(
  from: number, to: number,
  onProgress?: (info: { pages: number; fetched: number }) => void,
  maxPages = 120,
  signal?: AbortSignal,
): Promise<{ entries: RawLogEntry[]; pages: number; exhausted: boolean; cancelled: boolean }> {
  const key = await API.getKey();
  if (!key) throw new Error('未配置 API key（设置页）');

  const out: RawLogEntry[] = [];
  let path: string | null = `/user/log?from=${from}&to=${to}&limit=100`;
  let pages = 0;
  while (path && pages < maxPages) {
    // 协作式取消：每页之间看一眼信号，被取消就停在页边界（不让半页数据冒充「翻到底」）
    if (signal?.aborted) return { entries: out, pages, exhausted: false, cancelled: true };
    let j: LogResponse;
    try {
      j = await API.v2(path);
    } catch (e) {
      // 退避只有一个责任人：core/api 对 code 5 已退避重试 5 次后抛 RATE。
      // 这里再 catch 一次继续会变成无上限循环（pages 不递增、maxPages 拦不住）——直接上报。
      throw new Error(friendly(e));
    }
    const batch = Array.isArray(j.log) ? j.log : [];
    out.push(...batch);
    pages += 1;
    onProgress?.({ pages, fetched: out.length });
    const prev = j._metadata?.links?.prev ?? null;
    if (!prev || !batch.length) { path = null; break; }   // 翻到底：整段可信
    // 不再额外 sleep：API.v2 的串行时隙（1000ms）已是节流，这里再睡一次会把每页变成 2s
    path = toV2Path(prev);
  }
  log.debug(`拉取日志 ${out.length} 条 / ${pages} 页`);
  return { entries: out, pages, exhausted: !path, cancelled: false };
}

/** 校验当前 key 能否读日志（须 Full Access；Limited key 会返回 error 16） */
export async function checkLogAccess(): Promise<{ ok: boolean; error?: string; sample?: string }> {
  try {
    const j: LogResponse = await API.v2('/user/log?limit=1');
    const first = (j.log ?? [])[0];
    return { ok: true, sample: first ? `${first.details.category} · ${first.details.title}` : '（近期无日志）' };
  } catch (e) {
    return { ok: false, error: friendly(e) };
  }
}

export interface StoredLogRow {
  id: string;
  ts: number;
  /** 官方日志类型 id（details.id）；v0.6.8 及更早的缓存行没有这个字段，分类时按标题回查 */
  typeId?: number;
  title: string;
  category: string;
  data: Record<string, unknown>;
  params?: Record<string, unknown>;
}

/**
 * 原始日志落库（按 id upsert，可重复采集）。
 * 返回**真正新增**的行数（不是传入行数）：抓取带重叠余量后每轮都会重抓几行已存日志，
 * 用 entries.length 当「新增」会让提示虚报（「已抓取 100 条」其实一条新的都没有）。
 */
export async function saveLogs(entries: RawLogEntry[]): Promise<number> {
  await DB.init();
  if (!entries.length) return 0;
  const db = DB.db;
  if (!db) throw new Error('IndexedDB 未初始化');
  // 同一批里重复 id 只算一条（官方分页理论上不会重，但重叠抓取会让相邻两轮各带一条）
  const uniq = new Map<string, RawLogEntry>();
  for (const e of entries) uniq.set(e.id, e);

  // 先查已存在的 id（一只只读事务内一次性发出全部 count），再写
  const existing = await new Promise<Set<string>>((resolve, reject) => {
    const tx = db.transaction('econ_log', 'readonly');
    const os = tx.objectStore('econ_log');
    const hits = new Set<string>();
    for (const id of uniq.keys()) {
      const req = os.count(id);
      req.onsuccess = () => { if (req.result > 0) hits.add(id); };
    }
    tx.oncomplete = () => resolve(hits);
    tx.onerror = () => reject(tx.error ?? new Error('日志查重失败'));
    tx.onabort = () => reject(tx.error ?? new Error('日志查重中止'));
  });

  await new Promise<void>((resolve, reject) => {
    const tx = db.transaction('econ_log', 'readwrite');
    const os = tx.objectStore('econ_log');
    for (const e of uniq.values()) {
      os.put({
        id: e.id,
        ts: e.timestamp,
        typeId: e.details?.id ?? 0,
        title: e.details?.title ?? '',
        category: e.details?.category ?? '',
        data: e.data ?? {},
        params: e.params ?? {},
      });
    }
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error ?? new Error('日志写入失败'));
    tx.onabort = () => reject(tx.error ?? new Error('日志写入中止'));
  });
  let added = 0;
  for (const id of uniq.keys()) if (!existing.has(id)) added += 1;
  return added;
}

/** 读取本地日志（闭区间）：优先走 v6 的 ts 索引区间扫描，索引缺失时退回全表过滤 */
export async function readLogs(from: number, to: number): Promise<StoredLogRow[]> {
  await DB.init();
  const db = DB.db;
  if (!db) throw new Error('IndexedDB 未初始化');
  const store = db.transaction('econ_log', 'readonly').objectStore('econ_log');
  if (!store.indexNames.contains('ts')) {
    const all = await DB.getAll<StoredLogRow>('econ_log');
    return all.filter((r) => r && r.ts >= from && r.ts <= to).sort((a, b) => a.ts - b.ts);
  }
  const rows = await new Promise<StoredLogRow[]>((resolve, reject) => {
    const out: StoredLogRow[] = [];
    const req = store.index('ts').openCursor(IDBKeyRange.bound(from, to));
    req.onsuccess = () => {
      const cur = req.result;
      if (!cur) { resolve(out); return; }
      out.push(cur.value as StoredLogRow);
      cur.continue();
    };
    req.onerror = () => reject(req.error ?? new Error('日志读取失败'));
  });
  return rows.sort((a, b) => a.ts - b.ts);
}

const COVERAGE_KEY = 'econ:coverage';

/** 已完整抓取的时间段（见 coverage.ts） */
export async function readCoverage(): Promise<Coverage[]> {
  try {
    const v = await getSetting<Coverage[]>(COVERAGE_KEY);
    return Array.isArray(v) ? normalizeCoverage(v) : [];
  } catch {
    return [];
  }
}

async function writeCoverage(list: Coverage[]): Promise<void> {
  await DB.init();
  await setSetting(COVERAGE_KEY, normalizeCoverage(list));
}

/** 覆盖表写入串行化：两个区间的补抓同时进行时，各自持一份旧快照会互相吞掉对方记的区间 */
const coverageQueue = createSerialQueue();

/** 记入若干段已完整抓取的区间——在队列内重新读取，合并而不是覆盖 */
async function commitCoverage(segments: Coverage[]): Promise<void> {
  if (!segments.length) return;
  await coverageQueue(async () => {
    let list = await readCoverage();
    for (const s of segments) list = addCoverage(list, s);
    await writeCoverage(list);
  });
}

/**
 * 抓取起点回退的重叠余量（秒）。
 * 覆盖表是「抓完就把这段记到窗口末端」，若官方日志入库有秒级延迟，延迟到达的那几条会落在
 * 已标记为「已抓」的区间里，从此**永远补不回来**（缺口只按覆盖表算，不会重看已覆盖段）。
 * 所以每轮把抓取起点往回退一段：多抓到的行按 id upsert 无害，通常也就多 0–3 条、仍是 1 页。
 * 10 分钟 = 5 分钟后台闹钟的两倍周期，足够吃掉常见入库延迟。
 */
export const FETCH_OVERLAP_SEC = 600;

/**
 * 一轮翻页实际覆盖到的区间：翻到底 = 整段可信；被页数上限或取消打断 = 只认翻过的那一段
 * （官方 prev 游标严格向前连续，所以「从最早一条往前 + 到 gap.to」一定都是这次抓到的）。
 */
export function fetchedSegment(
  gap: { from: number; to: number },
  r: { entries: { timestamp: number }[]; exhausted: boolean },
): Coverage | null {
  if (r.exhausted) return { from: gap.from, to: gap.to, ts: Date.now() };
  if (!r.entries.length) return null;
  const oldest = Math.min(...r.entries.map((e) => e.timestamp));
  return { from: Math.max(gap.from, oldest - 1), to: gap.to, ts: Date.now() };
}

export interface EnsureResult {
  /** API 返回的行数（含重叠余量重抓到的旧行，**不等于**新增） */
  fetched: number;
  /** 真正新入库的行数——提示「新增 x 条」与「要不要重算」都该用它 */
  saved: number;
  pages: number;
  /** 本次处理的缺口段数 */
  gaps: number;
  /** true = 撞到页数上限提前停下（还有缺口没补完） */
  stopped: boolean;
  /** true = 被新的补抓取消（切区间导致），已抓到的页照常入库、已翻完的段照常记覆盖 */
  cancelled: boolean;
}

/**
 * 补齐 [from, to]：只抓覆盖表里缺的那几段（新到旧），抓完记入覆盖表。
 * force = 忽略覆盖表、整段重抓（手动「重抓本区间」用）。
 * signal = 协作式取消：只在页与页之间生效，取消时已入库的数据与已翻完的覆盖段都保留。
 */
export async function ensureLogs(
  from: number,
  to: number,
  opts: {
    maxPages?: number;
    force?: boolean;
    signal?: AbortSignal;
    onProgress?: (info: { pages: number; fetched: number }) => void;
  } = {},
): Promise<EnsureResult> {
  const maxPages = opts.maxPages ?? 120;
  const signal = opts.signal;
  const coverage = await readCoverage();
  const gaps = opts.force ? [{ from, to }] : coverageGaps(coverage, { from, to });
  if (!gaps.length) return { fetched: 0, saved: 0, pages: 0, gaps: 0, stopped: false, cancelled: false };

  let fetched = 0, saved = 0, pages = 0, stopped = false, cancelled = false;
  for (const gap of gaps) {
    if (signal?.aborted) { cancelled = true; break; }
    const left = maxPages - pages;
    if (left <= 0) { stopped = true; break; }
    // 起点回退重叠余量（见 FETCH_OVERLAP_SEC）：延迟入库的日志落在上一轮已覆盖的区间里，不回退就永远抓不到。
    // 只回退到本次请求的窗口起点为止——窗口外的东西不该由这一轮负责。
    const fetchFrom = Math.max(from, gap.from - FETCH_OVERLAP_SEC);
    const r = await fetchLogsPaged(fetchFrom, gap.to, (info) => {
      opts.onProgress?.({ pages: pages + info.pages, fetched: fetched + info.fetched });
    }, left, signal);
    pages += r.pages;
    fetched += r.entries.length;
    saved += await saveLogs(r.entries);
    // 翻到底 → 整段可信；被页数上限或取消打断 → 只认翻过的那段（翻页严格向前连续）
    const seg = fetchedSegment(gap, r);
    if (seg) await commitCoverage([seg]);
    if (r.cancelled) { cancelled = true; break; }
    if (!r.exhausted) { stopped = true; break; }
    if (r.pages >= left) stopped = true;
  }
  await setSetting('econ:lastSync', Date.now());
  return { fetched, saved, pages, gaps: gaps.length, stopped, cancelled };
}

/** 每日快照（底账）：现金各池 + 净资产 + 关键累计量 */
export async function collectSnapshot(date = todayUtc()): Promise<EconSnapshot> {
  const [money, networth, stats] = await Promise.all([
    API.v2('/user/money').catch(() => null),
    API.v2('/user/networth').catch(() => null),
    API.v2('/user/personalstats?cat=trading&cat=other&cat=investments').catch(() => null),
  ]);
  const snap: EconSnapshot = {
    date,
    ts: Math.floor(Date.now() / 1000),
    money: money ?? undefined,
    networth: networth ?? undefined,
    personalstats: stats ?? undefined,
  };
  await DB.init();
  await DB.put('econ_snapshot', snap);
  return snap;
}

export function todayUtc(): string {
  return new Date().toISOString().slice(0, 10);
}
