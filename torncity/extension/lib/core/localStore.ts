// chrome.storage.local ↔ localStorage 回退封装（扩展环境用 chrome.storage；localhost 预览回退 localStorage）
// 统一此前 keyStorage.ts / ffKey.ts 两份逐行重复的实现；新字符串型凭据一律经本工厂存取，
// 模块内只留 3 行薄封装（存储键名 + 语义注释）。
// chrome 句柄的类型与获取统一在 core/chrome.ts（审核 R1：三份重复实现合并）。
import { chromeStorageLocal } from './chrome';

export interface LocalStore {
  /** 读取（未存 → null） */
  get(): Promise<string | null>;
  /** 写入；null = 清除 */
  set(value: string | null): Promise<void>;
}

/**
 * 创建一个字符串型键值存取器。
 * @param storageKey chrome.storage.local 中的键名
 * @param lsKey      localStorage 回退键名（约定 'tcm.' 前缀，与旧行为兼容）
 */
export function createLocalStore(storageKey: string, lsKey: string): LocalStore {
  return {
    async get(): Promise<string | null> {
      const local = chromeStorageLocal();
      if (local) {
        const r = await local.get(storageKey);
        return (r[storageKey] as string) || null;
      }
      if (typeof localStorage !== 'undefined') return localStorage.getItem(lsKey) || null;
      return null;
    },
    async set(value: string | null): Promise<void> {
      const local = chromeStorageLocal();
      if (local) {
        if (value) await local.set({ [storageKey]: value });
        else await local.remove(storageKey);
        return;
      }
      if (typeof localStorage !== 'undefined') {
        if (value) localStorage.setItem(lsKey, value);
        else localStorage.removeItem(lsKey);
      }
    },
  };
}
