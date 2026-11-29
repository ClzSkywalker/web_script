// Torn API 客户端：串行限速（670ms）+ 错误码 5 退避 + 60 秒用量计数 —— 与旧 js/core/api.js 行为等价
// 合规：仅访问 api.torn.com（manifest host_permissions 硬约束）；只读 selections
// 变更：死代码 API.keyInfo() 已剔除；key 读写拆至 keyStorage.ts
import { CONFIG, API_ERROR_KINDS, type ApiErrorKind } from './config';
import { sleep } from '../utils/async';
import { linkedAbortSignal } from '../utils/fetch';
import { storageGetKey, storageSetKey } from './keyStorage';

export type TornJson = Record<string, any>;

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
  _window: [] as number[],           // 近 60s 请求时间戳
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

  /** 近 60 秒已发请求数 */
  usage(): number {
    const now = Date.now();
    this._window = this._window.filter((t) => now - t < 60_000);
    return this._window.length;
  },

  /** 串行预约时隙：并发调用不会穿透最小间隔 */
  async _slot(): Promise<void> {
    const now = Date.now();
    const scheduled = Math.max(now, this._lastCall + CONFIG.MIN_REQUEST_INTERVAL_MS);
    this._lastCall = scheduled;
    const wait = scheduled - now;
    if (wait > 0) await sleep(wait);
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

  /** v2 端点：path 形如 /company/profile */
  async v2(path: string): Promise<TornJson> {
    const key = await this.getKey();
    if (!key) throw new ApiError(API_ERROR_KINDS.NO_KEY, null, '未配置 API key');
    const sep = path.includes('?') ? '&' : '?';
    const url = `${CONFIG.API_BASE}/v2${path}${sep}key=${encodeURIComponent(key)}&comment=TornCompanyHelper`;
    return this._request(url);
  },

  /** 限速请求核心：串行时隙 + 错误码 5 退避 + 网络快速失败 */
  async _request(url: string): Promise<TornJson> {
    let rateRetries = 0, netRetries = 0, lastErr: Error | null = null;
    for (;;) {
      await this._slot();
      this._window.push(Date.now());

      let j: TornJson | null = null;
      try {
        console.log('[API] GET', url.replace(/^https:\/\/api\.torn\.com/, '').replace(/key=[^&]+/, 'key=***'));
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
          await sleep(backoff);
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
      console.warn(`[API] 网络失败，重试 ${netRetries}/${CONFIG.NETWORK_MAX_RETRIES}:`, lastErr?.message);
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
