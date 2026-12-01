// WebDAV 配置存取与 optional host 权限（chrome.storage.local / chrome.permissions）
// 凭据只存本机 chrome.storage.local，永不进 IndexedDB settings、永不入备份文件（需求 §1/§8）。
// 与 webdav.ts（纯协议，Node 可测）分离：本文件带存储/权限副作用（chrome 全局），不可被单测导入。
import { parseOrigin } from './davError';
import type { WebdavConfig } from './webdav';
import { logger } from '../log';

const log = logger('backup');

export interface WebdavState {
  lastSyncAt: number;
  lastError: string | null;
}

const LS_KEY = 'tw.webdav';                 // 非扩展环境（localhost 预览）回退

interface ChromeLike {
  storage?: {
    local?: {
      get(keys?: string | string[] | Record<string, unknown> | null): Promise<Record<string, unknown>>;
      set(items: Record<string, unknown>): Promise<void>;
      remove(keys: string | string[]): Promise<void>;
    };
  };
  permissions?: {
    contains(o: { origins: string[] }): Promise<boolean>;
    request(o: { origins: string[] }): Promise<boolean>;
  };
}

function chromeApi(): ChromeLike | null {
  return (globalThis as { chrome?: ChromeLike }).chrome ?? null;
}

/** 读配置（url 为空视为未配置 → null） */
export async function getWebdavConfig(): Promise<WebdavConfig | null> {
  const c = chromeApi();
  if (c?.storage?.local) {
    const r = await c.storage.local.get('webdavConfig');
    const cfg = r.webdavConfig as WebdavConfig | undefined;
    return cfg?.url ? cfg : null;
  }
  if (typeof localStorage !== 'undefined') {
    try {
      const cfg = JSON.parse(localStorage.getItem(LS_KEY) || 'null') as WebdavConfig | null;
      return cfg?.url ? cfg : null;
    } catch { return null; }
  }
  return null;
}

export async function saveWebdavConfig(cfg: WebdavConfig): Promise<void> {
  const c = chromeApi();
  if (c?.storage?.local) { await c.storage.local.set({ webdavConfig: cfg }); return; }
  if (typeof localStorage !== 'undefined') localStorage.setItem(LS_KEY, JSON.stringify(cfg));
}

export async function getWebdavState(): Promise<WebdavState> {
  const c = chromeApi();
  if (c?.storage?.local) {
    const r = await c.storage.local.get('webdavState');
    return (r.webdavState as WebdavState | undefined) ?? { lastSyncAt: 0, lastError: null };
  }
  if (typeof localStorage !== 'undefined') {
    try { return JSON.parse(localStorage.getItem(LS_KEY + '.state') || '{"lastSyncAt":0,"lastError":null}') as WebdavState; } catch (e) { log.debug('预览环境 WebDAV 状态解析失败，按未同步处理', e); }
  }
  return { lastSyncAt: 0, lastError: null };
}

export async function setWebdavState(patch: Partial<WebdavState>): Promise<void> {
  const cur = await getWebdavState();
  const next = { ...cur, ...patch };
  const c = chromeApi();
  if (c?.storage?.local) { await c.storage.local.set({ webdavState: next }); return; }
  if (typeof localStorage !== 'undefined') localStorage.setItem(LS_KEY + '.state', JSON.stringify(next));
}

/** 按用户填写的网盘 origin 申请 optional host 权限（需在用户手势上下文中调用）。
 *  失败直接抛错并携带真实原因（模式无效/manifest 未声明/用户拒绝），不再静默吞掉——
 *  否则会出现「看不到弹窗却提示被拒绝」的误导（2026-11-29 修复：裸 origin 不是合法 match pattern）。
 *  非扩展环境（预览）直接返回：无权限模型，交由 fetch 自然失败。 */
export async function ensureWebdavPermission(url: string): Promise<void> {
  const c = chromeApi();
  if (!c?.permissions) return;
  // 运行中的 manifest 未声明 optional_host_permissions（wxt.config 变更后未重载扩展，或加载了旧构建产物）
  // 时 request 必然失败且报因不明——前置拦截给出准确指引（manifest 仅在「重新加载」时重读，重开弹窗无效）
  const manifest = (c as { runtime?: { getManifest?: () => { optional_host_permissions?: string[] } } }).runtime?.getManifest?.();
  if (!manifest?.optional_host_permissions?.length) {
    throw new Error('运行中的扩展还没有拿到新的 manifest——请到 chrome://extensions 点扩展卡片上的「重新加载」⟳ 按钮，然后重开扩展再试');
  }
  const origin = parseOrigin(url);                     // URL 非法在此抛 CONFIG 提示
  // 权限 API 要求合法 match pattern：scheme://host 后必须带路径段（origin 裸串会被校验拒绝 → 弹窗根本不出现）
  const pattern = `${origin}/*`;
  const contains = await c.permissions.contains({ origins: [pattern] }).catch(() => false);
  if (contains) return;
  try {
    const ok = await c.permissions.request({ origins: [pattern] });
    if (!ok) throw new Error('授权弹窗被拒绝（或未弹出）');
  } catch (e) {
    const msg = (e as Error)?.message || String(e);
    log.warn('WebDAV 权限申请失败', e);
    throw new Error(`授权失败：${msg}`);
  }
}
