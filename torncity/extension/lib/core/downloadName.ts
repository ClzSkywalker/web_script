// 下载命名兜底：Chromium 150+ 对 blob: URL 忽略 chrome.downloads.download 的 filename 参数
//（Chrome 131 实测正常、用户 158 实测落成 blob UUID.json；独立扩展厂商 2026-08 确认同根因并用本方案修复）。
// 且官方文档明确「扩展注册 onDeterminingFilename 监听器后 filename 参数即被忽略」→ 注册自己的监听器、
// 按「发起前登记的 url → 意图文件名」suggest()，让命名不再依赖参数本身。登记写两份：
//   · SW 内存 Map —— 同上下文发起的下载同步命中（常规路径，suggest 同步完成）；
//   · chrome.storage.session —— SW 中途被回收、或下载由页面上下文发起（全屏页 configSync）时兜底；
//     session 随浏览器关闭自动清空，不留持久垃圾。
// 监听器保证对每条下载恰好 suggest 一次；他人扩展发起的下载一律裸 suggest()（不插手）。
import { chromeApi, type ChromeStorageLocal } from './chrome';

interface NameEntry { filename: string; conflict: 'overwrite' | 'uniquify'; ts: number }
const mem = new Map<string, NameEntry>();
const SESSION_KEY = 'downloadNames';
const MAX_AGE_MS = 10 * 60_000;

function session(): ChromeStorageLocal | null {
  return (chromeApi()?.storage?.session as ChromeStorageLocal | undefined) ?? null;
}

async function sessionAll(): Promise<Record<string, NameEntry>> {
  try {
    const all = await session()?.get(SESSION_KEY);
    return (all?.[SESSION_KEY] as Record<string, NameEntry> | undefined) ?? {};
  } catch {
    return {};
  }
}

async function sessionWrite(all: Record<string, NameEntry>): Promise<void> {
  try {
    await session()?.set({ [SESSION_KEY]: all });
  } catch { /* session 不可用：内存兜底仍在 */ }
}

/** 发起下载前登记 url → 意图文件名（onDeterminingFilename 监听器按此命名） */
export async function trackDownloadName(url: string, filename: string, conflict: 'overwrite' | 'uniquify'): Promise<void> {
  const entry: NameEntry = { filename, conflict, ts: Date.now() };
  mem.set(url, entry);
  const all = await sessionAll();
  all[url] = entry;
  await sessionWrite(all);
}

async function dropTracked(url: string): Promise<void> {
  mem.delete(url);
  const all = await sessionAll();
  if (url in all) {
    delete all[url];
    await sessionWrite(all);
  }
}

/** 清孤儿登记（崩溃 / 长期未消费的残留；监听器消费后自行删除，这里兜底扫尾） */
export async function sweepDownloadNames(): Promise<void> {
  const all = await sessionAll();
  const now = Date.now();
  const kept: Record<string, NameEntry> = {};
  let dirty = false;
  for (const [url, e] of Object.entries(all)) {
    if (now - e.ts > MAX_AGE_MS) { dirty = true; mem.delete(url); } else kept[url] = e;
  }
  if (dirty) await sessionWrite(kept);
}

let installedOn: object | null = null;
/** 注册一次（background 顶层调用；每扩展只允许一个监听器，重复调用幂等）。 */
export function installDownloadNameListener(): void {
  const api = chromeApi();
  const ev = api?.downloads?.onDeterminingFilename;
  if (!ev || !api.downloads || installedOn === api.downloads) return;
  installedOn = api.downloads;
  ev.addListener((item, suggest) => {
    const selfId = api.runtime?.id;
    if (item.byExtensionId && selfId && item.byExtensionId !== selfId) { suggest(); return; }
    const hit = mem.get(item.url);
    if (hit) {
      mem.delete(item.url);
      void dropTracked(item.url);
      suggest({ filename: hit.filename, conflictAction: hit.conflict });
      return;
    }
    void sessionAll().then((all) => {
      const e2 = all[item.url];
      if (e2) void dropTracked(item.url);
      suggest(e2 ? { filename: e2.filename, conflictAction: e2.conflict } : undefined);
    }).catch(() => { try { suggest(); } catch { /* 已应答 */ } });
  });
}
