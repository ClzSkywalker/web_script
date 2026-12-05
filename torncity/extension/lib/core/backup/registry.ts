// 备份模块 · 纯函数与域注册表（Node 可测，禁 DOM/chrome/network）—— 需求 docs/common/备份模块-需求文档.md
// 域 id 是对外标识（目录名/文件头 domain 字段），自 v1 起冻结，与内部 IndexedDB store 名解耦；
// 分片 = 业务域级配置（有 dateKey 按年、无则单文件），不是全局规则（需求 §4）。
import type { StoreName } from '../db';

export const BACKUP_FORMAT = 'torn-workbench-backup';
export const CONTAINER_VER = 1;
export const BACKUP_ROOT = 'TornWorkbench';
export const MANUAL_KEEP_ROUNDS = 10;                 // manual 轮次保留数（需求 §6.2）

export type BackupRow = Record<string, unknown>;

// —— 域定义 ——

export interface BackupDomainMeta {
  id: string;                                        // 冻结的对外标识
  label: string;                                     // UI 显示名
  store: StoreName;                                  // 数据所在 IndexedDB store
  keyPath: string;                                   // 行主键（导入判重用）
  version: number;                                   // 域内 schema 版本
  dateKey?: (row: BackupRow) => string | undefined;  // 有 → 按年分片；无 → 单文件
  keepRow?: (row: BackupRow) => boolean;             // 行级过滤（settings 剔敏感键/备份自身状态）
}

/** settings 行过滤：backup.* 是备份模块自身状态（水位线/轮次），恢复旧值会破坏增量判断，绝不入备份；
 *  敏感键（key/password/token/webdav…）一并剔除兜底（API key 本就存 chrome.storage.local，不在此 store）。 */
export function filterSensitiveSetting(row: BackupRow): boolean {
  const key = String(row?.key ?? '');
  // 用户 2026-12-04 明确要求：凭据必须随备份走（Torn API key / FF Scouter key / 飞花 token）。
  // 三者由 lib/app/credentialsBackup.ts 镜像成 cred.* 行，这里整类放行；WebDAV 密码仍不备份
  //（它是够到备份的钥匙，写进备份等于把钥匙锁进箱子）。
  if (/^cred\./.test(key)) return true;
  return !/(^backup\.|api.?key|password|secret|token|webdav)/i.test(key);
}

export const BACKUP_DOMAINS: BackupDomainMeta[] = [
  {
    id: 'company-finance', label: '经营数据', store: 'finance_daily', keyPath: 'date', version: 2,
    dateKey: (r) => (typeof r?.date === 'string' ? r.date : undefined),
  },
  {
    id: 'employee-snapshots', label: '员工快照', store: 'snapshots', keyPath: 'date', version: 1,
    dateKey: (r) => (typeof r?.date === 'string' ? r.date : undefined),
  },
  { id: 'employee-notes', label: '员工备注', store: 'employee_notes', keyPath: 'player_id', version: 1 },
  {
    // 行业周聚合：官方无历史接口，丢一周就永久缺一周 → 核心级（技术文档 §11.1）
    id: 'industry-weekly', label: '行业周快照', store: 'industry_week', keyPath: 'key', version: 1,
    dateKey: (r) => (typeof r?.week === 'string' ? r.week : undefined),
  },
  // 帮派战目标快照：临时缓存性质（重扫即覆盖），单文件域不分片
  { id: 'faction-targets', label: '帮派战目标快照', store: 'faction_targets', keyPath: 'factionId', version: 1 },
  // 训练规划每日快照：30 天窗口是预测模型的地基，随备份域走（按年分片）
  { id: 'training-snapshots', label: '训练快照', store: 'training_daily', keyPath: 'date', version: 1, dateKey: (r) => (typeof r?.date === 'string' ? r.date : undefined) },
  // 经济收益：原始日志按年分片（一天约 290 条，30 天约 8.7k 条）；快照按年后分片；手动项单文件
  {
    id: 'economy-logs', label: '经济收益日志', store: 'econ_log', keyPath: 'id', version: 1,
    dateKey: (r) => (typeof r?.ts === 'number' ? String(new Date(r.ts * 1000).getUTCFullYear()) : undefined),
  },
  {
    id: 'economy-snapshots', label: '经济收益快照', store: 'econ_snapshot', keyPath: 'date', version: 1,
    dateKey: (r) => (typeof r?.date === 'string' ? r.date : undefined),
  },
  { id: 'economy-manual', label: '经济收益手动项', store: 'econ_manual', keyPath: 'id', version: 1 },
  { id: 'economy-config', label: '经济收益配置', store: 'econ_config', keyPath: 'id', version: 1 },
  // 监视目标与规则：跨设备同步「盯谁、盯什么」——换机器不用重建；事件流水不同步（那是本机提醒，同步会重复弹窗）
  { id: 'watch-targets', label: '监视目标', store: 'watch_target', keyPath: 'xid', version: 1 },
  { id: 'settings', label: '设置', store: 'settings', keyPath: 'key', version: 1, keepRow: filterSensitiveSetting },
];

export function getDomain(id: string): BackupDomainMeta | undefined {
  return BACKUP_DOMAINS.find((d) => d.id === id);
}

// —— 文件头 / 分片 ——

export interface ShardMeta {
  type: 'year' | 'all';
  year?: number;
  from?: string;                                     // 该分片内最小日期（year 分片）
  to?: string;
  count: number;
}

export interface BackupHeader {
  format: string;
  containerVer: number;
  appVersion: string;
  createdAt: number;
  domain: string;
  domainVer: number;
  shard: ShardMeta;
}

export type BackupFile = BackupHeader & { rows: BackupRow[] };

export interface Shard { shardKey: string; meta: ShardMeta; rows: BackupRow[]; }

/** 按域声明分片：dateKey 有 → 按年分组（无日期键的行防御性丢弃）；无 → 单 all 分片 */
export function partitionDomain(domain: BackupDomainMeta, rows: BackupRow[]): Shard[] {
  // 先落到局部常量：TS 不会把 `domain.keepRow` 的窄化带进闭包，写成 `!` 只是把风险挪到运行时
  const keep = domain.keepRow;
  const kept = keep ? rows.filter((r) => keep(r)) : rows;
  const dateKey = domain.dateKey;
  if (!dateKey) {
    return [{ shardKey: 'all', meta: { type: 'all', count: kept.length }, rows: kept }];
  }
  const byYear = new Map<string, BackupRow[]>();
  for (const r of kept) {
    const date = dateKey(r);
    if (!date) continue;
    const y = date.slice(0, 4);
    const arr = byYear.get(y);
    if (arr) arr.push(r); else byYear.set(y, [r]);
  }
  return [...byYear.entries()]
    .sort((a, b) => (a[0] < b[0] ? -1 : 1))
    .map(([year, rs]) => ({
      shardKey: year,
      meta: { type: 'year', year: Number(year), from: minDate(rs, dateKey), to: maxDate(rs, dateKey), count: rs.length },
      rows: rs,
    }));
}

function minDate(rows: BackupRow[], dateKey: NonNullable<BackupDomainMeta['dateKey']>): string {
  let m = '';
  for (const r of rows) { const d = dateKey(r); if (d && (!m || d < m)) m = d; }
  return m;
}
function maxDate(rows: BackupRow[], dateKey: NonNullable<BackupDomainMeta['dateKey']>): string {
  let m = '';
  for (const r of rows) { const d = dateKey(r); if (d && d > m) m = d; }
  return m;
}

// —— 水位线（需求 §6.1）：{count, hash} 双判据；hash 覆盖「同键覆盖后内容变化但 count 不变」场景 ——

export interface WatermarkEntry { count: number; hash: string; }
export type Watermarks = Record<string, Record<string, WatermarkEntry>>;   // domainId → shardKey

/** FNV-1a 32bit → 8 位 hex；仅用于变化检测，非安全摘要 */
export function fnv1aHex(s: string): string {
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return (h >>> 0).toString(16).padStart(8, '0');
}

export function rowsHash(rows: BackupRow[]): string {
  return fnv1aHex(JSON.stringify(rows));
}

export function shardChanged(wm: WatermarkEntry | undefined, rows: BackupRow[]): boolean {
  if (!wm) return true;
  return !(wm.count === rows.length && wm.hash === rowsHash(rows));
}

/** 备份提醒（需求 §6.1）：remindDays=0 关闭；从未备份过（lastAutoAt=0）不提醒（新装机静默） */
export function isOverdue(lastAutoAt: number, remindDays: number, now = Date.now()): boolean {
  if (!remindDays || lastAutoAt <= 0) return false;
  return now - lastAutoAt > remindDays * 86_400_000;
}

// —— 导出计划 ——

export interface ShardPlan {
  domainId: string;
  shardKey: string;
  filename: string;                                  // 相对浏览器下载目录的路径
  json: string;
  watermark: WatermarkEntry;                         // 落盘成功后才允许写入水位线
}

/** 目录名承载域名、文件名即年份（需求 §5.1）；单文件域直接平铺无子文件夹 */
export function autoPath(domainId: string, shardKey: string): string {
  return shardKey === 'all'
    ? `${BACKUP_ROOT}/auto/${domainId}.json`
    : `${BACKUP_ROOT}/auto/${domainId}/${shardKey}.json`;
}
export function manualPath(round: string, domainId: string, shardKey: string): string {
  return shardKey === 'all'
    ? `${BACKUP_ROOT}/manual/${round}/${domainId}.json`
    : `${BACKUP_ROOT}/manual/${round}/${domainId}/${shardKey}.json`;
}
/** manual 轮次目录名：本地时间 YYYYMMDD-HHmmss */
export function roundStamp(d = new Date()): string {
  const p = (n: number, w = 2) => String(n).padStart(w, '0');
  return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}`;
}

export interface ExportDomainInput { domain: BackupDomainMeta; rows: BackupRow[]; }

export function makeShardPlan(domain: BackupDomainMeta, shard: Shard, filename: string, appVersion: string, now: number): ShardPlan {
  const json = JSON.stringify({
    format: BACKUP_FORMAT,
    containerVer: CONTAINER_VER,
    appVersion,
    createdAt: now,
    domain: domain.id,
    domainVer: domain.version,
    shard: shard.meta,
    rows: shard.rows,
  });
  return { domainId: domain.id, shardKey: shard.shardKey, filename, json, watermark: { count: shard.rows.length, hash: rowsHash(shard.rows) } };
}

/** 用分页导出的「一个分片的行」直接组 Shard（不再先 partition 整表；审核 F2） */
export function shardOf(domain: BackupDomainMeta, shardKey: string, rows: BackupRow[]): Shard {
  const keep = domain.keepRow;
  const kept = keep ? rows.filter((r) => keep(r)) : rows;
  const dateKey = domain.dateKey;
  if (!dateKey) return { shardKey: 'all', meta: { type: 'all', count: kept.length }, rows: kept };
  return {
    shardKey,
    meta: { type: 'year', year: Number(shardKey.slice(0, 4)), from: minDate(kept, dateKey), to: maxDate(kept, dateKey), count: kept.length },
    rows: kept,
  };
}

/** 自动备份计划：水位线过滤（无变化的分片不产出计划 → 磁盘文件保持不动） */
export function planAutoExport(inputs: ExportDomainInput[], watermarks: Watermarks, appVersion: string, now = Date.now()): ShardPlan[] {
  const plans: ShardPlan[] = [];
  for (const { domain, rows } of inputs) {
    for (const shard of partitionDomain(domain, rows)) {
      if (!shardChanged(watermarks[domain.id]?.[shard.shardKey], shard.rows)) continue;
      plans.push(makeShardPlan(domain, shard, autoPath(domain.id, shard.shardKey), appVersion, now));
    }
  }
  return plans;
}

/** 手动完整备份计划：全量，不比水位线 */
export function planManualExport(inputs: ExportDomainInput[], appVersion: string, now = Date.now(), round = roundStamp()): ShardPlan[] {
  const plans: ShardPlan[] = [];
  for (const { domain, rows } of inputs) {
    for (const shard of partitionDomain(domain, rows)) {
      plans.push(makeShardPlan(domain, shard, manualPath(round, domain.id, shard.shardKey), appVersion, now));
    }
  }
  return plans;
}

// —— 导入（需求 §7） ——

export type ImportMode = 'merge' | 'overwrite';
export interface ImportStats { applied: number; skipped: number; overwritten: number; }
export function emptyStats(): ImportStats { return { applied: 0, skipped: 0, overwritten: 0 }; }

export function validateBackupFile(obj: unknown): { ok: true; file: BackupFile } | { ok: false; reason: string } {
  if (typeof obj !== 'object' || obj === null) return { ok: false, reason: '不是 JSON 对象' };
  const o = obj as Record<string, unknown>;
  if (o.format !== BACKUP_FORMAT) return { ok: false, reason: '不是本工具的备份文件' };
  if (o.containerVer !== CONTAINER_VER) return { ok: false, reason: `容器版本不支持（${String(o.containerVer)}）` };
  const domain = typeof o.domain === 'string' ? getDomain(o.domain) : undefined;
  if (!domain) return { ok: false, reason: '未知业务域（可能由更新版本的扩展导出）' };
  if (typeof o.domainVer !== 'number' || o.domainVer > domain.version) {
    return { ok: false, reason: `文件版本较新（${String(o.domainVer)} > ${domain.version}），请先升级扩展` };
  }
  const shard = o.shard as ShardMeta | undefined;
  if (!shard || (shard.type !== 'year' && shard.type !== 'all') || typeof shard.count !== 'number') {
    return { ok: false, reason: 'shard 字段非法' };
  }
  if (!Array.isArray(o.rows)) return { ok: false, reason: 'rows 字段非法' };
  return {
    ok: true,
    file: {
      format: o.format,
      containerVer: o.containerVer,
      appVersion: String(o.appVersion ?? ''),
      createdAt: Number(o.createdAt ?? 0),
      domain: domain.id,
      domainVer: o.domainVer,
      shard,
      rows: o.rows as BackupRow[],
    },
  };
}

export interface ImportPlan { toWrite: BackupRow[]; stats: ImportStats; }

/** 导入判重：merge=先到先得保留本机（缺省）；overwrite=覆盖已有；无主键行防御性跳过 */
export function planImport(existingKeys: ReadonlySet<string>, rows: BackupRow[], keyPath: string, mode: ImportMode): ImportPlan {
  const toWrite: BackupRow[] = [];
  const stats = emptyStats();
  for (const r of rows) {
    const k = r?.[keyPath];
    if (k === undefined || k === null || k === '') { stats.skipped++; continue; }
    const key = String(k);
    if (existingKeys.has(key)) {
      if (mode === 'overwrite') { stats.overwritten++; toWrite.push(r); }
      else stats.skipped++;
    } else {
      stats.applied++;
      toWrite.push(r);
    }
  }
  return { toWrite, stats };
}
