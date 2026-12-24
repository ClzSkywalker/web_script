// weav3r 官方 API 客户端（lib/deals 域内，独立于 Torn 的 core/api.ts）
// 架构决策 A1：weav3r 是另一域名、另一套限速主体（按 IP）、无 key 也能用——复用的是 core/api 的「模式」
// （60s 窗口 + chrome.storage.session 共享计数 + Web Locks 临界区），不是代码。
// 端点与限额以 OpenAPI spec 为准（2026-12-08 实测 https://weav3r.dev/openapi-spec.json + 真实响应探针）：
//   · filler（?filler=1）：独立计数，匿名 600/分、注册 key 2000/分；返回 ≤10 条最便宜挂单（仅 price/quantity）
//   · 完整查询：与 /traders 共享计数，限额随 limit 分档——limit 1–10 → 60/分（key 120/分）、默认 100 → 15/分
//     本客户端恒用 limit=10（最便宜 10 条足够触发层与卡片展示）
//   · 自压上限 = 官方限额的 90%：filler 540/1800、完整查询 54/108（匿名/注册 key）——同一份窗口计数，准入阈值不同
//   · 公开读端点服务端缓存 TTL 30–180s（路由而异）——本域轮询下限 60s、手动刷新 60s 内复用缓存（F2 #5）
//   · 429 带 Retry-After；未知 key 401 且不消耗匿名额度；404 = Item not found（物品 ID 无效，O7 已核）
//   · /api/health 被 Cloudflare WAF 硬拦（403「Sorry, you have been blocked」，2026-12-08 实测；同域根路径同样被拦，
//     /api/marketplace/* 正常）——不做探活，存活由本轮首个 filler 响应的错误分类承担
// 凭据：请求 credentials:'include' 让浏览器自动带 cf_clearance（A3）；注册 key 走 X-API-Key 头（spec 支持，
// 不进 URL 查询串，避免落入对方访问日志）。不读取、不导出任何 Cookie。
import { linkedAbortSignal } from '../utils/fetch';
import { webLocks } from '../core/locks';
import { createLocalStore, type LocalStore } from '../core/localStore';
import { fillerGapFor, fullGapFor, W3B_BASE } from './types';

const WINDOW_MS = 60_000;
const FETCH_TIMEOUT_MS = 15_000;

/** weav3r 注册 key（独立于 Torn key；A4）。备份凭据域经 lib/app/credentialsBackup.ts 的 cred.w3bKey 镜像同步。
 *  2026-12-24 用户决定：key 的增删只能走设置页（lib/stores/settings.ts saveW3bKey），轮询/请求层一律不得写本 store。 */
export const w3bKeyStore: LocalStore = createLocalStore('w3bKey', 'tcm.w3bKey');

// ── 401 运行时回落（2026-12-24 用户决定：401 不清 key，key 本体保留）─────────────
// 收到 401 只记录一个带 TTL 的「停发」状态：TTL 内后续请求不带 X-API-Key，改走匿名额度
// 与匿名节拍；TTL 到点自动重试 key——真失效会再次 401 再次停发（提醒由 poller 节流），
// 上游误报 / 临时故障则自动恢复注册额度。停发时刻存 chrome.storage.session（跨上下文一致，
// 浏览器会话结束天然复位重试）；拿不到 session 存储的环境（单测 / 老浏览器）回退本模块变量。
const KEY_SUSPEND_SHARED = 'deals:keySuspendedUntil';
const KEY_SUSPEND_TTL_MS = 10 * 60_000;
export const w3bKeySuspendDeps = { now: (): number => Date.now() };
let keySuspendLocal = 0;

/** 重置停发状态（单测用；生产不需要——TTL 自会到期） */
export function _resetW3bKeySuspend(): void {
  keySuspendLocal = 0;
}

async function readKeySuspendedUntil(): Promise<number> {
  const st = sessionStore();
  if (!st) return keySuspendLocal;
  return st.get(KEY_SUSPEND_SHARED).then((v) => {
    const shared = (v[KEY_SUSPEND_SHARED] as number) || 0;
    return Math.max(keySuspendLocal, shared);
  }).catch(() => keySuspendLocal);
}

/** 401 后停发 key（key 本体不动）：TTL 内请求改走匿名额度，到期自动重试 */
export async function markW3bKeyUnauthorized(): Promise<void> {
  const until = Math.max(keySuspendLocal, w3bKeySuspendDeps.now() + KEY_SUSPEND_TTL_MS);
  keySuspendLocal = until;
  const st = sessionStore();
  if (!st) return;
  try {
    const cur = await st.get(KEY_SUSPEND_SHARED);
    const prev = (cur[KEY_SUSPEND_SHARED] as number) || 0;
    if (until > prev) await st.set({ [KEY_SUSPEND_SHARED]: until });
  } catch { /* 写不进共享状态：仅本上下文停发，TTL 后自会重试 */ }
}

/** 当前是否处于 401 停发期（UI 展示与测试用） */
export async function w3bKeySuspendedUntil(): Promise<number> {
  return readKeySuspendedUntil();
}

/** 实际随请求发送的 key：停发期内返回 null（走匿名额度），key 本体不动。
 *  trim 兜底——configSync / 备份恢复路径原样写入不裁空白，残留空白会被服务端判 Invalid API key。 */
async function effectiveKey(): Promise<string | null> {
  if ((await readKeySuspendedUntil()) > w3bKeySuspendDeps.now()) return null;
  const key = await w3bKeyStore.get();
  return key ? key.trim() || null : null;
}

// ── 错误分类（技术文档 §3.2） ──────────────────────────────────────────────
export type DealsErrorKind =
  | 'cf-challenge'   // 403 + 挑战页：暂停所有桶，弹 weav3r.dev 验证（技术文档 §8）
  | 'rate-limited'   // 429：固定 1 秒挂桶（2026-12-10，不再按 Retry-After）
  | 'not-found'      // 404：物品 ID 无效（实测 {"error":"Item not found"}）→ 标记失效
  | 'unauthorized'   // 401：key 校验失败 → 停发 key（本体保留，10 分钟后自动重试），通知一次
  | 'server'         // 5xx / 其它 HTTP
  | 'network';       // fetch 失败 / 超时

export class DealsApiError extends Error {
  kind: DealsErrorKind;
  retryAfterMs: number | null;
  status: number | null;
  constructor(kind: DealsErrorKind, message: string, opts: { retryAfterMs?: number | null; status?: number | null } = {}) {
    super(message);
    this.name = 'DealsApiError';
    this.kind = kind;
    this.retryAfterMs = opts.retryAfterMs ?? null;
    this.status = opts.status ?? null;
  }
}

// ── 响应形状（OpenAPI spec：MarketplaceItemFiller / 200 oneOf 完整分支；字段实测核对过） ──
export interface W3BFillerListing { price: number; qty: number }
export interface W3BFiller { itemId: number; itemName: string; listings: W3BFillerListing[] }

export interface W3BListing {
  id: number | null;
  sellerId: number | null;    // 可空（spec nullable）：空卖家行不参与去重与提示
  sellerName: string | null;
  qty: number;
  price: number;
  /** last_checked（Unix 秒） */
  checkedAt: number;
  /** content_updated（Unix 秒） */
  updatedAt: number;
}

export interface W3BFull {
  itemId: number;
  itemName: string;
  marketPrice: number | null;
  bazaarAverage: number | null;
  totalCount: number;
  /** generated_at（Unix 秒） */
  generatedAt: number;
  listings: W3BListing[];
}

const num = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) ? v : null);

/** Retry-After：delta-seconds 或 HTTP-date 都要认；异常值返回 null，上限 5 分钟防止上游把桶挂死。 */
export function parseRetryAfterMs(value: string | null | undefined, now = Date.now()): number | null {
  if (!value) return null;
  const s = value.trim();
  if (/^\d+$/.test(s)) {
    const sec = Number(s);
    return Number.isFinite(sec) ? Math.min(sec * 1_000, 300_000) : null;
  }
  const at = Date.parse(s);
  return Number.isFinite(at) ? Math.max(0, Math.min(at - now, 300_000)) : null;
}

/** filler 响应解析（纯函数，vitest 直测） */
export function parseFiller(json: unknown): W3BFiller {
  const o = (json ?? {}) as Record<string, unknown>;
  const rawList = Array.isArray(o.listings) ? o.listings : [];
  const listings = rawList
    .map((l) => ({ price: num((l as Record<string, unknown>)?.price) ?? 0, qty: num((l as Record<string, unknown>)?.quantity) ?? 0 }))
    .filter((l) => l.price > 0);
  return {
    itemId: num(o.item_id) ?? 0,
    itemName: typeof o.item_name === 'string' ? o.item_name : '',
    listings,
  };
}

/** 完整响应解析（纯函数）；player_id ≤0 / 缺失归一化为 null（不参与去重） */
export function parseFull(json: unknown): W3BFull {
  const o = (json ?? {}) as Record<string, unknown>;
  const rawList = Array.isArray(o.listings) ? o.listings : [];
  const listings: W3BListing[] = rawList.map((l) => {
    const r = (l ?? {}) as Record<string, unknown>;
    const pid = num(r.player_id);
    return {
      id: num(r.id),
      sellerId: pid != null && pid > 0 ? pid : null,
      sellerName: typeof r.player_name === 'string' && r.player_name ? r.player_name : null,
      qty: num(r.quantity) ?? 0,
      price: num(r.price) ?? 0,
      checkedAt: num(r.last_checked) ?? 0,
      updatedAt: num(r.content_updated) ?? 0,
    };
  }).filter((l) => l.price > 0);
  return {
    itemId: num(o.item_id) ?? 0,
    itemName: typeof o.item_name === 'string' ? o.item_name : '',
    marketPrice: num(o.market_price),
    bazaarAverage: num(o.bazaar_average),
    totalCount: num(o.total_count) ?? listings.length,
    generatedAt: num(o.generated_at) ?? 0,
    listings,
  };
}

// ── 桶闸门：跨上下文 60s 窗口（chrome.storage.session）+ Web Lock 临界区 + 429 挂起 ──
interface WindowState { t: number[]; sus: number }

type SessionStore = { get(key: string): Promise<Record<string, unknown>>; set(items: Record<string, unknown>): Promise<void> };
function sessionStore(): SessionStore | null {
  const st = (globalThis as { chrome?: { storage?: { session?: SessionStore } } }).chrome?.storage?.session;
  return st && typeof st.get === 'function' && typeof st.set === 'function' ? st : null;
}

function readWin(sharedKey: string, fallback: WindowState): Promise<WindowState> {
  const st = sessionStore();
  if (!st) return Promise.resolve(fallback);
  return st.get(sharedKey).then((v) => {
    const w = v[sharedKey] as WindowState | undefined;
    return w && Array.isArray(w.t) ? { t: w.t.filter((x) => typeof x === 'number'), sus: typeof w.sus === 'number' ? w.sus : 0 } : fallback;
  }).catch(() => fallback);
}

function writeWin(sharedKey: string, st: WindowState): Promise<void> {
  const s = sessionStore();
  if (!s) return Promise.resolve();
  return s.set({ [sharedKey]: st }).catch(() => { /* 写不进共享窗口：仅本地计数节流 */ });
}

function withLock(name: string, fn: () => Promise<void>): Promise<void> {
  const locks = webLocks();
  if (typeof locks?.request !== 'function') return fn();
  return locks.request(name, fn);
}

/** 窗口计数降到 cap 以下的时刻（绝对时间戳）。t 为窗口内时间戳，已按时间升序。
 *  需滑出的条数 = t.length − cap + 1（恰好降到 cap−1），对应索引 `t.length − cap`。
 *  并发在途请求会超发：只等 t[0] 滑出时计数可能仍 ≥ cap，闸门会连续拒绝。 */
export function windowDrainAt(t: number[], cap: number, now: number): number {
  const sorted = [...t].sort((a, b) => a - b);
  const idx = Math.max(0, sorted.length - Math.max(1, cap));
  return Math.max((sorted[idx] ?? now) + WINDOW_MS + 50, now + 50);
}

export interface AdmitResult { ok: boolean; waitMs: number; suspended: boolean }

/** 一个限速桶。tryAdmit 非阻塞给出「放行 / 等多久」——调用方（poller）据此决定中止本轮而不是抱着锁干等。
 *  cap 由调用方按「匿名 / 注册 key」档位传入：同一份窗口计数，准入阈值不同。 */
export class BucketGate {
  private fallback: WindowState = { t: [], sus: 0 };
  _deps = { now: () => Date.now() };
  /** 本上下文内的 read-modify-write 串行队列：无 Web Locks 的环境（单测 / 老浏览器）也要保证
   *  并发 tryAdmit / suspendUntil 不丢更新；有 Web Locks 时是额外的本地串行，跨上下文互斥仍由
   *  withLock 负责（这里在 Web Lock 临界区内排队，不与它嵌套抢锁，不会死锁）。 */
  private serial: Promise<unknown> = Promise.resolve();

  private serialize<T>(fn: () => Promise<T>): Promise<T> {
    const run = this.serial.then(fn, fn);
    this.serial = run.then(() => undefined, () => undefined);
    return run;
  }

  constructor(private sharedKey: string, private lockName: string) {}

  async tryAdmit(cap: number): Promise<AdmitResult> {
    const now = this._deps.now();
    let result: AdmitResult = { ok: true, waitMs: 0, suspended: false };
    await withLock(this.lockName, () => this.serialize(async () => {
      const st = await readWin(this.sharedKey, this.fallback);
      if (st.sus > now) {
        result = { ok: false, waitMs: st.sus - now, suspended: true };
        return;
      }
      const t = st.t.filter((x) => now - x < WINDOW_MS);
      if (t.length >= cap) {
        // 超额时（并发在途请求会超发）需等足够多条滑出、计数降到 cap 以下，而不是只等最老一条
        const drainAt = windowDrainAt(t, cap, now);
        result = { ok: false, waitMs: Math.max(drainAt - now, 50), suspended: false };
        return;
      }
      t.push(now);
      this.fallback = { t, sus: st.sus };
      await writeWin(this.sharedKey, { t, sus: st.sus });
    }));
    return result;
  }

  /** 429 / Retry-After：把桶挂起到指定时刻，期间所有请求直接排队不发出（技术文档 §3.1）。
   *  与 tryAdmit 同一把 Web Lock：并发 429 的 readWin→writeWin 不再丢更新/推后挂起终点。 */
  async suspendUntil(ts: number): Promise<void> {
    await withLock(this.lockName, () => this.serialize(async () => {
      const st = await readWin(this.sharedKey, this.fallback);
      const sus = Math.max(st.sus, ts);
      this.fallback = { t: st.t, sus };
      await writeWin(this.sharedKey, { t: st.t, sus });
    }));
  }

  async usage(): Promise<number> {
    const now = this._deps.now();
    const st = await readWin(this.sharedKey, this.fallback);
    return st.t.filter((x) => now - x < WINDOW_MS).length;
  }

  async suspendedUntil(): Promise<number> {
    return (await readWin(this.sharedKey, this.fallback)).sus;
  }

  /** 「下一槽位真的可用」的时刻（挂起结束点与窗口排空点取大者）；未阻塞返回 0。
   *  挂起只写 sus、不清窗口时间戳：429 前的突发会占满 60s 窗口，挂起结束后本地闸门仍在拦截——
   *  状态行倒计时与下一拍调度都必须按这个时刻算，否则「倒计时归零了请求却不发」。 */
  async blockedUntil(cap: number): Promise<number> {
    const now = this._deps.now();
    const st = await readWin(this.sharedKey, this.fallback);
    if (st.sus > now) return st.sus;
    const t = st.t.filter((x) => now - x < WINDOW_MS);
    if (t.length >= cap) return windowDrainAt(t, cap, now);
    return 0;
  }
}

// 自压上限 = 官方限额的 90%（匿名 / 注册 key）。单设备独占 IP 时留 10% 给抖动与 429
// 官方：filler 600/2000、小页完整查询 60/120
export const FILLER_CAP_ANON = 540;
export const FILLER_CAP_KEY = 1800;
export const FULL_CAP_ANON = 54;
export const FULL_CAP_KEY = 108;

export const fillerCapFor = (hasKey: boolean): number => (hasKey ? FILLER_CAP_KEY : FILLER_CAP_ANON);
export const fullCapFor = (hasKey: boolean): number => (hasKey ? FULL_CAP_KEY : FULL_CAP_ANON);

export const fillerGate = new BucketGate('deals:win:filler', 'tci:deals-gate-filler');
export const fullGate = new BucketGate('deals:win:full', 'tci:deals-gate-full');

// ── 起始节拍器（pacer，v0.19）───────────────────────────────────────────────
// 窗口闸门只限总量不限速率：并发 worker 的请求起始间隔 ≈ RTT÷并发，20 请求/秒级别的突发
// 会撞上游更短窗口的限速规则（429 频发）。这里按桶强制最小起始间隔（types.ts 的 gap 常量），
// 并发只用于掩盖 RTT，实际吞吐 = 1/gap。单扫描者由 Web Locks 选举保证，节拍状态只在本上下文生效。
const paceDeps = { now: () => Date.now() };
const paceLast: Record<'filler' | 'full', number> = { filler: 0, full: 0 };

/** 占下一个节拍槽位，返回需等待的毫秒（槽位在调用时即登记，等完再发请求）。
 *  暴露 _deps/_reset 供单测注入时钟。 */
export const pacer = {
  _deps: paceDeps,
  _reset(): void { paceLast.filler = 0; paceLast.full = 0; },
  slot(kind: 'filler' | 'full', gapMs: number): number {
    const now = paceDeps.now();
    const start = Math.max(now, paceLast[kind] + gapMs);
    paceLast[kind] = start;
    return start - now;
  },
};

const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));

/** 先占节拍槽位（等到位），再过窗口闸门——窗口时间戳贴真实发送时刻。 */
async function paceThenAdmit(kind: 'filler' | 'full', gate: BucketGate, cap: number, gapMs: number): Promise<void> {
  const wait = pacer.slot(kind, gapMs);
  if (wait > 0) await sleep(wait);
  await admitOrThrow(gate, cap);
}

// ── HTTP 层 ────────────────────────────────────────────────────────────────
interface RawResponse { status: number; json: unknown; retryAfterMs: number | null; cfChallenge: boolean }

async function w3bFetch(path: string, query: string): Promise<RawResponse> {
  const ab = linkedAbortSignal(FETCH_TIMEOUT_MS);
  const key = await effectiveKey();
  const url = `${W3B_BASE}${path}${query}`;
  try {
    const resp = await fetch(url, {
      signal: ab.signal,
      credentials: 'include',                 // A3：浏览器自动带 cf_clearance
      headers: key ? { 'X-API-Key': key } : {},
    });
    const retryAfterMs = parseRetryAfterMs(resp.headers.get('retry-after'));
    const ctype = resp.headers.get('content-type') ?? '';
    const cf = resp.headers.get('cf-mitigated') === 'challenge' || (ctype.includes('text/html'));
    if (resp.status === 429) throw new DealsApiError('rate-limited', 'weav3r 限速（429），挂起 1 秒后重试', { retryAfterMs, status: 429 });
    if (resp.status === 401) {
      await markW3bKeyUnauthorized();       // 2026-12-24：不清 key，停发 10 分钟后自动重试
      throw new DealsApiError('unauthorized', 'weav3r key 校验失败（401），暂改匿名额度', { status: 401 });
    }
    if (resp.status === 404) throw new DealsApiError('not-found', '物品不存在（404 Item not found）', { status: 404 });
    if (resp.status === 403) {
      throw new DealsApiError(cf ? 'cf-challenge' : 'server', cf ? 'Cloudflare 挑战（403）' : `HTTP 403`, { status: 403 });
    }
    if (!resp.ok) throw new DealsApiError('server', `HTTP ${resp.status} ${resp.statusText}`, { status: resp.status });
    let json: unknown = null;
    try { json = await resp.json(); } catch { throw new DealsApiError('cf-challenge', '响应不是 JSON（疑似挑战页）'); }
    return { status: resp.status, json, retryAfterMs, cfChallenge: false };
  } catch (e) {
    if (e instanceof DealsApiError) throw e;
    const err = e as Error;
    throw new DealsApiError('network', err.name === 'AbortError' ? '请求超时（15 秒无响应）' : (err.message || '网络错误'));
  } finally {
    ab.clear();
  }
}

// ── 端点 ───────────────────────────────────────────────────────────────────
/** 闸门拒绝（自压窗口满 / 桶挂起）也抛 rate-limited，但 status 为 null——poller 据此区分「真收到 429」与「本地闸门拒绝」。 */
async function admitOrThrow(gate: BucketGate, cap: number): Promise<void> {
  const r = await gate.tryAdmit(cap);
  if (!r.ok) {
    throw new DealsApiError('rate-limited',
      r.suspended ? 'weav3r 桶因 429 挂起中' : 'weav3r 自压窗口已满（本轮中止）',
      { retryAfterMs: r.waitMs });
  }
}

/** 监控层探针（filler 桶）。404 = 物品无效；429/挂起抛 DealsApiError。 */
export async function fetchFiller(itemId: number): Promise<W3BFiller> {
  const key = await effectiveKey();
  await paceThenAdmit('filler', fillerGate, fillerCapFor(!!key), fillerGapFor(!!key));
  const r = await w3bFetch(`/marketplace/${itemId}`, '?filler=1');
  return parseFiller(r.json);
}

/** 触发层完整查询（full 桶，limit=10 小页档 60/分）。恒取最便宜 10 条。 */
export async function fetchFull(itemId: number): Promise<W3BFull> {
  const key = await effectiveKey();
  await paceThenAdmit('full', fullGate, fullCapFor(!!key), fullGapFor(!!key));
  const r = await w3bFetch(`/marketplace/${itemId}`, '?limit=10&sortField=price&sortDirection=asc');
  return parseFull(r.json);
}

/** 近 60s 两桶用量（状态行显示 + 配额自适应判据）。
 *  suspendedUntil（v0.19 起为「blockedUntil」口径）= 真的能恢复请求的时刻：
 *  挂起结束点与窗口排空点取大——挂起结束后窗口仍满时，倒计时如实继续走，不再显示假恢复。 */
export async function bucketUsage(): Promise<{ filler: number; full: number; fillerCap: number; fullCap: number; hasKey: boolean; suspendedUntil: number }> {
  const key = await effectiveKey();
  const [filler, full, sus, fullSus, fillerBlocked, fullBlocked] = await Promise.all([
    fillerGate.usage(), fullGate.usage(), fillerGate.suspendedUntil(), fullGate.suspendedUntil(),
    fillerGate.blockedUntil(fillerCapFor(!!key)), fullGate.blockedUntil(fullCapFor(!!key)),
  ]);
  return {
    filler, full,
    fillerCap: fillerCapFor(!!key), fullCap: fullCapFor(!!key), hasKey: !!key,
    suspendedUntil: Math.max(sus, fullSus, fillerBlocked, fullBlocked),
  };
}

/** 距离「真的能发下一个请求」还有多少毫秒：两桶的挂起结束点与窗口排空点取最大，未阻塞返回 0。
 *  页面调度（scanNow 下一拍对齐）与状态行倒计时共用这个口径。 */
export async function nextResumeWaitMs(now = Date.now()): Promise<number> {
  const key = await effectiveKey();
  const [fillerBlocked, fullBlocked] = await Promise.all([
    fillerGate.blockedUntil(fillerCapFor(!!key)),
    fullGate.blockedUntil(fullCapFor(!!key)),
  ]);
  return Math.max(0, Math.max(fillerBlocked, fullBlocked) - now);
}

/** 429 后挂桶。weav3r 按 IP 限速，不分桶，所以两桶一起挂。
 *  2026-12-10 用户指定：不再按 Retry-After 等待（原实现 max(Retry-After, 5s)），固定 1 秒后恢复；
 *  连续 429 会按秒重试并再次挂起，由 60s 窗口闸门兜住总量。 */
export async function suspendBuckets(): Promise<void> {
  const until = Date.now() + 1_000;
  await fillerGate.suspendUntil(until);
  await fullGate.suspendUntil(until);
}

export interface W3bKeyValidation {
  ok: boolean;
  /** 失败原因分类：设置页据此决定「可保存」还是「稍后重试」。 */
  kind?: 'invalid' | 'rate-limited' | 'network' | 'http';
  error?: string;
}

/** 注册 key 校验（设置页保存前用）：对真实端点发一次 limit=1 小页请求，401 = key 无效。
 *  未注册/拼错的 key 官方不消耗匿名额度（spec 明文），所以这次探测是安全的。
 *  错误文案一律由本函数给出，不把上游/网络原始 message 拼进 UI toast。 */
export async function validateW3bKey(key: string): Promise<W3bKeyValidation> {
  const r = await fullGate.tryAdmit(FULL_CAP_KEY);
  if (!r.ok) {
    return { ok: false, kind: 'rate-limited', error: r.suspended ? '限速挂起中，稍后再试' : '限速窗口满，稍后再试' };
  }
  const ab = linkedAbortSignal(FETCH_TIMEOUT_MS);
  try {
    const resp = await fetch(`${W3B_BASE}/marketplace/206?limit=1`, {
      credentials: 'include',
      headers: { 'X-API-Key': key },
      signal: ab.signal,
    });
    if (resp.status === 401) return { ok: false, kind: 'invalid', error: 'key 无效（401：未在 weav3r 注册，或拼写有误）' };
    if (!resp.ok) return { ok: false, kind: 'http', error: `HTTP ${resp.status}` };
    return { ok: true };
  } catch (e) {
    const err = e as Error;
    return { ok: false, kind: 'network', error: err.name === 'AbortError' ? '请求超时，稍后再试' : '网络错误，稍后再试' };
  } finally {
    ab.clear();
  }
}
