// Torn API 客户端：串行时隙 + 错误码 5 退避 + 60 秒共享用量窗口 —— 与旧 js/core/api.js 行为等价
// 时隙取 CONFIG.MIN_REQUEST_INTERVAL_MS（v0.15.5 起 250ms，防同一 tick 突发；数值只在 config.ts 维护），
// 真正兜底的是「60s 共享窗口 60 次」（RATE_LIMIT_SHARED_CAP）+ 错误码 5 退避。
// 计数口径：官方限速按「账号每分钟」算（该账号所有 key 合计），不按上下文算。多个扩展页（popup/全屏标签）
// 与 SW 各持一份内存计数会叠加，所以 60s 窗口通过 chrome.storage.session 共享（见 _gate），
// 且闸门临界区用 Web Locks（同起源跨标签页）串行化——否则两个标签页可能同时读到「窗口还有空位」并各发一个，
// 把自压上限打穿。本扩展自压到 60 次/分，其余额度留给同账号的其它工具。
// 合规：仅访问 api.torn.com（manifest host_permissions 硬约束）；只读 selections
// 变更：死代码 API.keyInfo() 已剔除；key 读写拆至 keyStorage.ts
import { CONFIG, API_ERROR_KINDS, type ApiErrorKind } from './config';
import { sleep } from '../utils/async';
import { linkedAbortSignal } from '../utils/fetch';
import { chromeApi } from './chrome';
import { storageGetKey, storageSetKey } from './keyStorage';
import { webLocks } from './locks';
import { logger } from './log';

const log = logger('api');

export type TornJson = Record<string, any>;

const WINDOW_MS = 60_000;
const SHARED_WINDOW_KEY = 'api:reqWindow';
/** 跨标签页闸门锁名（chrome-extension:// 同起源共享；SW 与所有扩展页抢同一把） */
const GATE_LOCK = 'tci:api-gate';

/**
 * 在 Web Lock 内执行闸门临界区。
 * Web Locks 在同起源的任何浏览上下文（扩展页、SW）间互斥；没有该 API 时直接执行（单上下文语义）。
 */
function withGateLock(fn: () => Promise<void>): Promise<void> {
  const locks = webLocks();
  if (typeof locks?.request !== 'function') return fn();
  return locks.request(GATE_LOCK, fn);
}

interface SessionStore {
  get(key: string): Promise<Record<string, unknown>>;
  set(items: Record<string, unknown>): Promise<void>;
}

/** chrome.storage.session：扩展页与 SW 共享（内容脚本/本地预览没有 → 退回各上下文内存） */
function sessionStore(): SessionStore | null {
  const st = (globalThis as { chrome?: { storage?: { session?: SessionStore } } }).chrome?.storage?.session;
  return st && typeof st.get === 'function' && typeof st.set === 'function' ? st : null;
}

export class ApiError extends Error {
  kind: ApiErrorKind;
  code: number | null;
  constructor(kind: ApiErrorKind, code: number | null, message: string) {
    super(message);
    this.name = 'ApiError';
    this.kind = kind;
    this.code = code ?? null;
  }
}

type Category = 'company' | 'torn' | 'user' | 'key' | 'faction';

export const API = {
  _key: null as string | null,
  _lastCall: 0,
  _window: [] as number[],           // 「近 60s 请求时间戳」的本地镜像（usage() 显示用；由 _gate 随共享窗口刷新）
  _gateQueue: Promise.resolve<void>(undefined),   // 闸门排队链：同一上下文同一时刻只放一个进去
  /** 依赖注入点（单测用假时钟/假等待；生产即真实实现） */
  _deps: { sleep: (ms: number) => sleep(ms), now: () => Date.now() },
  onRateLimit: null as null | ((waitSeconds: number, retry: number, maxRetries: number) => void),

  async getKey(): Promise<string | null> {
    if (this._key) return this._key;
    this._key = await storageGetKey();
    return this._key;
  },

  async setKey(key: string | null): Promise<void> {
    this._key = key || null;
    await storageSetKey(this._key);
  },

  /** 近 60 秒已发请求数（本地镜像：本上下文每次请求前后都会刷新成共享窗口） */
  usage(): number {
    const now = this._deps.now();
    this._window = this._window.filter((t) => now - t < WINDOW_MS);
    return this._window.length;
  },

  /** 近 60 秒真实请求数（跨 popup/SW 的共享口径，与闸门同一份数据）。
   *  顶栏用它而不是本地镜像：另一个上下文在跑时本地镜像会停在旧值，看起来像「卡住不动」。 */
  async usageShared(): Promise<number> {
    const full = (await this._readWindow()).filter((t) => this._deps.now() - t < WINDOW_MS);
    this._window = full;
    return full.length;
  },

  /** 读共享窗口（跨 popup/SW）；无 session 存储时退回本上下文内存 */
  async _readWindow(): Promise<number[]> {
    const st = sessionStore();
    if (!st) return this._window;
    try {
      const v = (await st.get(SHARED_WINDOW_KEY))[SHARED_WINDOW_KEY];
      return Array.isArray(v) ? v.filter((t): t is number => typeof t === 'number') : [];
    } catch {
      return this._window;
    }
  },

  /** 唯一的限速闸门：串行时隙 + 跨上下文 60s 窗口 + 跨标签页互斥，同一上下文内排队放行。
   *  为什么排队而不是「各自 sleep」：窗口饱和时若每个调用者各自算出同一段等待并各自睡过去，
   *  醒来会同时发车形成一个突刺（实测 120 个并发调用者能在一瞬间全部放出）。排队后同一时刻
   *  只有一个调用者在闸门里，它读到的窗口一定是上一个请求刚写下的最新值。 */
  async _gate(): Promise<void> {
    const prev = this._gateQueue;
    let release!: () => void;
    this._gateQueue = new Promise<void>((r) => { release = r; });
    await prev;
    try {
      // 临界区在 Web Lock 里跑：同起源的其它扩展页/后台标签页/ SW 会排队，不会同时读到同一个空位。
      // 无 Web Locks 的环境（Node 单测、老浏览器）退回原来的上下文内排队语义。
      await withGateLock(() => this._gateCritical());
    } finally {
      release();
    }
  },

  /** 闸门临界区：串行时隙 + 共享窗口读-改-写（必须在 GATE_LOCK 内执行） */
  async _gateCritical(): Promise<void> {
    for (;;) {
      const now = this._deps.now();
      const full = (await this._readWindow())
        .filter((t) => now - t < WINDOW_MS)
        .sort((a, b) => a - b);
      // 串行间隔从「上一次真正发车」算起（不是从入闸时刻算起）：否则等过窗口的调用者
      // 一放行就会紧跟上一个请求零间隔发车，形成两连发。共享窗口的是其它标签页也可能刚发过车，
      // 所以取「本上下文 _lastCall」与「窗口里最新一条」的较大者——跨标签页同样保持最小间隔。
      const last = full.length ? full[full.length - 1] : 0;
      const gap = Math.max(this._lastCall, last) + CONFIG.MIN_REQUEST_INTERVAL_MS - now;
      if (gap > 0) { await this._deps.sleep(gap); continue; }

      if (full.length >= CONFIG.RATE_LIMIT_SHARED_CAP) {
        // 窗口满：等最老一条滑出 60s 后重新判一次，绝不带着满窗口硬发
        await this._deps.sleep(Math.max(full[0] + WINDOW_MS - now + 50, 50));
        continue;
      }

      full.push(now);
      this._lastCall = now;
      this._window = full;
      const st = sessionStore();
      if (st) {
        try { await st.set({ [SHARED_WINDOW_KEY]: full }); } catch { /* 写不进共享窗口：仅本地计数节流 */ }
      }
      return;
    }
  },

  async _fetchJson(url: string): Promise<TornJson> {
    const ab = linkedAbortSignal(CONFIG.FETCH_TIMEOUT_MS);
    try {
      const resp = await fetch(url, { signal: ab.signal });
      if (!resp.ok) throw new ApiError(API_ERROR_KINDS.HTTP, null, `HTTP ${resp.status} ${resp.statusText}`);
      return await resp.json();
    } catch (e) {
      if (e instanceof ApiError) throw e;
      const err = e as Error;
      throw new ApiError(API_ERROR_KINDS.NETWORK, null,
        err.name === 'AbortError' ? '请求超时（15 秒无响应，api.torn.com 直连较慢或不可达）' : (err.message || '网络错误'));
    } finally {
      ab.clear();
    }
  },

  /** v1 统一请求入口 */
  async raw(category: Category, selections: string, idOrPath: string | number | null = '', keyOverride: string | null = null): Promise<TornJson> {
    const key = keyOverride || await this.getKey();
    if (!key) throw new ApiError(API_ERROR_KINDS.NO_KEY, null, '未配置 API key');
    // idOrPath 仅作路径段（/user/{id}/ 等）；query 参数一律由本客户端内部拼装，不透传外部串
    //（旧版对含 '=' 或 '&' 前缀的 extra 会静默丢弃，是语义陷阱——v0.5.6 收窄为纯路径段）
    const mid = idOrPath == null || idOrPath === '' ? '' : `/${idOrPath}`;
    const url = `${CONFIG.API_BASE}/${category}${mid}/?selections=${selections}&key=${encodeURIComponent(key)}&comment=TornCompanyHelper`;
    return this._request(url);
  },

  /** v2 端点：path 形如 /company/profile
   *  keyOverride：走另一把 key（如经济收益的日志 key，user → log 需 Full Access）；
   *  仍复用同一套串行限速与错误码映射，不绕过合规层。 */
  async v2(path: string, keyOverride: string | null = null): Promise<TornJson> {
    const key = keyOverride || await this.getKey();
    if (!key) throw new ApiError(API_ERROR_KINDS.NO_KEY, null, '未配置 API key');
    const sep = path.includes('?') ? '&' : '?';
    const url = `${CONFIG.API_BASE}/v2${path}${sep}key=${encodeURIComponent(key)}&comment=TornCompanyHelper`;
    return this._request(url);
  },

  /** 限速请求核心：串行闸门 + 错误码 5 退避 + 网络快速失败 */
  async _request(url: string): Promise<TornJson> {
    let rateRetries = 0, netRetries = 0, lastErr: Error | null = null;
    for (;;) {
      await this._gate();            // 串行时隙（CONFIG.MIN_REQUEST_INTERVAL_MS）+ 跨上下文 60s 窗口，排队放行（官方按账号计，不按上下文）

      let j: TornJson | null = null;
      try {
        log.debug('GET', url.replace(/^https:\/\/api\.torn\.com/, '').replace(/key=[^&]+/, 'key=***'));
        j = await this._fetchJson(url);
      } catch (e) { lastErr = e as Error; }

      if (j) {
        if (!j.error) return j;
        const code = Number(j.error.code);
        if (code === 5) {
          rateRetries++;
          if (rateRetries > CONFIG.RATE_MAX_RETRIES) {
            throw new ApiError(API_ERROR_KINDS.RATE, 5, 'API 限速：重试次数用尽');
          }
          const backoff = CONFIG.RATE_ERROR_BACKOFF_MS * rateRetries;
          if (typeof this.onRateLimit === 'function') {
            try { this.onRateLimit(Math.round(backoff / 1000), rateRetries, CONFIG.RATE_MAX_RETRIES); } catch (_) { /* ignore */ }
          }
          await this._deps.sleep(backoff);
          lastErr = new ApiError(API_ERROR_KINDS.RATE, 5, `API 限速（重试 ${rateRetries}/${CONFIG.RATE_MAX_RETRIES}）`);
          continue;
        }
        if (code === 2) throw new ApiError(API_ERROR_KINDS.BAD_KEY, 2, 'API key 无效');
        if (code === 7 || code === 16) throw new ApiError(API_ERROR_KINDS.NO_ACCESS, code, j.error.error || 'key 权限不足');
        throw new ApiError(API_ERROR_KINDS.API, code, `API 错误 ${code}: ${j.error.error}`);
      }

      // 网络 / HTTP 失败：有限重试后快速失败
      netRetries++;
      if (netRetries > CONFIG.NETWORK_MAX_RETRIES) throw lastErr ?? new ApiError(API_ERROR_KINDS.NETWORK, null, '网络错误（未知原因）');
      log.warn(`网络失败，重试 ${netRetries}/${CONFIG.NETWORK_MAX_RETRIES}:`, lastErr?.message);
    }
  },

  // ── 具体接口 ──
  /** v1 公司数据（一次拉多项 selections） */
  company(selections: string, extra: string = '') { return this.raw('company', selections, extra); },
  /** v1 全局数据（公司类型定义等） */
  torn(selections: string) { return this.raw('torn', selections); },
  /** 当前用户基础信息 */
  userBasic() { return this.raw('user', 'basic'); },
  /** 用指定 key 校验（保存前用：key 尚未入库） */
  keyInfoWith(key: string) { return this.raw('key', 'info', '', key); },
};

// ── 跨上下文 key 同步（检视 H-002，2026-12-09）──
// _key 是每个上下文独立的内存缓存：settings 页 setKey 换 key 后，SW / 其它扩展页若只认内存旧值，
// 备份与采集会一直带旧 key 发请求。storage 是唯一共享事实源——监听 local.onChanged 把任何上下文
// 写入的 apiKey 广播回各上下文的 _key；本上下文 setKey 触发的同类事件只是把相同值再赋一遍，无副作用。
// 无 chrome API 的环境（预览 localStorage 回退）退 window 'storage' 事件（跨标签页）；Node 单测两分支都空转。
let keySyncInstalled = false;
function installKeySync(): void {
  if (keySyncInstalled) return;
  keySyncInstalled = true;
  const onChanged = chromeApi()?.storage?.onChanged;
  if (onChanged?.addListener) {
    onChanged.addListener((changes, area) => {
      if (area !== 'local' || !('apiKey' in changes)) return;
      API._key = (changes.apiKey.newValue as string | undefined) ?? null;
    });
    return;
  }
  if (typeof window !== 'undefined') {
    window.addEventListener('storage', (e) => {
      if (e.key === 'tcm.apiKey') API._key = e.newValue;
    });
  }
}
installKeySync();
