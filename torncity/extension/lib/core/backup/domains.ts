// 备份域 I/O 接线：行导出 / 批量导入落库（纯逻辑在 registry.ts，本文件只做 DB 编排）
import { DB } from '../db';
import { BACKUP_DOMAINS, type BackupDomainMeta, type BackupRow } from './registry';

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

/** 单事务批量写入一个域（导入判定已在内存完成，此处纯落库；失败整体回滚） */
export async function importDomainRows(domain: BackupDomainMeta, rows: BackupRow[]): Promise<void> {
  if (!rows.length) return;
  await DB.init();
  const db = DB.db!;
  await new Promise<void>((resolve, reject) => {
    const tx = db.transaction(domain.store, 'readwrite');
    const os = tx.objectStore(domain.store);
    for (const r of rows) os.put(r);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error ?? new Error('导入写入失败'));
    tx.onabort = () => reject(tx.error ?? new Error('导入事务中止'));
  });
}
