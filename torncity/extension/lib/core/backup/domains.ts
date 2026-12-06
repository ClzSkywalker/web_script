// 备份域 I/O 接线：行导出 / 批量导入落库（纯逻辑在 registry.ts，本文件只做 DB 编排）
import { DB } from '../db';
import { BACKUP_DOMAINS, partitionDomain, shardOf, type BackupDomainMeta, type BackupRow, type Shard } from './registry';

/** 有秒级 ts 索引、可按年范围扫的 store（经济收益日志；10 万行级别，最怕整表入内存） */
const TS_RANGEABLE = new Set<string>(['econ_log']);

/** 导出一个域的全部原始行（过滤 null 行；settings 的敏感键过滤由域 keepRow 在分片层执行） */
export async function exportDomainRows(domain: BackupDomainMeta): Promise<BackupRow[]> {
  await DB.init();
  const rows = await DB.getAll<BackupRow>(domain.store);
  return rows.filter((r): r is BackupRow => !!r);
}

/** 导出全部域（按注册表顺序） */
export async function exportAllDomainRows(): Promise<{ domain: BackupDomainMeta; rows: BackupRow[] }[]> {
  const out: { domain: BackupDomainMeta; rows: BackupRow[] }[] = [];
  for (const domain of BACKUP_DOMAINS) {
    out.push({ domain, rows: await exportDomainRows(domain) });
  }
  return out;
}


/** 游标整表收集（只给本来就小的单文件域用） */
async function collectAll(domain: BackupDomainMeta): Promise<BackupRow[]> {
  const rows: BackupRow[] = [];
  await DB.iterate<BackupRow>(domain.store, {
    onRow: (r) => { if (domain.keepRow && !domain.keepRow(r)) return; if (r) rows.push(r); },
  });
  return rows;
}

/** 主键 / 索引键的首尾（两次 O(1) 游标，不扫全表） */
async function keyBounds(storeName: BackupDomainMeta['store'], indexName?: string): Promise<[IDBValidKey, IDBValidKey] | null> {
  let first: IDBValidKey | undefined;
  let last: IDBValidKey | undefined;
  await DB.iterate<unknown>(storeName, {
    indexName, direction: 'next',
    onRow: (_v, key) => { first = key; return false; },
  });
  await DB.iterate<unknown>(storeName, {
    indexName, direction: 'prev',
    onRow: (_v, key) => { last = key; return false; },
  });
  return first === undefined || last === undefined ? null : [first, last];
}

/** 范围内收集 + 行级过滤 */
async function collectRange(domain: BackupDomainMeta, indexName: string | undefined, range: IDBKeyRange): Promise<BackupRow[]> {
  const rows: BackupRow[] = [];
  await DB.iterate<BackupRow>(domain.store, {
    indexName, range,
    onRow: (r) => { if (domain.keepRow && !domain.keepRow(r)) return; if (r) rows.push(r); },
  });
  return rows;
}

/**
 * 按分片遍历导出（审核 F2）：**一次只持有一年（按月域：一个月）的行**，交给 onShard 落盘后即释放。
 *
 * - `econ_log`：按 ts 索引分年 / 分月（一天约 290 条，3 年 30 万行，整表读进内存是几十 MB 的峰值）；
 * - `keyPath === 'date'` 的域：按日期字符串范围分年；
 * - 其余域（employee_notes / faction_targets / econ_config / settings / industry_week）：
 *   行数天然很小，整表读出后按原 partitionDomain 分片——语义与旧实现一致。
 */
export async function forEachDomainShard(
  domain: BackupDomainMeta,
  onShard: (shard: Shard) => Promise<void>,
): Promise<void> {
  await DB.init();
  if (!domain.dateKey) {
    await onShard(shardOf(domain, 'all', await collectAll(domain)));
    return;
  }
  if (TS_RANGEABLE.has(domain.store)) {
    const bounds = await keyBounds(domain.store, 'ts');
    if (!bounds) return;
    const y0 = new Date(Number(bounds[0]) * 1000).getUTCFullYear();
    const y1 = new Date(Number(bounds[1]) * 1000).getUTCFullYear();
    for (let y = y0; y <= y1; y++) {
      if (!domain.shardByMonth) {
        const range = IDBKeyRange.bound(Date.UTC(y, 0, 1) / 1000, Date.UTC(y + 1, 0, 1) / 1000, false, true);
        const rows = await collectRange(domain, 'ts', range);
        if (rows.length) await onShard(shardOf(domain, String(y), rows));
        continue;
      }
      for (let m = 0; m < 12; m++) {
        const range = IDBKeyRange.bound(Date.UTC(y, m, 1) / 1000, Date.UTC(y, m + 1, 1) / 1000, false, true);
        const rows = await collectRange(domain, 'ts', range);
        if (rows.length) await onShard(shardOf(domain, `${y}-${String(m + 1).padStart(2, '0')}`, rows));
      }
    }
    return;
  }
  if (domain.keyPath === 'date') {
    const bounds = await keyBounds(domain.store);
    if (!bounds) return;
    const y0 = Number(String(bounds[0]).slice(0, 4));
    const y1 = Number(String(bounds[1]).slice(0, 4));
    for (let y = y0; y <= y1; y++) {
      const range = IDBKeyRange.bound(`${y}-01-01`, `${y + 1}-01-01`, false, true);
      const rows = await collectRange(domain, undefined, range);
      if (rows.length) await onShard(shardOf(domain, String(y), rows));
    }
    return;
  }
  for (const shard of partitionDomain(domain, await collectAll(domain))) await onShard(shard);
}

/** 单事务批量写入一个域（导入判定已在内存完成，此处纯落库；失败整体回滚） */
export async function importDomainRows(domain: BackupDomainMeta, rows: BackupRow[]): Promise<void> {
  if (!rows.length) return;
  await DB.init();
  const db = DB.db;
  if (!db) throw new Error('IndexedDB 未初始化');
  await new Promise<void>((resolve, reject) => {
    const tx = db.transaction(domain.store, 'readwrite');
    const os = tx.objectStore(domain.store);
    for (const r of rows) os.put(r);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error ?? new Error('导入写入失败'));
    tx.onabort = () => reject(tx.error ?? new Error('导入事务中止'));
  });
}
