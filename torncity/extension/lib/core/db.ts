// IndexedDB 封装（库名 torn-company-helper）—— 与旧 js/core/db.js 等价
// v1 表：settings / snapshots / xan_cache / positions_cache / employee_notes
// v2 表：finance_daily（经营数据模块，每日一条，keyPath date；需求 docs/经营数据/需求文档.md §3）
// v3 表：faction_targets（帮派战目标看板，每帮派一条快照，keyPath factionId；需求 docs/帮派战目标看板/需求文档.md）
// （旧版还建过 employee_history，从未被读写——新装库不再创建；已有库中的残留 store 由 clearAll 动态遍历清理）

export type StoreName = 'settings' | 'snapshots' | 'xan_cache' | 'positions_cache' | 'employee_notes' | 'finance_daily' | 'faction_targets';

export const DB = {
  db: null as IDBDatabase | null,
  NAME: 'torn-company-helper',
  VERSION: 3,

  init(): Promise<IDBDatabase> {
    if (this.db) return Promise.resolve(this.db);
    return new Promise((resolve, reject) => {
      const req = indexedDB.open(this.NAME, this.VERSION);
      req.onupgradeneeded = (e) => {
        const db = (e.target as IDBOpenDBRequest).result;
        if (!db.objectStoreNames.contains('settings')) {
          db.createObjectStore('settings', { keyPath: 'key' });            // {key, value}
        }
        if (!db.objectStoreNames.contains('snapshots')) {
          const s = db.createObjectStore('snapshots', { keyPath: 'date' }); // {date, ts, profile, employees, detailed}
          s.createIndex('date', 'date');
        }
        if (!db.objectStoreNames.contains('finance_daily')) {
          db.createObjectStore('finance_daily', { keyPath: 'date' });       // {date, ts, source, raw?, cols?}
        }
        if (!db.objectStoreNames.contains('faction_targets')) {
          db.createObjectStore('faction_targets', { keyPath: 'factionId' }); // {factionId, factionName, tag, membersScannedAt, ffScannedAt, members}
        }
        if (!db.objectStoreNames.contains('xan_cache')) {
          db.createObjectStore('xan_cache', { keyPath: 'player_id' });      // {player_id, ts, xantaken, age, perDay}
        }
        if (!db.objectStoreNames.contains('positions_cache')) {
          db.createObjectStore('positions_cache', { keyPath: 'type_id' });  // {type_id, ts, positions}
        }
        if (!db.objectStoreNames.contains('employee_notes')) {
          db.createObjectStore('employee_notes', { keyPath: 'player_id' }); // {player_id, text, updated}
        }
      };
      req.onsuccess = (e) => { this.db = (e.target as IDBOpenDBRequest).result; resolve(this.db); };
      req.onerror = (e) => reject((e.target as IDBOpenDBRequest).error ?? new Error('IndexedDB 打开失败'));
    });
  },

  _tx(storeName: StoreName, mode: IDBTransactionMode): IDBObjectStore {
    return this.db!.transaction(storeName, mode).objectStore(storeName);
  },

  _wrap<T>(request: IDBRequest<T>): Promise<T> {
    return new Promise((resolve, reject) => {
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error ?? new Error('IndexedDB 请求失败'));
    });
  },

  async put<T>(storeName: StoreName, value: T): Promise<IDBValidKey> {
    return this._wrap(this._tx(storeName, 'readwrite').put(value));
  },

  async get<T = unknown>(storeName: StoreName, key: IDBValidKey): Promise<T | undefined> {
    return this._wrap<T>(this._tx(storeName, 'readonly').get(key) as IDBRequest<T>);
  },

  async getAll<T = unknown>(storeName: StoreName): Promise<T[]> {
    return this._wrap<T[]>(this._tx(storeName, 'readonly').getAll() as IDBRequest<T[]>);
  },

  /** 按主键删除（v3 新增：帮派战看板单帮派清缓存用） */
  async remove(storeName: StoreName, key: IDBValidKey): Promise<undefined> {
    return this._wrap(this._tx(storeName, 'readwrite').delete(key));
  },

  async getAllKeys(storeName: StoreName): Promise<IDBValidKey[]> {
    return this._wrap<IDBValidKey[]>(this._tx(storeName, 'readonly').getAllKeys());
  },

  /** 清空全部业务数据（不含结构）；动态遍历现有 store，兼容旧库的残留表 */
  async clearAll() {
    if (!this.db) return;
    for (const name of Array.from(this.db.objectStoreNames)) {
      await this._wrap(this._tx(name as StoreName, 'readwrite').clear());
    }
  },
};

// settings 的便捷读写（value 包一层）
export async function getSetting<T = unknown>(key: string, dflt: T | null = null): Promise<T | null> {
  const row = await DB.get<{ key: string; value: T }>('settings', key);
  return row ? row.value : dflt;
}
export async function setSetting(key: string, value: unknown): Promise<IDBValidKey> {
  return DB.put('settings', { key, value });
}
