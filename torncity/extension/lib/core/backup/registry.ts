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
  dateKey?: (row: BackupRow) => string | undefined;  // 有 → 分片；无 → 单文件
  shardByMonth?: boolean;                            // true = dateKey 按月分片（YYYY-MM）；缺省按年（YYYY）
  cloudMonths?: number;                              // 云端只保留最近 N 个月（含当月）：超窗分片不上传、云端已存的删掉（2026-12-06 logs=3）
  keepRow?: (row: BackupRow) => boolean;             // 行级过滤（settings 剔敏感键/备份自身状态）
  group?: string;                                    // 布局 v2（2026-12-06）：收进组目录（如 company/），文件名用短名
  fileBase?: string;                                 // 分组域的文件基名（finance / employee / employee-notes）；未分组 = 域 id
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
    // 布局 v2：公司三域收进 company/ 组（公司数据聚在一处，用户 2026-12-06 定）；域 id 冻结不变，文件头仍带原 id
    id: 'company-finance', label: '经营数据', store: 'finance_daily', keyPath: 'date', version: 2,
    dateKey: (r) => (typeof r?.date === 'string' ? r.date : undefined), group: 'company', fileBase: 'finance',
  },
  {
    id: 'employee-snapshots', label: '员工快照', store: 'snapshots', keyPath: 'date', version: 1,
    dateKey: (r) => (typeof r?.date === 'string' ? r.date : undefined), group: 'company', fileBase: 'employee',
  },
  { id: 'employee-notes', label: '员工备注', store: 'employee_notes', keyPath: 'player_id', version: 1, group: 'company', fileBase: 'employee-notes' },
  {
    // 行业周聚合：官方无历史接口，丢一周就永久缺一周 → 核心级（技术文档 §11.1）
    id: 'industry-weekly', label: '行业周快照', store: 'industry_week', keyPath: 'key', version: 1,
    dateKey: (r) => (typeof r?.week === 'string' ? r.week : undefined),
  },
  // 帮派战目标快照（faction_targets）与训练快照（training_daily）已彻底移除备份域（2026-12-06 用户裁定）：
  // 前者是「重扫即覆盖」的纯缓存，备份副本反而可能在 overwrite 恢复时盖掉新扫数据；
  // 后者 v0.6.33 起天数是纯公式，历史快照只喂健身房解锁判定（最新一条）/ driftOf 对账 / 模式 A 对照，用户判定不值得备份。
  // store 与采集逻辑保留（业务功能不受影响）；老备份文件里的这两个域导入时按「未知业务域」跳过；
  // 曾用 noCloud 标记做过「只本地不云」，但云备份模式下本地 auto/manual 同样不写——等于哪里都不备，遂彻底移除
  // 个人日志（原 economy-logs，2026-12-06 用户改名：存的是官方 user→log 全部个人日志，不止经济）。
  // 按月分片（用户裁定）：一天约 290 条 → 年度文件 20–35 MB，年内每天变 → 增量粒度=分片，等于每天全量重传大文件；
  // 按月后当月文件仅 2–3 MB，过去月份不可变、永不再传。老 economy-logs 文件靠域别名（validateBackupFile）兼容
  {
    id: 'logs', label: '个人日志', store: 'econ_log', keyPath: 'id', version: 1,
    dateKey: (r) => (typeof r?.ts === 'number' ? new Date(r.ts * 1000).toISOString().slice(0, 7) : undefined),
    shardByMonth: true,
    // 云端只保留最近 3 个月（用户 2026-12-06 裁定）：业务用不到更早的日志，网盘没必要无限增长；
    // 换设备恢复也就天然只有 3 个月。本地备份（纯本地模式）不受此限——那是唯一的全历史归档层
    cloudMonths: 3,
  },
  // 经济收益配置 + 手动科目合并为一个域（用户 2026-12-06「对我就是一个业务的配置」；DB v12 起两个 store 合一，
  // 行以 kind 区分 config / manual）。version 2：v1 文件（只有 config 行）仍可导入
  { id: 'economy-config', label: '经济收益配置', store: 'econ_config', keyPath: 'id', version: 2 },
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

/** 按域声明分片：dateKey 有 → 按「年 / 月（shardByMonth）」分组（无日期键的行防御性丢弃）；无 → 单 all 分片 */
export function partitionDomain(domain: BackupDomainMeta, rows: BackupRow[]): Shard[] {
  // 先落到局部常量：TS 不会把 `domain.keepRow` 的窄化带进闭包，写成 `!` 只是把风险挪到运行时
  const keep = domain.keepRow;
  const kept = keep ? rows.filter((r) => keep(r)) : rows;
  const dateKey = domain.dateKey;
  if (!dateKey) {
    return [{ shardKey: 'all', meta: { type: 'all', count: kept.length }, rows: kept }];
  }
  const keyOf = (date: string): string => (domain.shardByMonth ? date.slice(0, 7) : date.slice(0, 4));
  const byKey = new Map<string, BackupRow[]>();
  for (const r of kept) {
    const date = dateKey(r);
    if (!date) continue;
    const k = keyOf(date);
    const arr = byKey.get(k);
    if (arr) arr.push(r); else byKey.set(k, [r]);
  }
  return [...byKey.entries()]
    .sort((a, b) => (a[0] < b[0] ? -1 : 1))
    .map(([year, rs]) => ({
      shardKey: year,
      meta: { type: 'year', year: Number(year.slice(0, 4)), from: minDate(rs, dateKey), to: maxDate(rs, dateKey), count: rs.length },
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

/** 分组域的文件基名（company/finance-2026.json 这种短名风格，用户 2026-12-06 定）；未分组域 = 域 id */
function baseNameOf(domain: BackupDomainMeta): string {
  return domain.fileBase ?? domain.id;
}

/** 云端分片保留窗口的下限（2026-12-06 logs=3）：早于它的月份分片不上云、云端已存的删掉；null = 无窗口限制。
 *  含当月共 N 个月（如 N=3 在 2026-12 → 下限 2026-10）。按 UTC 算，与 shardByMonth 的 dateKey 同口径。 */
export function cloudCutoff(domain: BackupDomainMeta, now = new Date()): string | null {
  if (!domain.cloudMonths) return null;
  const d = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - (domain.cloudMonths - 1), 1));
  return d.toISOString().slice(0, 7);
}

/** 从云端文件名反解分片键（davSegments 命名的逆运算）；非分片文件返回 null。
 *  未分组分片域文件名 = `${shardKey}.json`（logs/2026-08.json）；分组域 = `${短名}-${shardKey}.json`（company/finance-2026.json）。 */
export function shardKeyFromFileName(domain: BackupDomainMeta, fileName: string): string | null {
  if (!fileName.endsWith('.json')) return null;
  const stem = fileName.slice(0, -'.json'.length);
  if (domain.group) {
    const base = domain.fileBase ?? domain.id;
    return stem.startsWith(`${base}-`) ? stem.slice(base.length + 1) : null;
  }
  return stem === domain.id ? null : stem;   // 未分组单文件域 = `${domain.id}.json`
}

/** WebDAV 远端路径段（相对远端根目录；客户端统一补 {dir} 前缀，勿再手拼 dir，否则双重前缀 409）。
 *  布局 v2：分组域 → {kind}/{group}/{短名}[-年份].json；未分组域维持 v1 布局（单文件平铺 / 按年域开子目录）。
 *  本地落盘路径 = [BACKUP_ROOT, ...段]（见 autoPath / manualPath）。 */
export function davSegments(
  kind: 'auto' | 'manual', round: string | undefined, domain: BackupDomainMeta, shardKey: string,
): string[] {
  const base: string[] = kind === 'auto' ? ['auto'] : ['manual', round ?? ''];
  const file = shardKey === 'all' ? `${baseNameOf(domain)}.json` : `${baseNameOf(domain)}-${shardKey}.json`;
  if (domain.group) return [...base, domain.group, file];
  return shardKey === 'all' ? [...base, `${domain.id}.json`] : [...base, domain.id, `${shardKey}.json`];
}

/** 相对浏览器下载目录的 auto 路径 */
export function autoPath(domain: BackupDomainMeta, shardKey: string): string {
  return [BACKUP_ROOT, ...davSegments('auto', undefined, domain, shardKey)].join('/');
}
/** 相对浏览器下载目录的 manual 路径 */
export function manualPath(round: string, domain: BackupDomainMeta, shardKey: string): string {
  return [BACKUP_ROOT, ...davSegments('manual', round, domain, shardKey)].join('/');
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
      plans.push(makeShardPlan(domain, shard, autoPath(domain, shard.shardKey), appVersion, now));
    }
  }
  return plans;
}

/** 手动完整备份计划：全量，不比水位线 */
export function planManualExport(inputs: ExportDomainInput[], appVersion: string, now = Date.now(), round = roundStamp()): ShardPlan[] {
  const plans: ShardPlan[] = [];
  for (const { domain, rows } of inputs) {
    for (const shard of partitionDomain(domain, rows)) {
      plans.push(makeShardPlan(domain, shard, manualPath(round, domain, shard.shardKey), appVersion, now));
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
  // 老备份兼容（2026-12-06）：economy-manual 域已并入 economy-config（DB v12，行以 kind 区分），
  // economy-logs 已改名 logs（按月分片）——旧文件都按新域导入
  const rawDomain = typeof o.domain === 'string' ? o.domain : '';
  const legacyId = rawDomain === 'economy-manual' ? 'economy-config' : rawDomain === 'economy-logs' ? 'logs' : rawDomain;
  const domain = getDomain(legacyId);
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
