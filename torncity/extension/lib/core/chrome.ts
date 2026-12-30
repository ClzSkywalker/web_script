// chrome.* 的最小类型化访问器（扩展环境专用）
//
// 为什么需要它：项目禁裸 `chrome` 全局（wxt `imports:false`，扩展 API 必须显式来路），于是每个用到
// chrome.* 的文件都各写一份 `globalThis as { chrome?: ... }` 转换——此前有 localStore / webdavConfig /
// watch 三份，字段各写一遍、其中一份还是 `any`（审核 R1）。类型集中在这里，字段只声明真正用到的。
//
// 只放「读 API 句柄」这一件事：不做降级、不管业务语义（降级逻辑留在各自的调用点）。

export interface ChromeStorageLocal {
  get(keys?: string | string[] | Record<string, unknown> | null): Promise<Record<string, unknown>>;
  set(items: Record<string, unknown>): Promise<void>;
  remove(keys: string | string[]): Promise<void>;
}

export interface ChromeStorageChange { oldValue?: unknown; newValue?: unknown }
export interface ChromeStorageOnChanged {
  addListener(cb: (changes: Record<string, ChromeStorageChange>, area: string) => void): void;
}

export interface ChromePermissions {
  contains(o: { origins: string[] }): Promise<boolean>;
  request(o: { origins: string[] }): Promise<boolean>;
}

export interface ChromeNotifications {
  create(id: string, options: Record<string, unknown>): void;
  update?(id: string, options: Record<string, unknown>): void;
  clear?(id: string): void;
  onClicked: { addListener(cb: (id: string) => void): void };
  onButtonClicked?: { addListener(cb: (id: string, buttonIndex: number) => void): void };
  /** 用户手动关闭通知（× / 滑掉）——用于重置多闹钟合并的活动通知状态 */
  onClosed?: { addListener(cb: (id: string) => void): void };
}

export interface ChromeTabs {
  create(o: { url: string }): Promise<unknown> | void;
}

export interface ChromeManifest {
  version?: string;
  optional_host_permissions?: string[];
}

export interface ChromeRuntime {
  id?: string;
  getURL(path?: string): string;
  getManifest?(): ChromeManifest;
  sendMessage(message: unknown): Promise<unknown>;
  getContexts?(o: { contextTypes: string[]; documentUrls?: string[] }): Promise<Array<{ contextType?: string; documentUrl?: string }>>;
  onMessage?: { addListener(cb: (message: unknown) => void): void; removeListener(cb: (message: unknown) => void): void };
}

/** offscreen document：后台写剪贴板用（MV3 SW 无 DOM；reason=CLIPBOARD） */
export interface ChromeOffscreen {
  createDocument(o: { url: string; reasons: string[]; justification: string }): Promise<void>;
  closeDocument(): Promise<void>;
}

export interface ChromeAlarms {
  create(name: string, info: { when?: number; periodInMinutes?: number; delayInMinutes?: number }): Promise<void> | void;
  clear(name?: string): Promise<boolean> | boolean;
}

export interface ChromeDownloadSuggest {
  filename?: string;
  conflictAction?: 'uniquify' | 'overwrite' | 'prompt';
}

export interface ChromeDeterminingFilenameEvent {
  addListener(cb: (item: { url: string; filename: string; byExtensionId?: string }, suggest: (s?: ChromeDownloadSuggest) => void) => void): void;
}

export interface ChromeDownloads {
  download(o: { url: string; filename: string; conflictAction: string; saveAs: boolean }): Promise<number>;
  /** 下载命名兜底用（Chromium 150+ 对 blob: URL 忽略 download() 的 filename 参数，见 core/downloadName.ts） */
  onDeterminingFilename?: ChromeDeterminingFilenameEvent;
  removeFile(id: number): Promise<void>;
  erase(q: { id: number }): Promise<void>;
}

export interface ChromeWindows {
  create(o: { url: string; type: string; focused: boolean }): void;
}

export interface ChromeLike {
  runtime?: ChromeRuntime;
  storage?: { local?: ChromeStorageLocal; session?: ChromeStorageLocal; onChanged?: ChromeStorageOnChanged };
  permissions?: ChromePermissions;
  notifications?: ChromeNotifications;
  alarms?: ChromeAlarms;
  tabs?: ChromeTabs;
  downloads?: ChromeDownloads;
  offscreen?: ChromeOffscreen;
  windows?: ChromeWindows;
}

/** chrome 句柄（非扩展环境返回 null） */
export function chromeApi(): ChromeLike | null {
  return (globalThis as { chrome?: ChromeLike }).chrome ?? null;
}

/** chrome.storage.local（扩展环境才有；预览环境由调用方回退 localStorage） */
export function chromeStorageLocal(): ChromeStorageLocal | null {
  return chromeApi()?.storage?.local ?? null;
}
