// Torn Oracle 客户端（飞花域唯一网络出口）
//
// 契约来源：2026-12-04 用真 token 实测（docs/飞花/需求文档.md §3.2）。要点：
//   · 鉴权 `Authorization: Bearer orc_…`；无 token → 401 no_token，失效 → 401 bad_token
//   · CORS 是 `*`，浏览器扩展页可直接 fetch（服务端不按 Origin 白名单），无需内容脚本代取
//   · `X-Oracle-Script-Version` 不强制；带旧版本号只是响应多一个 `X-Oracle-Update: 1`
//   · /forecasts 单国 ~56 KB / ~2.6 s，是全套最重的调用 → 自带缓存与串行闸门
//   · 额度与 Torn 官方接口分开计（不同域名不同服务），但仍然是第三方服务，同样自压
// 合规：只读第三方公开接口（全部 GET）；token 不打日志、只发往本域。存储有两份，都是用户 2026-12-04 的决定（备份模块需求 §1）：
//   · 本体在 chrome.storage.local（模块级缓存 + createLocalStore）
//   · 另由 lib/app/credentialsBackup.ts 镜像成 settings 表的 cred.oracleToken，随备份与配置同步走
import { createLocalStore } from '../core/localStore';
import { defineCache, type CacheApi } from '../core/cache';
import { CACHE_POLICIES } from '../core/cachePolicies';
import { logger } from '../core/log';
import { sleep } from '../utils/async';
import type {
  Country, ExportRow, ForecastBatch, ForecastReason, ItemForecast, RestockBand, Shop,
} from './model';

const log = logger('travel');

export const ORACLE_BASE = 'https://torn-oracle.duckdns.org';
export const ORACLE_ORIGIN_PATTERN = 'https://torn-oracle.duckdns.org/*';
/** 与参考脚本同款的更新提示头（服务端在版本落后时回 1） */
export const UPDATE_HEADER = 'X-Oracle-Update';

/** 飞花页的版本号：请求头带它，服务端据此回更新提示 */
export const TRAVEL_VERSION = '0.1.0';

const TOKEN_STORE = createLocalStore('travel.oracleToken', 'tcm.travelToken');

/** 第三方服务的自压额度：40 次/分（脚本是 30，这里给预测留余量）。
 *  v0.15.5（D27）：串行间隔 1200 → 250 ms —— 参考脚本的 `request()` 没有任何最小间隔，
 *  只靠 429 的 Retry-After 退避；1200 ms 把「打开页面」硬生生拖成 5 秒起。
 *  兜底仍是共享窗口 40 次/分 + 429 退避，250 ms 只防同一 tick 连发。 */
const ORACLE_RATE_CAP = 40;
const ORACLE_MIN_INTERVAL_MS = 250;
const WINDOW_MS = 60_000;
const READ_RETRIES = 2;
const RETRY_DELAY_MS = 700;
/** 按服务端 Retry-After 退避的秒数上限 */
const MAX_RETRY_AFTER_SEC = 60;

export type OracleErrorCode =
  | 'no_token' | 'bad_token' | 'premium_required' | 'rate_limited' | 'busy'
  | 'bad_land_at' | 'bad_travel_type' | 'bad_floor' | 'unknown_country'
  | 'network' | 'timeout' | 'bad_json' | 'http' | 'other';

export class OracleError extends Error {
  code: OracleErrorCode;
  status: number | null;
  /** 服务端给的 allowed / min / max 之类的结构化提示（驱动下拉与参数校验） */
  detail: Record<string, unknown> | null;

  constructor(code: OracleErrorCode, message: string, status: number | null = null,
              detail: Record<string, unknown> | null = null) {
    super(message);
    this.name = 'OracleError';
    this.code = code;
    this.status = status;
    this.detail = detail;
  }
}

const MESSAGES: Record<string, string> = {
  no_token: '需要 Torn Oracle 账号：在设置里用 Torn API key 创建，或粘贴 /token new 得到的 token。',
  bad_token: 'Torn Oracle 不认这个 token 了（可能已被吊销），重新连接一次。',
  premium_required: '这档账号还不能用预测（库存与补货时间照常可用）。',
  rate_limited: 'Torn Oracle 限速了，稍等一下自动重试。',
  busy: 'Torn Oracle 正忙，稍后再试。',
  bad_land_at: '落地时刻必须落在未来几小时内。',
  bad_travel_type: '不认识的旅行方式。',
  bad_floor: '「落地时至少还剩」必须在 0%–95% 之间。',
  unknown_country: '没有这个国家。',
  // 2026-12-04 用户实测：torn-oracle.duckdns.org 在国内直连会被 TLS 重置（curl 000），
  // 必须走代理（开魔法）。Torn 官方接口 api.torn.com 直连就行——所以这两条要分开说清楚，
  // 不然用户会以为整个扩展/账号出问题。
  network: '连不上 Torn Oracle：这个服务要走代理（开魔法）才能访问，Torn 官方接口不受影响。开好代理再重试。',
  timeout: 'Torn Oracle 响应超时：多半是代理（魔法）没开或不稳。开好再重试，别以为数据错了。',
  bad_json: 'Torn Oracle 回了看不懂的内容。',
};

export function friendlyOracle(code: string): string {
  return MESSAGES[code] || 'Torn Oracle 没能回答这个请求。';
}

let cachedToken: string | null = null;
let tokenLoaded = false;
let updateDue = false;

export async function getToken(): Promise<string | null> {
  if (!tokenLoaded) {
    cachedToken = await TOKEN_STORE.get();
    tokenLoaded = true;
  }
  return cachedToken;
}

export async function setToken(value: string | null): Promise<void> {
  const clean = value ? (value.match(/orc_[A-Za-z0-9_-]{20,}/) || [''])[0] : '';
  cachedToken = clean || null;
  tokenLoaded = true;
  await TOKEN_STORE.set(cachedToken);
}

export async function haveToken(): Promise<boolean> {
  return (await getToken()) !== null;
}

// 版本落后标记（updateDue）：服务端在 X-Oracle-Update 回 1 时置位，由 health() 带给设置页

// ── 串行闸门：同一上下文排队，保持最小间隔，并压 40 次/分 ──
let gateQueue: Promise<void> = Promise.resolve();
let lastCall = 0;
const stamps: number[] = [];

function budgetLeft(now: number): number {
  while (stamps.length && now - stamps[0] >= WINDOW_MS) stamps.shift();
  return ORACLE_RATE_CAP - stamps.length;
}

async function gate(): Promise<void> {
  const prev = gateQueue;
  let release!: () => void;
  gateQueue = new Promise<void>((r) => { release = r; });
  await prev;
  try {
    for (;;) {
      const now = Date.now();
      const gap = lastCall + ORACLE_MIN_INTERVAL_MS - now;
      if (gap > 0) { await sleep(gap); continue; }
      if (budgetLeft(now) <= 0) { await sleep(Math.max(stamps[0] + WINDOW_MS - now + 50, 100)); continue; }
      stamps.push(now);
      lastCall = now;
      return;
    }
  } finally {
    release();
  }
}

function mapError(status: number, payload: Record<string, unknown> | null): OracleError {
  const err = (payload && payload.error) as Record<string, unknown> | undefined;
  const raw = err && typeof err.code === 'string' ? err.code : null;
  const code = (raw && (raw in MESSAGES ? raw : 'other')) as OracleErrorCode;
  const text = err && typeof err.message === 'string' ? err.message : null;
  return new OracleError(code, text || friendlyOracle(raw || ''), status, err || null);
}

async function request<T>(path: string, params?: Record<string, string | number | undefined>,
                          opts: { force?: boolean } = {}): Promise<T> {
  const token = await getToken();
  if (!token) throw new OracleError('no_token', friendlyOracle('no_token'));

  const query = new URLSearchParams();
  for (const [k, v] of Object.entries(params || {})) {
    if (v !== undefined && v !== null && `${v}` !== '') query.set(k, String(v));
  }
  const qs = query.toString();
  const url = `${ORACLE_BASE}/api/v1${path}${qs ? '?' + qs : ''}`;

  for (let attempt = 0; attempt <= READ_RETRIES; attempt += 1) {
    if (!opts.force && attempt === 0) {
      const hit = await cacheGet<T>(path, url);
      if (hit !== undefined) return hit;
    }
    await gate();
    let res: Response;
    try {
      res = await fetch(url, {
        headers: {
          Accept: 'application/json',
          Authorization: 'Bearer ' + token,
          'X-Oracle-Script-Version': TRAVEL_VERSION,
        },
        signal: AbortSignal.timeout(30_000),
      });
    } catch (e) {
      const name = (e as Error).name;
      const err = name === 'TimeoutError' || name === 'AbortError'
        ? new OracleError('timeout', friendlyOracle('timeout'))
        : new OracleError('network', friendlyOracle('network'));
      if (attempt < READ_RETRIES) { await sleep(RETRY_DELAY_MS); continue; }
      throw err;
    }

    if (res.headers.get(UPDATE_HEADER) === '1') updateDue = true;

    let payload: Record<string, unknown> | null = null;
    try { payload = (await res.json()) as Record<string, unknown>; } catch { payload = null; }

    if (!res.ok) {
      const err = mapError(res.status, payload);
      if ((err.code === 'rate_limited' || err.code === 'busy') && attempt < READ_RETRIES) {
        // Retry-After 封顶：服务端给个离谱的大数（或被中间设备改写）时，不能让页面挂着一小时等它
        const retry = Math.min(Number(res.headers.get('retry-after')) || 15, MAX_RETRY_AFTER_SEC);
        await sleep(retry * 1000);
        continue;
      }
      log.warn('oracle ' + path + ' failed', err.code, err.message);
      throw err;
    }
    if (!payload) throw new OracleError('bad_json', friendlyOracle('bad_json'), res.status);

    const data = (payload.data !== undefined ? payload.data : payload) as T;
    cachePut(path, url, data);
    return data;
  }
  throw new OracleError('other', friendlyOracle(''));
}

// ── 请求级短缓存（按服务端 Cache-Control 口径：商店 5 s、预测 30 s；其余 60 s）──
// 走公共缓存模块的纯内存策略，TTL 登记在 lib/core/cachePolicies.ts（公共缓存模块 §5：业务不自写内存表、不散写 TTL）。
const REQ_CACHE = {
  shop: defineCache<unknown>('travel:shop', CACHE_POLICIES['travel:shop']),
  forecasts: defineCache<unknown>('travel:forecasts', CACHE_POLICIES['travel:forecasts']),
  other: defineCache<unknown>('travel:request', CACHE_POLICIES['travel:request']),
};

/** 路径 → 用哪一档 TTL（与策略表里的三行一一对应） */
function cacheOf(path: string): CacheApi<unknown> {
  if (path.startsWith('/shop')) return REQ_CACHE.shop;
  if (path.startsWith('/forecasts')) return REQ_CACHE.forecasts;
  return REQ_CACHE.other;
}

/** 新鲜才返回。这里是「省一次请求」，不是降级数据源——过期旧值不当命中（降级快照另有 travel:shelf） */
async function cacheGet<T>(path: string, url: string): Promise<T | undefined> {
  const hit = await cacheOf(path).get(url);
  return hit?.fresh ? (hit.value as T) : undefined;
}

function cachePut(path: string, url: string, value: unknown): void {
  void cacheOf(path).set(url, value);                  // 纯内存策略：同步落 L1，返回的 Promise 立即完成
}

// ── 类型化接口 ──

export interface OracleAccount {
  torn_id: number | null;
  torn_name: string | null;
  premium: boolean;
  setup_done: boolean;
  discord_linked: boolean;
  expires_at: string | null;
}

export interface OracleSettings {
  capacity: number;
  haircut_pct: number;
  travel_type: string;
  end_hours: number;
  landing_aim: string;
  landing_floor: number;
  landing_target: number;
  sell_to: 'players' | 'city' | 'best';
  min_margin: number;
  max_cost: number;
  plan_countries: string[];
  item_types: string[];
  exclude_types: string[];
  extra_slots: number;
  extra_type: string;
}

// 打开页面时不该每次都从零拉一遍（用户 2026-12-04 报"打开好慢"）：国家表 / 账号 / 设置 / 出口排行
// 都是慢变数据，落 IndexedDB 后重开一次只花 0 个闸门时隙；新鲜度仍由 cachePolicies 的 TTL 管。
const countriesCache = defineCache<Country[]>('travel:countries', CACHE_POLICIES['travel:countries']);
const meCache = defineCache<OracleAccount>('travel:me', CACHE_POLICIES['travel:me']);
const settingsCache = defineCache<OracleSettings | null>('travel:settings', CACHE_POLICIES['travel:settings']);
const exportsCache = defineCache<ExportRow[]>('travel:exports', CACHE_POLICIES['travel:exports']);

export function me(force = false) {
  return meCache.getOrLoad('', () => request<OracleAccount>('/me', undefined, { force }), { force })
    .then((hit) => hit.value);
}

export async function settings(force = false): Promise<OracleSettings | null> {
  try {
    const hit = await settingsCache.getOrLoad('', async () => {
      const raw = await request<Record<string, unknown>>('/settings', undefined, { force });
      if (!raw || raw.saved !== true) return null;
      return {
        capacity: Number(raw.capacity) || 0,
        haircut_pct: Number(raw.haircut_pct) || 0,
        travel_type: String(raw.travel_type || 'airstrip'),
        end_hours: Number(raw.end_hours) || 8,
        landing_aim: String(raw.landing_aim || 'auto'),
        landing_floor: Number(raw.landing_floor) || 0,
        landing_target: Number(raw.landing_target) || 0,
        sell_to: (String(raw.sell_to || 'best') as OracleSettings['sell_to']),
        min_margin: Number(raw.min_margin) || 0,
        max_cost: Number(raw.max_cost) || 0,
        plan_countries: Array.isArray(raw.plan_countries) ? raw.plan_countries.map(String) : [],
        item_types: Array.isArray(raw.item_types) ? raw.item_types.map(String) : [],
        exclude_types: Array.isArray(raw.exclude_types) ? raw.exclude_types.map(String) : [],
        extra_slots: Number(raw.extra_slots) || 0,
        extra_type: String(raw.extra_type || 'Flower'),
      };
    }, { force });
    return hit.value ?? null;
  } catch (e) {
    if ((e as OracleError).code === 'no_token' || (e as OracleError).code === 'bad_token') throw e;
    log.warn('oracle settings unavailable', (e as Error).message);
    return null;
  }
}

export async function countries(travel: string, force = false): Promise<Country[]> {
  const hit = await countriesCache.getOrLoad(travel, async () => {
    const data = await request<{ countries?: Country[] }>('/countries', { travel }, { force });
    return data.countries || [];
  }, { force });
  return hit.value;
}

export function shop(code: string, force = false) {
  return request<Shop>('/shop/' + encodeURIComponent(code), undefined, { force });
}

interface RawForecastBatch {
  country?: string;
  horizon_hours?: number;
  land_at?: string | null;
  forecasts?: Record<string, ItemForecast>;
  reasons?: Record<string, ForecastReason>;
  restocks?: Record<string, RestockBand>;
  at_landing?: Record<string, { hit: number; shelf: number | null; wait: boolean }>;
}

/** 落地预测：landAt 传毫秒；不传 = 该物品自己的最佳落地时刻（服务端默认口径） */
export async function forecasts(
  code: string,
  opts: { travel: string; landAt?: number | null; floor: number; target: number; aim?: string },
): Promise<ForecastBatch> {
  const raw = await request<RawForecastBatch>('/forecasts/' + encodeURIComponent(code), {
    travel: opts.travel,
    land_at: opts.landAt ? Math.floor(opts.landAt / 1000) : undefined,
    floor: round2(opts.floor),
    target: round2(opts.target),
    aim: opts.aim || undefined,
  });
  return {
    country: raw.country || code,
    horizon_hours: Number(raw.horizon_hours) || 24,
    land_at: raw.land_at || null,
    forecasts: raw.forecasts || {},
    reasons: raw.reasons || {},
    restocks: raw.restocks || {},
    at_landing: raw.at_landing || {},
  };
}

export async function exports(force = false): Promise<ExportRow[]> {
  const hit = await exportsCache.getOrLoad('', async () => {
    const data = await request<{ exports?: ExportRow[] }>('/exports', undefined, { force });
    return data.exports || [];
  }, { force });
  return hit.value;
}

const round2 = (n: number) => Math.round(n * 100) / 100;

/** 与飞花无关但同域的小工具：账号/版本健康度（设置页显示用） */
export async function health(): Promise<{ haveToken: boolean; premium: boolean | null; updateDue: boolean }> {
  const have = await haveToken();
  if (!have) return { haveToken: false, premium: null, updateDue: updateDue };
  try {
    const account = await me(true);
    return { haveToken: true, premium: !!account.premium, updateDue: updateDue };
  } catch {
    return { haveToken: true, premium: null, updateDue: updateDue };
  }
}

/** 供 UI 显示的额度常数（监控页脚用） */
export const ORACLE_BUDGET = { cap: ORACLE_RATE_CAP, windowMs: WINDOW_MS, minIntervalMs: ORACLE_MIN_INTERVAL_MS };

export function usage(): number {
  const now = Date.now();
  while (stamps.length && now - stamps[0] >= WINDOW_MS) stamps.shift();
  return stamps.length;
}
