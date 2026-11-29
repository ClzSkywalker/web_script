// 内存缓存层（页面内共享；跨页/跨设备持久化走 DB）
import { CONFIG } from './config';

interface CacheEntry { data: unknown; ts: number }

const _data = new Map<string, CacheEntry>();

function ttlFor(key: string): number {
  if (key === 'companyData' || key === 'positions') return CONFIG.TTL_COMPANY_MS;
  if (key === 'stock') return 12 * 3600 * 1000;
  return 5 * 60 * 1000;
}

export const AppCache = {
  getOrFetch<T>(key: string, fetchFn: () => Promise<T> | T, ttl: number | null = null): Promise<T> {
    const cached = _data.get(key);
    const activeTtl = ttl ?? ttlFor(key);
    if (cached && Date.now() - cached.ts < activeTtl) return Promise.resolve(cached.data as T);
    return Promise.resolve().then(fetchFn).then((data) => {
      _data.set(key, { data, ts: Date.now() });
      return data;
    });
  },

  set(key: string, data: unknown) { _data.set(key, { data, ts: Date.now() }); },
};
