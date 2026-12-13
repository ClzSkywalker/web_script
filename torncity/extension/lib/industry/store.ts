// 行业分析域 · I/O：四张表的读写与事务
// 事务边界（技术文档 §2.3）：prev → company → week/meta 三阶段提交；中断最多留一步差，下次同步自然修正。
import { CONFIG } from '../core/config';
import { DB, type StoreName } from '../core/db';
import { aggregateWeek, diffSnapshots, weekKeyUTC } from './model';
import type { CompanyStaff, IndustryCompany, IndustryMeta, IndustryWeekRow } from './types';

const STORES = {
  company: 'industry_company',
  prev: 'industry_prev',
  week: 'industry_week',
  meta: 'industry_meta',
  staff: 'industry_company_staff',
} as const satisfies Record<string, StoreName>;

/** 单事务批量写（多行 put + 可选前置操作）；任一步失败整体回滚 */
async function writeTx(stores: StoreName[], fn: (tx: IDBTransaction) => void): Promise<void> {
  const db = await DB.init();
  await new Promise<void>((resolve, reject) => {
    const tx = db.transaction(stores, 'readwrite');
    fn(tx);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error ?? new Error('行业数据写入失败'));
    tx.onabort = () => reject(tx.error ?? new Error('行业数据写入中止'));
  });
}

/** 删除某类型全部行（按主键前缀区间，不依赖索引游标） */
function deleteByType(tx: IDBTransaction, store: StoreName, typeId: number): void {
  const os = tx.objectStore(store);
  const range = IDBKeyRange.bound(`${typeId}:`, `${typeId}:\uffff`);
  os.openCursor(range).onsuccess = (e) => {
    const cur = (e.target as IDBRequest<IDBCursorWithValue | null>).result;
    if (!cur) return;
    cur.delete();
    cur.continue();
  };
}

export async function loadCompanies(typeId: number): Promise<IndustryCompany[]> {
  return DB.getAllByIndex<IndustryCompany>(STORES.company, 'by_type', typeId);
}

export async function loadPrevCompanies(typeId: number): Promise<IndustryCompany[]> {
  return DB.getAllByIndex<IndustryCompany>(STORES.prev, 'by_type', typeId);
}

/**
 * 按公司 id 反查本地名录（0 请求）：公司详情只有 id 没有 typeId，
 * 先靠这张快照确定行业类型与目标公司名，命中不到才在页面里从 profile 读取。
 */
export async function findIndustryCompany(companyId: number): Promise<IndustryCompany | null> {
  const id = Number(companyId);
  if (!Number.isInteger(id) || id <= 0) return null;
  const all = await DB.getAll<IndustryCompany>(STORES.company);
  return all.find((c) => Number(c.id) === id) ?? null;
}

/** 周聚合行，按周升序 */
export async function loadWeeks(typeId: number): Promise<IndustryWeekRow[]> {
  const rows = await DB.getAllByIndex<IndustryWeekRow>(STORES.week, 'by_type', typeId);
  return rows.sort((a, b) => (a.week < b.week ? -1 : a.week > b.week ? 1 : 0));
}

export async function loadMeta(typeId: number): Promise<IndustryMeta | null> {
  const row = await DB.get<IndustryMeta>(STORES.meta, typeId);
  return row ?? null;
}

export async function loadAllMetas(): Promise<IndustryMeta[]> {
  return DB.getAll<IndustryMeta>(STORES.meta);
}

/** 每个类型的最新周行（列表页 39 行：一次全表读，39 × 52 周规模可接受） */
export async function latestWeekPerType(): Promise<Map<number, IndustryWeekRow>> {
  const all = await DB.getAll<IndustryWeekRow>(STORES.week);
  const map = new Map<number, IndustryWeekRow>();
  for (const row of all) {
    const cur = map.get(row.typeId);
    if (!cur || row.week > cur.week) map.set(row.typeId, row);
  }
  return map;
}

export interface CommitInput {
  typeId: number;
  rows: IndustryCompany[];
  companiesTimestamp: number;
  syncedAt: number;
  /** 覆盖指定周（默认取当前 UTC 周） */
  week?: string;
}

/**
 * 一次同步落库：prev ← 旧 company，company ← 新行，week/meta ← 聚合。
 * 返回写入的周行（供 store 直接插入趋势序列，避免再读一次）。
 */
export async function commitType(input: CommitInput): Promise<IndustryWeekRow> {
  const { typeId, rows, companiesTimestamp, syncedAt } = input;
  const prev = await loadCompanies(typeId);
  const diff = diffSnapshots(prev, rows);
  const week = input.week ?? weekKeyUTC(syncedAt);
  const weekRow = aggregateWeek(rows, { typeId, week, companiesTimestamp, syncedAt }, diff);

  await writeTx([STORES.prev], (tx) => {
    const os = tx.objectStore(STORES.prev);
    deleteByType(tx, STORES.prev, typeId);
    for (const row of prev) os.put(row);
  });

  await writeTx([STORES.company], (tx) => {
    const os = tx.objectStore(STORES.company);
    deleteByType(tx, STORES.company, typeId);
    for (const row of rows) os.put(row);
  });

  await writeTx([STORES.week, STORES.meta], (tx) => {
    tx.objectStore(STORES.week).put(weekRow);
    tx.objectStore(STORES.meta).put({
      typeId,
      syncedAt,
      companiesTimestamp,
      total: rows.length,
      weeks: 0,                    // 由 refreshMetaCounts 补齐（避免事务内二次查询）
    } satisfies IndustryMeta);
  });

  return weekRow;
}

/** 重算 meta 的 weeks 计数（恢复备份后也调用一次） */
export async function refreshMetaCounts(typeId: number): Promise<void> {
  const [weeks, meta] = await Promise.all([loadWeeks(typeId), loadMeta(typeId)]);
  if (!meta) return;
  await DB.put(STORES.meta, { ...meta, weeks: weeks.length });
}

/** 清空四张表（设置页「清除行业数据」） */
export async function clearIndustryData(): Promise<void> {
  await writeTx([STORES.company, STORES.prev, STORES.week, STORES.meta, STORES.staff], (tx) => {
    for (const s of Object.values(STORES)) tx.objectStore(s).clear();
  });
}

// ── 岗位基准采样（需求 §12.4；DB v11） ──

/** 某类型全部已采样本（7 天 TTL 由调用方判断） */
export async function loadStaff(typeId: number): Promise<CompanyStaff[]> {
  return DB.getAllByIndex<CompanyStaff>(STORES.staff, 'by_type', Number(typeId));
}

/** 批量写入样本（单事务；同键覆盖 = 最新一次采样） */
export async function saveStaff(rows: CompanyStaff[]): Promise<void> {
  if (!rows.length) return;
  await DB.putMany(STORES.staff, rows);
}

/** 样本是否仍新鲜（CONFIG.TTL_STAFF_MS = 7 天） */
export function isStaffFresh(row: CompanyStaff | null | undefined, now = Date.now()): boolean {
  return !!row && now - Number(row.ts) < CONFIG.TTL_STAFF_MS;
}
