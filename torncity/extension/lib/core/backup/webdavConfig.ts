// WebDAV 配置存取与 optional host 权限（chrome.storage.local / chrome.permissions）
// 凭据只存本机 chrome.storage.local，永不进 IndexedDB settings、永不入备份文件（需求 §1/§8）。
// 与 webdav.ts（纯协议，Node 可测）分离：本文件带存储/权限副作用（chrome 全局），不可被单测导入。
import { chromeApi } from '../chrome';
import { webLocks } from '../locks';
import { parseOrigin } from './davError';
import type { WebdavConfig } from './webdav';
import { logger } from '../log';

const log = logger('backup');

export interface WebdavState {
  lastSyncAt: number;
  lastError: string | null;
  lastRemoteMeta?: { deviceId: string; appVersion?: string; lastSyncAt?: number }; // 云端 meta.json（信息性：面板展示「云端上次由谁更新」）
}

const LS_KEY = 'tw.webdav';                 // 非扩展环境（localhost 预览）回退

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
  // 读-改-写包进 Web Lock（检视 L-005）：SW 的 syncTwoWay 与页面面板并发更新 lastSyncAt/lastError
  // 时，无锁的后写者会整对象覆盖掉前写者的字段。锁名与 api 闸门同族（tci: 前缀，同起源互斥）；
  // 无 Web Locks 的环境（Node 单测/预览）退回原无锁语义。
  const run = async (): Promise<void> => {
    const cur = await getWebdavState();
    const next = { ...cur, ...patch };
    const c = chromeApi();
    if (c?.storage?.local) { await c.storage.local.set({ webdavState: next }); return; }
    if (typeof localStorage !== 'undefined') localStorage.setItem(LS_KEY + '.state', JSON.stringify(next));
  };
  const locks = webLocks();
  if (typeof locks?.request === 'function') { await locks.request('tci:webdav-state', run); return; }
  await run();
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
  const manifest = c.runtime?.getManifest?.();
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
