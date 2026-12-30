// IndexedDB 封装（库名 torn-company-helper）—— 与旧 js/core/db.js 等价
// v16：新增 rings（提醒闹钟用户上传铃声，keyPath name，值 {name, blob, addedAt}；不进备份域 / 配置同步——音频体积大且属装饰性数据，换设备需重新上传；docs/common/提醒闹钟模块-调研与方案.md §12.5）
// v15：新增 giveaway_task / giveaway_entry（普照助手；不进备份域 / 配置同步，docs/普照助手/技术文档.md §3）
// v14：新增 locked_items（锁定物品；key = 'u:<armoryid>' | 't:<itemId>'，需求 docs/锁定物品/方案.md §1）
// v1 表：settings / snapshots / xan_cache / positions_cache / employee_notes
// v2 表：finance_daily（经营数据模块，每日一条，keyPath date；需求 docs/经营数据/需求文档.md §3）
// v3 表：faction_targets（帮派战目标看板，每帮派一条快照，keyPath factionId；需求 docs/帮派战目标看板/需求文档.md）
// v4 表：training_daily（训练规划每日快照，keyPath date；需求 docs/训练规划/需求文档.md §7）
// v5 表：econ_log / econ_snapshot / econ_manual / econ_config（经济收益模块；需求 docs/经济收益/需求文档.md §11）
// v6：econ_log 增加 ts 索引（区间报表按时间扫，跨年 10 万行时不必全表读）
// v7：新增 cache 表（公共缓存 L2，规范 docs/common/公共缓存模块.md）；同时清掉旧版塞在 settings 里的缓存键
// v11：新增 industry_company_staff（岗位分布规划的逐公司岗位构成；7 天 TTL、可重建、不进备份）
// v13：新增扫货四表（docs/weav3r/技术文档-扫货.md §4）
//   deals_items = 物品池（profileId + 阈值覆盖 + 屏蔽卖家 + lastKnownBase 缓存），keyPath itemId
//   deals_seen  = 去重状态机（物品 × 卖家复合键），state/lastPrice/goneAt
//   deals_events= 流水（append-only，自增 id + by_item/by_at），30 天 TTL、不进备份
//   deals_meta  = 单行（轮次/失败计数/触发队列/每物品挂单快照——UI 卡片数据源，不进备份）
// v12：econ_manual 并入 econ_config（行加 kind:'config'|'manual'），迁完删旧表——备份域 economy-manual 同步并入
//     economy-config（registry.ts；老备份/老配置包靠域别名兼容导入）
// v10：新增监视两表（watch_target = 目标+快照+规则，keyPath xid；watch_event = 事件流，自增 id + by_xid/by_at）
//    需求 docs/监视/需求文档.md §5
// v9：新增挖人两表（headhunt_player = 按人存事实的池子，带 by_company/by_ws 索引；
//     headhunt_run = 运行记录，带 by_ts）；设计见 docs/挖人/技术文档.md §2
// v8：新增行业分析四表（industry_company / industry_prev / industry_week / industry_meta，均带 by_type 索引）；
//     同时给 DB 补一个通用 getAllByIndex（此前只有 getAll，取"某类型全部行"无路可走）
// （旧版还建过 employee_history，从未被读写——新装库不再创建；已有库中的残留 store 由 clearAll 动态遍历清理）

export type StoreName = 'settings' | 'snapshots' | 'xan_cache' | 'positions_cache' | 'employee_notes' | 'finance_daily' | 'faction_targets' | 'training_daily' | 'econ_log' | 'econ_snapshot' | 'econ_config' | 'cache'
  | 'industry_company' | 'industry_prev' | 'industry_week' | 'industry_meta' | 'industry_company_staff'
  | 'headhunt_player' | 'headhunt_run'
  | 'watch_target' | 'watch_event'
  | 'deals_items' | 'deals_seen' | 'deals_events' | 'deals_meta'
  | 'locked_items'
  | 'giveaway_task' | 'giveaway_entry'
  | 'rings';

export const DB = {
  db: null as IDBDatabase | null,
  NAME: 'torn-company-helper',
  VERSION: 16,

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
        if (!db.objectStoreNames.contains('training_daily')) {
          db.createObjectStore('training_daily', { keyPath: 'date' });      // {date, ts, strength, defense, speed, dexterity, happyCur, happyMax, energyMax, xantaken, donator, gymId}
        }
        if (!db.objectStoreNames.contains('xan_cache')) {
          db.createObjectStore('xan_cache', { keyPath: 'player_id' });      // {player_id, ts, xantaken, age, perDay}
        }
        if (!db.objectStoreNames.contains('positions_cache')) {
          db.createObjectStore('positions_cache', { keyPath: 'type_id' });  // {type_id, ts, positions}
        }
        if (!db.objectStoreNames.contains('econ_log')) {
          db.createObjectStore('econ_log', { keyPath: 'id' });             // {id, ts, title, category, data, params} 原始日志行
        }
        if (!db.objectStoreNames.contains('econ_snapshot')) {
          db.createObjectStore('econ_snapshot', { keyPath: 'date' });      // {date, ts, money?, networth?, personalstats?}
        }
        if (!db.objectStoreNames.contains('econ_config')) {
          db.createObjectStore('econ_config', { keyPath: 'id' });          // {id:'main', kind:'config', ...EconConfig} / {id, kind:'manual', ...ManualEntry}
        }
        // v6：日志按 ts 建索引（存量库同步补建）
        // 升级事务只在 onupgradeneeded 里存在；拿不到就直接跳过索引补建（下次升级再来）。
        const upgradeTx = req.transaction;
        if (upgradeTx && db.objectStoreNames.contains('econ_log')) {
          const logStore = upgradeTx.objectStore('econ_log');
          if (!logStore.indexNames.contains('ts')) logStore.createIndex('ts', 'ts');
        }
        if (!db.objectStoreNames.contains('employee_notes')) {
          db.createObjectStore('employee_notes', { keyPath: 'player_id' }); // {player_id, text, updated}
        }
        // v7：公共缓存 L2（{key, value, ts, exp}；exp 索引供 sweep 清扫）
        // v8：行业分析（需求 docs/行业分析/需求文档.md §4）
        if (!db.objectStoreNames.contains('industry_company')) {
          const s = db.createObjectStore('industry_company', { keyPath: 'key' });   // key = `${typeId}:${companyId}`
          s.createIndex('by_type', 'typeId');
        }
        if (!db.objectStoreNames.contains('industry_prev')) {
          const s = db.createObjectStore('industry_prev', { keyPath: 'key' });
          s.createIndex('by_type', 'typeId');
        }
        if (!db.objectStoreNames.contains('industry_week')) {
          const s = db.createObjectStore('industry_week', { keyPath: 'key' });      // key = `${typeId}:${week}`
          s.createIndex('by_type', 'typeId');
        }
        if (!db.objectStoreNames.contains('industry_meta')) {
          db.createObjectStore('industry_meta', { keyPath: 'typeId' });
        }
        // v11：需求 §12 岗位分布规划——逐公司岗位构成（7 天 TTL，可重建，不进备份）
        if (!db.objectStoreNames.contains('industry_company_staff')) {
          const s = db.createObjectStore('industry_company_staff', { keyPath: 'key' });   // key = `${typeId}:${companyId}`
          s.createIndex('by_type', 'typeId');
        }
        if (!db.objectStoreNames.contains('headhunt_player')) {
          const s = db.createObjectStore('headhunt_player', { keyPath: 'playerId' });
          s.createIndex('by_company', 'companyId');     // 按公司统计 / 清理
          s.createIndex('by_ws', 'ws');                 // 池内按 WS 排序
        }
        if (!db.objectStoreNames.contains('headhunt_run')) {
          const s = db.createObjectStore('headhunt_run', { keyPath: 'id' });
          s.createIndex('by_ts', 'ts');
        }
        // v10：监视（目标 + 事件流）
        if (!db.objectStoreNames.contains('watch_target')) {
          db.createObjectStore('watch_target', { keyPath: 'xid' });
        }
        if (!db.objectStoreNames.contains('watch_event')) {
          const ev = db.createObjectStore('watch_event', { keyPath: 'id', autoIncrement: true });
          ev.createIndex('by_xid', 'xid');
          ev.createIndex('by_at', 'at');
        }
        // v13：扫货（物品池 + 去重状态机 + 流水 + meta）
        if (!db.objectStoreNames.contains('deals_items')) {
          db.createObjectStore('deals_items', { keyPath: 'itemId' });
        }
        if (!db.objectStoreNames.contains('deals_seen')) {
          const seen = db.createObjectStore('deals_seen', { keyPath: ['itemId', 'sellerId'] });
          seen.createIndex('by_item', 'itemId');
        }
        if (!db.objectStoreNames.contains('deals_events')) {
          const dev = db.createObjectStore('deals_events', { keyPath: 'id', autoIncrement: true });
          dev.createIndex('by_item', 'itemId');
          dev.createIndex('by_at', 'at');
        }
        if (!db.objectStoreNames.contains('deals_meta')) {
          db.createObjectStore('deals_meta', { keyPath: 'id' });
        }
        if (!db.objectStoreNames.contains('cache')) {
          const cacheStore = db.createObjectStore('cache', { keyPath: 'key' });
          cacheStore.createIndex('exp', 'exp');
        }
        // v14：锁定物品（docs/锁定物品/方案.md）。主键 key = 'u:<armoryid>' | 't:<itemId>'，
        // 单文件备份域 locked-items；行内含锁定快照（§4.3），物品消失后仍能展示锁的是什么。
        if (!db.objectStoreNames.contains('locked_items')) {
          db.createObjectStore('locked_items', { keyPath: 'key' });
        }
        // v15：普照助手（docs/普照助手/技术文档.md §3）——任务行 + 目标条目行（按 taskId 建索引）。
        // 刻意不注册备份域 / 配置同步（用户 2026-12-26 决定：数据不云同步）。
        if (!db.objectStoreNames.contains('giveaway_task')) {
          db.createObjectStore('giveaway_task', { keyPath: 'id' });
        }
        if (!db.objectStoreNames.contains('giveaway_entry')) {
          const ge = db.createObjectStore('giveaway_entry', { keyPath: 'id' });
          ge.createIndex('by_task', 'taskId');
        }
        // v16：提醒闹钟用户上传铃声（不进备份域 / 配置同步）。
        // 必须与 giveaway_entry 分支同级：存量库（v15 起已有 giveaway_entry）升级时会整块跳过上层 if，
        // 嵌进去会导致 rings 永不创建（2026-12-30 检视 P0，fake-indexeddb v15→v16 实证）。
        if (!db.objectStoreNames.contains('rings')) {
          db.createObjectStore('rings', { keyPath: 'name' }); // {name, blob, addedAt}
        }
        // v7 迁移：旧版把缓存写在 settings（prices:cache / econ:items / econ:quotes），还进过备份域；
        // 缓存可再生，直接删掉不迁移，避免陈旧报价残留
        if (upgradeTx && db.objectStoreNames.contains('settings')) {
          const settings = upgradeTx.objectStore('settings');
          for (const legacy of ['prices:cache', 'econ:items', 'econ:quotes']) settings.delete(legacy);
        }
        // v12 迁移：econ_manual 并入 econ_config——config 行补 kind:'config'，手动科目行加 kind:'manual'，迁完删旧表。
        // 读侧兼容无 kind 的行（stores/economy.ts 按 id==='main' 兜底分类），所以迁移中断/老备份导入都不会丢数据
        if (upgradeTx && db.objectStoreNames.contains('econ_manual') && db.objectStoreNames.contains('econ_config')) {
          const cfgStore = upgradeTx.objectStore('econ_config');
          const cfgReq = cfgStore.openCursor();
          cfgReq.onsuccess = () => {
            const c = cfgReq.result;
            if (!c) return;
            if (!c.value?.kind) cfgStore.put({ ...c.value, kind: 'config' });
            c.continue();
          };
          const manualStore = upgradeTx.objectStore('econ_manual');
          const mReq = manualStore.openCursor();
          mReq.onsuccess = () => {
            const c = mReq.result;
            if (!c) { db.deleteObjectStore('econ_manual'); return; }
            cfgStore.put({ ...c.value, kind: 'manual' });
            c.continue();
          };
        }
      };
      req.onsuccess = (e) => { this.db = (e.target as IDBOpenDBRequest).result; resolve(this.db); };
      req.onerror = (e) => reject((e.target as IDBOpenDBRequest).error ?? new Error('IndexedDB 打开失败'));
    });
  },

  _tx(storeName: StoreName, mode: IDBTransactionMode): IDBObjectStore {
    const db = this.db;
    // 未 init 就调业务方法 = 调用顺序错了；抛明确文案，别让后面的 `.transaction of undefined` 把人带偏
    if (!db) throw new Error('IndexedDB 未初始化：先 await DB.init()');
    return db.transaction(storeName, mode).objectStore(storeName);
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

  /** 单事务批量写（同 store）：N 行只开一次事务。逐行 put 每行一次事务，
   *  监视每拍几十个目标就是几十次事务开销（审核 F3） */
  async putMany<T>(storeName: StoreName, values: T[]): Promise<void> {
    if (!values.length) return;
    const os = this._tx(storeName, 'readwrite');
    await Promise.all(values.map((v) => this._wrap(os.put(v as never))));
  },

  /** 单事务批量删除（同 store） */
  async removeMany(storeName: StoreName, keys: IDBValidKey[]): Promise<void> {
    if (!keys.length) return;
    const os = this._tx(storeName, 'readwrite');
    await Promise.all(keys.map((k) => this._wrap(os.delete(k))));
  },

  async get<T = unknown>(storeName: StoreName, key: IDBValidKey): Promise<T | undefined> {
    return this._wrap<T>(this._tx(storeName, 'readonly').get(key) as IDBRequest<T>);
  },

  /** 批量按主键取（公共缓存 getMany 用：一个 readonly 事务里并发 get，避免 N 次事务开销） */
  async getMany<T = unknown>(storeName: StoreName, keys: IDBValidKey[]): Promise<Map<IDBValidKey, T>> {
    const out = new Map<IDBValidKey, T>();
    if (!keys.length) return out;
    const os = this._tx(storeName, 'readonly');
    await Promise.all(keys.map(async (k) => {
      const v = await this._wrap<T | undefined>(os.get(k) as IDBRequest<T | undefined>);
      if (v !== undefined) out.set(k, v);
    }));
    return out;
  },

  async getAll<T = unknown>(storeName: StoreName): Promise<T[]> {
    return this._wrap<T[]>(this._tx(storeName, 'readonly').getAll() as IDBRequest<T[]>);
  },

  /** 游标遍历（可选索引 / 范围 / 方向）：cb 返回 false 提前结束。
   *  备份导出用——一次只持有一年的行，不把整表读进内存（审核 F2）。 */
  async iterate<T = unknown>(storeName: StoreName, opts: {
    indexName?: string;
    range?: IDBKeyRange | null;
    direction?: IDBCursorDirection;
    onRow(value: T, key: IDBValidKey): boolean | void;
  }): Promise<void> {
    const os = this._tx(storeName, 'readonly');
    const src: IDBObjectStore | IDBIndex = opts.indexName ? os.index(opts.indexName) : os;
    const req = opts.range
      ? src.openCursor(opts.range, opts.direction ?? 'next')
      : src.openCursor(null, opts.direction ?? 'next');
    await new Promise<void>((resolve, reject) => {
      req.onerror = () => reject(req.error ?? new Error('IndexedDB 游标失败'));
      req.onsuccess = () => {
        const cur = req.result;
        if (!cur) return resolve();
        let keep: boolean | void = true;
        try { keep = opts.onRow(cur.value as T, cur.key); } catch (e) {
          return reject(e instanceof Error ? e : new Error(String(e)));
        }
        if (keep === false) return resolve();
        cur.continue();
      };
    });
  },

  /** 按主键删除（v3 新增：帮派战看板单帮派清缓存用） */
  async remove(storeName: StoreName, key: IDBValidKey): Promise<undefined> {
    return this._wrap(this._tx(storeName, 'readwrite').delete(key));
  },

  /** 按二级索引取一组行（行业分析用 by_type；不存在索引名时由 IDB 抛错） */
  async getAllByIndex<T = unknown>(storeName: StoreName, indexName: string, query: IDBValidKey | IDBKeyRange): Promise<T[]> {
    const req = this._tx(storeName, 'readonly').index(indexName).getAll(query);
    return this._wrap<T[]>(req as IDBRequest<T[]>);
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

  /** 清空单个 store（单事务 clear；cache 整表清扫等场景，替代逐条 remove 的 N 次事务） */
  async clear(storeName: StoreName): Promise<void> {
    await this._wrap(this._tx(storeName, 'readwrite').clear());
  },
};

// settings 的便捷读写（value 包一层）
export async function getSetting<T = unknown>(key: string, dflt: T | null = null): Promise<T | null> {
  const row = await DB.get<{ key: string; value: T }>('settings', key);
  return row ? row.value : dflt;
}
export async function setSetting(key: string, value: unknown): Promise<IDBValidKey> {
  // 统一净化：Vue 的 reactive 代理 / 函数 / undefined 都不是 structured-clone 能吃的值，
  // 直接在写库前 JSON 往返一次（DataCloneError 的根因就是代理，且调用方很难都记得先转普通对象）
  // 行内 updated（2026-12-09）：settings 行没有天然修改时间，跨设备冲突裁决只能显示「无修改时间」、
  // 出不了「哪边较新」建议。本函数是 settings store 的统一业务写入口，顺手打 updated（rowTs 可读）。
  // 恢复 / 导入 / 裁决「采用云端」走 importDomainRows / DB.put 原样落库，不经这里——时间戳保真不重打。
  return DB.put('settings', { key, value: cloneable(value), updated: Date.now() });
}

/** 转成 structured-clone 安全的值；JSON 往返失败时退回 null（宁可丢一次值，也不要整次保存炸掉） */
export function cloneable<T>(value: T): unknown {
  if (value === undefined) return null;
  try {
    return value === null ? null : JSON.parse(JSON.stringify(value));
  } catch {
    return null;
  }
}
