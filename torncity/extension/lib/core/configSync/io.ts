// 配置同步 · I/O（读库 / 写库 / 剪贴板 / 落盘）—— 需求 docs/common/配置同步-需求文档.md §4.2 / §4.3
// 业务规则全在 model.ts；这里只做环境副作用。凭据写回要跨域（主 key / FF key / 飞花 token 分属不同域），
// 放在应用层 lib/app/configSync.ts。
// 扩展句柄一律经 core/chrome.ts 取（不用 #imports）：本文件要在 vitest 的 node 环境里跑 fake-indexeddb。
import { chromeApi } from '../chrome';
import { cloneable, DB } from '../db';
import { exportDomainRows, importDomainRows } from '../backup/domains';
import { BACKUP_ROOT, getDomain, type BackupRow } from '../backup/registry';
import { decodeConfigBytes, type ConfigExportedBy, type ConfigPackage } from './model';
import { trackDownloadName } from '../downloadName';

/** 宿主信息：应用版本与导出来源。PWA 与本地预览没有 runtime，版本记 'dev'（「包比本机新」的提醒对它不生效） */
export function configHost(): { appVersion: string; exportedBy: ConfigExportedBy } {
  const runtime = chromeApi()?.runtime;
  const inExtension = !!runtime?.id;
  return {
    appVersion: inExtension ? runtime?.getManifest?.().version ?? 'dev' : 'dev',
    exportedBy: inExtension ? 'extension' : 'pwa',
  };
}

/** 读若干域的全部行（IndexedDB 原样，不过滤；过滤在 model.cleanConfigRows） */
export async function readDomainRows(domainIds: readonly string[]): Promise<Partial<Record<string, BackupRow[]>>> {
  await DB.init();
  const out: Partial<Record<string, BackupRow[]>> = {};
  for (const id of domainIds) {
    const meta = getDomain(id);
    if (meta) out[id] = await exportDomainRows(meta);
  }
  return out;
}

/** 单域单事务落库（与备份恢复同一条路径：域内全成或全不成）。
 *  落库前 JSON 往返净化一次：预览数据存在 Vue 的 ref 里，整棵 plan 都是响应式 Proxy——
 *  structured clone 不收代理（"could not be cloned"），与 db.ts setSetting 的净化同一纪律。 */
export async function writeDomainRows(domainId: string, rows: readonly BackupRow[]): Promise<void> {
  const meta = getDomain(domainId);
  if (!meta) throw new Error(`未知业务域：${domainId}`);
  const plain = rows.map((row) => cloneable(row) as BackupRow);
  await importDomainRows(meta, plain);
}

/** 写剪贴板；API 不可用或被拒时返回 false（调用方降级为「手动全选复制」的文本框，需求 §7） */
export async function copyText(text: string): Promise<boolean> {
  try {
    if (typeof navigator === 'undefined' || !navigator.clipboard?.writeText) return false;
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    return false;
  }
}

/** 文件名：torn-workbench-config-YYYYMMDD-HHmm.json（本地时间；固定前缀便于用户自查清理，需求 §6） */
export function configFileName(now = new Date()): string {
  const p = (n: number) => String(n).padStart(2, '0');
  return `torn-workbench-config-${now.getFullYear()}${p(now.getMonth() + 1)}${p(now.getDate())}-${p(now.getHours())}${p(now.getMinutes())}.json`;
}

/**
 * 文件通道导出。扩展走 chrome.downloads（落 下载/TornWorkbench/config/，不与 auto/、manual/ 混放）；
 * 网页环境（手机 PWA）走 Blob + <a download>（落默认下载目录）。
 */
export async function saveConfigFile(json: string, now = new Date()): Promise<void> {
  if (typeof document === 'undefined' || typeof URL.createObjectURL !== 'function') throw new Error('当前环境不支持下载文件');
  // 扩展弹窗里不下载：chrome.downloads 的下载 UI 会顶掉弹窗（避坑规约 §1-2）。判定锁在这个核心函数里，
  // 新调用点漏不掉（规约 §2-2）；store 里另有一句更友好的提示，正常情况下走不到这里。
  if (chromeApi()?.downloads && !document.body.classList.contains('is-full')) {
    throw new Error('弹窗里不能下载配置文件：请先点顶栏「⛶ 全屏」');
  }
  const blob = new Blob([json], { type: 'application/json' });
  const url = URL.createObjectURL(blob);
  const revoke = () => setTimeout(() => URL.revokeObjectURL(url), 30_000);
  const downloads = chromeApi()?.downloads;
  if (downloads) {
    try {
      // Chromium 150+ 对 blob: URL 忽略 filename 参数 → 由 onDeterminingFilename 监听器按登记名兜底
      await trackDownloadName(url, `${BACKUP_ROOT}/config/${configFileName(now)}`, 'uniquify');
      await downloads.download({ url, filename: `${BACKUP_ROOT}/config/${configFileName(now)}`, conflictAction: 'uniquify', saveAs: false });
    } finally {
      revoke();
    }
    return;
  }
  const a = document.createElement('a');
  a.href = url;
  a.download = configFileName(now);
  a.style.display = 'none';
  document.body.appendChild(a);
  a.click();
  a.remove();
  revoke();
}

/** 文件通道导入：读成字节交给 model 判定 gzip / JSON（首字节 magic，需求 §4.3） */
export async function readConfigFile(file: Blob): Promise<ConfigPackage> {
  return decodeConfigBytes(new Uint8Array(await file.arrayBuffer()));
}
