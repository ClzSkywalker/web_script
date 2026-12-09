// 备份 I/O 编排：导出落盘（chrome.downloads）/ WebDAV 云同步 / 导入恢复 / 水位线与状态存取
// —— 需求 docs/common/备份模块-需求文档.md §5-§8。纯逻辑（分片/水位线/判重/路径/校验）在 registry.ts，
// 协议实现在 webdav.ts；本文件只做 IO 编排，无业务规则。
// 合规：外部写 = 本地下载目录（downloads 权限）+ 用户自有 WebDAV 网盘（optional host 权限，凭据不出本机）。
// 扩展句柄一律经 core/chrome.ts 取（不用 #imports）：本文件要在 vitest 的 node 环境里跑 fake-indexeddb（tests/backup.io.test.ts）。
import { chromeApi } from '../chrome';
import { DB, getSetting, setSetting } from '../db';
import {
  BACKUP_DOMAINS, BASELINE_DOMAINS, BACKUP_ROOT, MANUAL_KEEP_ROUNDS, autoPath, cloudCutoff, davSegments, getDomain, makeBaselineForDomain,
  makeShardPlan, manualPath, matchAutoPath, mergeCollectRows, planImport, remoteFileChanged, resolveRow3way, roundStamp, rowHash, shardChanged,
  shardKeyFromFileName, validateBackupFile,
  type BackupFile, type BackupDomainMeta, type BackupRow, type ConflictArchiveEntry, type ConflictDecision, type ConflictItem,
  type ImportMode, type ImportStats, type RemoteStamp, type RemoteStamps, type SyncBaseline, type WatermarkEntry, type Watermarks,
} from './registry';
import { exportDomainRows, forEachDomainShard, importDomainRows, readDomainShard } from './domains';
import { WebdavClient, type WebdavConfig } from './webdav';
import { getWebdavConfig, setWebdavState } from './webdavConfig';
import { logger } from '../log';
import { webLocks } from '../locks';
import { createBlobUrl, revokeBlobUrl } from '../offscreen';
import { trackDownloadName } from '../downloadName';
import { whenUiClosed } from './uiGate';

const log = logger('backup');

// settings 中的备份自身状态（不入备份文件，见 registry.filterSensitiveSetting）
const K_WATERMARKS = 'backup.watermarks';            // 本地 auto 落盘水位线
const K_CLOUD_WATERMARKS = 'backup.cloud.watermarks'; // 云端水位线（与本地独立，云同步自愈的关键）
const K_LAST_AUTO = 'backup.lastAutoAt';
const K_LAST_MANUAL = 'backup.lastManualAt';
const K_LAST_ERROR = 'backup.lastError';             // 最近一轮自动备份失败摘要（null=正常；^backup\. 过滤保证不入备份文件）
const K_ROUNDS = 'backup.manualRounds';
const K_AUTO_ENABLED = 'backup.autoEnabled';
const K_REMIND_DAYS = 'backup.remindDays';
const K_LAYOUT = 'backup.layoutVer';
// —— 轻量同步（P3，需求 §8.1）——
const K_DEVICE_ID = 'backup.deviceId';               // 本机设备身份（写入远端 meta.json，面板展示用）
const K_BASELINE = 'backup.cloud.baseline';          // 同步基线：用户域行级 hash（3-way 判定 + 删除传播）
const K_ETAGS = 'backup.cloud.etags';                // 增量拉取检测：远端文件 etag/lastmod 快照
const K_CONFLICTS = 'backup.cloud.conflicts';        // 真冲突挂起队列
const K_ARCHIVE = 'backup.conflictArchive';          // 裁决落选值归档（封顶 20 条，可找回）
const META_PATH = ['meta.json'];                     // 远端根目录设备标记（信息性，auto/ 之外）
const ARCHIVE_KEEP = 20;

// 布局 v5（2026-12-06）：faction-targets / training-snapshots 彻底移除备份域——v2 公司分组、v3 economy-snapshots
// 移除、v4 logs 按月分片照旧生效；noCloud 机制随最后两个使用域移除而退役（云备份模式下 noCloud 域本地同样
// 不写，等于哪里都不备，语义不再成立）。旧 → 新迁移 = 清两级水位线（只是变化检测状态，清掉不丢数据）→
// 下一轮全量重写；云端旧路径在新文件确认存在后删除（cleanupLegacyCloud）。本地下载目录里的旧文件扩展删不掉
//（downloads API 只能删下载记录不能删文件），需手动清理（清单见版本记录 v0.16.6 追加 4）。
const LAYOUT_VER = 5;

/** 首次运行时执行一次布局升级，返回「本轮是否刚迁移」（迁移轮 = 水位线已清 → 全量重写）。 */
async function ensureLayoutMigrated(): Promise<boolean> {
  const ver = (await getSetting<number>(K_LAYOUT)) ?? 0;
  if (ver >= LAYOUT_VER) return false;
  await setSetting(K_WATERMARKS, {});
  await setSetting(K_CLOUD_WATERMARKS, {});
  await setSetting(K_LAYOUT, LAYOUT_VER);
  log.info('备份布局升级到 v5：水位线已清，本轮全量重写新路径');
  return true;
}

export type BackupChannel = 'alarm' | 'collect' | 'startup' | 'page' | 'manual-button';
export const AUTO_THROTTLE_MS = 24 * 3600 * 1000;      // 非 alarm 通道的节流（需求 §6.1）

export interface CloudSyncResult { uploaded: number; error?: string; conflicts: number; }
export interface BackupRunResult {
  wroteFiles: number;
  cloud?: CloudSyncResult;
  localSkipped?: boolean;         // 本轮没有本地落盘
  localSkipReason?: 'no-webdav';  // 自动备份只在云端跑：未配置 WebDAV → 不产生任何本地文件
  conflicts?: number;             // 云同步后挂起的真冲突行数（>0 时 UI 弹裁决弹窗 / 面板提醒）
}
export interface ManualRunResult {
  stamp: string;
  files: number;                  // 写进本地下载目录的文件数
  localSkipped?: boolean;         // 本地段没跑（cloud = 云备份模式下只落云端；no-downloads = 环境没有 downloads API）
  localSkipReason?: 'cloud' | 'no-downloads';
  localError?: string;            // 本地段中途失败（已写出的文件照常登记，随滚窗清理）
  cloudFiles?: number;            // 云端收到的文件数；缺省 = 这一轮没有云端副本（未启用 WebDAV，或上传失败）
  cloudError?: string;
}
export interface ManualRound { stamp: string; ts: number; fileIds: number[]; }
type LocalOutcome = Pick<ManualRunResult, 'files' | 'localSkipped' | 'localSkipReason' | 'localError'>;
type CloudOutcome = Pick<ManualRunResult, 'cloudFiles' | 'cloudError'>;

function appVersion(): string {
  try { return chromeApi()?.runtime?.getManifest?.().version ?? 'dev'; } catch { return 'dev'; }
}

/** 落盘到下载目录：页面环境用 blob URL；SW 无 DOM → 请 offscreen document 生成 blob URL（SW 里 data: URL
 *  会被 Chromium 忽略 filename）；offscreen 不可用时退回 data: URL。文件名统一由 onDeterminingFilename
 *  监听器兜底（saveFile 先 trackDownloadName 登记，见 core/downloadName.ts）：Chromium 150+ 对 blob: URL
 *  忽略 filename 参数（用户 158 实测落成 blob UUID.json）。
 *  conflictAction 'overwrite'=原地覆盖（auto），'uniquify'=防撞名（manual）。 */
async function saveFile(filename: string, json: string, conflict: 'overwrite' | 'uniquify'): Promise<number | null> {
  const dl = chromeApi()?.downloads;
  if (!dl) throw new Error('downloads API 不可用（权限缺失或非扩展环境）');
  await whenUiClosed();                       // 下载 UI 会抢焦点顶掉弹窗：等 action popup 关掉再落盘
  const { url, release } = await downloadUrl(json);
  try {
    await trackDownloadName(url, filename, conflict);
    const id = await dl.download({ url, filename, conflictAction: conflict, saveAs: false });
    return typeof id === 'number' ? id : null;
  } finally {
    release();
  }
}

/** 文本 → 可下载的 URL + 回收回调（延后 30s 回收：下载管理器可能还没取走内容） */
async function downloadUrl(json: string): Promise<{ url: string; release: () => void }> {
  if (typeof document !== 'undefined' && typeof URL.createObjectURL === 'function') {
    const url = URL.createObjectURL(new Blob([json], { type: 'application/json' }));
    return { url, release: () => setTimeout(() => URL.revokeObjectURL(url), 30_000) };
  }
  const offscreenUrl = await createBlobUrl(json);
  if (offscreenUrl) return { url: offscreenUrl, release: () => setTimeout(() => void revokeBlobUrl(offscreenUrl), 30_000) };
  log.warn('offscreen blob URL 不可用，退回 data: URL（文件名由 onDeterminingFilename 兜底，备份内容不受影响）');
  return { url: 'data:application/json;charset=utf-8,' + encodeURIComponent(json), release: () => { /* data: URL 无需回收 */ } };
}

/** 备份全程单飞（Web Lock，同起源跨 SW/页面互斥）。
 *  2026-12-09 用户实测：两个触发点几乎同时到达 → 两轮都读到 lastAutoAt=0 → 两轮并发全量重写，
 *  落盘文件交叉（同一域出现两次）。锁把「读节流时钟 → 跑一轮 → 写节流时钟」整段串行化，
 *  后到的那轮排到锁后，被已推进的 lastAutoAt 挡掉。无 Web Locks 的环境（Node 单测）退回单上下文语义。 */
const BACKUP_LOCK = 'tci:backup-run';
async function withBackupLock<T>(fn: () => Promise<T>): Promise<T> {
  const locks = webLocks();
  if (typeof locks?.request !== 'function') return fn();
  return locks.request(BACKUP_LOCK, fn);
}

// —— 自动备份（2026-12-09 用户决策：自动备份 = 云端备份）——
// WebDAV 启用 → 双向轻量同步；未配置 → 直接跳过，不产生任何本地文件（数据保留在扩展 IndexedDB，
// 用户接受的取舍：无网盘 = 无异地备份）。重装后点图标落 auto/settings.json 的首跑现象随之消失；
// 本地文件只有「完整备份」按钮会写（manual 轮次，用户主动行为）。

async function runAutoBackupUnlocked(): Promise<BackupRunResult> {
  await DB.init();
  const cfg = await getWebdavConfig();
  if (!cfg?.enabled) return { wroteFiles: 0, localSkipped: true, localSkipReason: 'no-webdav' };
  const version = appVersion();
  const migrated = await ensureLayoutMigrated();
  // 云备份模式（2026-11-29）：分片只上传 WebDAV，不写本地下载目录。背景之一是当年 SW 只能走 data: URL、
  // Chromium 忽略 filename 参数（文件落成「下载 (N).json」，下载历史条目持续膨胀，用户实测反馈纯噪音）；
  // 2026-12-09 起文件名已由 downloadName 监听器兜底。P3（2026-12-07）：升级为双向轻量同步（增量拉取 →
  // 行级合并 → 冲突裁决 → 上传），需求 §8.1。
  const cloud = await syncTwoWay(version, migrated);
  await setSetting(K_LAST_ERROR, cloud.error ?? null);
  if (!cloud.error) await setSetting(K_LAST_AUTO, Date.now());
  return { wroteFiles: cloud.uploaded, cloud, conflicts: cloud.conflicts };
}

/** 对外入口：整轮备份持单飞锁（见 withBackupLock）。内部各段一律调 Unlocked 版本，避免重入自锁。 */
export function runAutoBackup(): Promise<BackupRunResult> {
  return withBackupLock(runAutoBackupUnlocked);
}

/** 轻量同步（P3，需求 §8.1）：auto 通道从「单向同名覆盖」升级为「增量拉取 → 行级合并 → 冲突裁决 → 上传」。
 *  拉取：PROPFIND 清单逐文件比对 backup.cloud.etags（etag/lastmod，服务器都不给 → 保守拉一次），只 GET 变化分片；
 *    采集域同键取行内 ts 新（mergeCollectRows）；logs 纯补缺（官方行不可变）；
 *    用户域（BASELINE_DOMAINS）行级 3-way 对照 backup.cloud.baseline——含删除传播（基线行清单充当墓碑替代）。
 *  真冲突挂起：记 backup.cloud.conflicts，所在分片本轮不上传不再拉取；页面上下文由调用方弹裁决弹窗。
 *  上传：复用云端水位线增量；拉取合并改过的分片水位线判定「变了」→ 自动重传并集（对端回滚/删错由此自愈）。
 *  收尾：写 meta.json（信息性）+ 基线 + etags + 冲突队列。手动完整备份 / 本地备份 / 文件恢复全部不动。
 *  结构（检视 M-001，2026-12-09）：原 ~180 行单函数拆为 loadSyncContext → pullRemoteChanges →
 *  uploadShards → cleanupOverWindow → persistSyncState 五段，共享状态收敛在 SyncContext，各段可独立单测；
 *  行为与拆分前逐行等价（仅拉取段的本机分片读取换 readDomainShard，见检视 M-002）。 */

/** 一轮轻量同步的共享状态（跨段可变量唯一持有处，禁止子函数再开本地副本） */
interface SyncContext {
  version: string;
  client: WebdavClient;
  deviceId: string;
  /** 云端水位线（上传段增量判定，收尾整体落库） */
  cloudWm: Watermarks;
  /** 用户域行级 hash 基线（拉取 3-way / 上传后重建，收尾整体落库） */
  baseline: SyncBaseline;
  prevStamps: RemoteStamps;
  /** 本轮 etag 快照（拉取回填 + 上传记长度，收尾整体覆盖落库） */
  nextStamps: RemoteStamps;
  /** 挂起冲突队列（裁决前不拉不推所在分片） */
  pending: ConflictItem[];
  heldPaths: Set<string>;
  pendingIds: Set<string>;
  remoteFiles: { path: string[]; name: string; etag?: string; lastmod?: string; size?: number }[];
  remoteByPath: Map<string, string[]>;
  cutoffs: Map<string, string | null>;
}

/** 装载共享状态：WebDAV 客户端 / 云端 meta / 三份同步状态 / 挂起冲突 / 远端清单 */
async function loadSyncContext(version: string, client: WebdavClient): Promise<SyncContext> {
  const deviceId = await getDeviceId();
  // 云端上次写入者（信息性）：面板据此提示「云端上次由哪台设备更新」；老版本对端不写 meta → 读不到即无提示
  const metaText = await client.getFile(META_PATH);
  if (metaText !== null) {
    const meta = parseCloudMeta(metaText);
    if (meta) await setWebdavState({ lastRemoteMeta: meta }).catch(() => { /* ignore */ });
  }
  const pending = await getConflicts();
  const remoteFiles = await client.listRecursive(['auto'], 3);
  return {
    version,
    client,
    deviceId,
    cloudWm: (await getSetting<Watermarks>(K_CLOUD_WATERMARKS)) ?? {},
    baseline: (await getSetting<SyncBaseline>(K_BASELINE)) ?? {},
    prevStamps: (await getSetting<RemoteStamps>(K_ETAGS)) ?? {},
    nextStamps: {},
    pending,
    heldPaths: new Set(pending.map((c) => c.shardPath)),
    pendingIds: new Set(pending.map((c) => c.id)),
    remoteFiles,
    remoteByPath: new Map(remoteFiles.map((f) => [f.path.join('/'), f.path] as const)),
    cutoffs: new Map(BACKUP_DOMAINS.map((d) => [d.id, cloudCutoff(d)] as const)),
  };
}

/** 拉取段：只 GET「远端清单里有 + etag/lastmod 变了 + 无挂起冲突」的文件，按域类型落库。
 *  返回本轮新产生的真冲突（调用方并入挂起队列）。 */
async function pullRemoteChanges(ctx: SyncContext): Promise<ConflictItem[]> {
  const conflicts: ConflictItem[] = [];
  for (const f of ctx.remoteFiles) {
    const rel = f.path.join('/');
    if (ctx.heldPaths.has(rel)) continue;                // 挂起分片：不拉不推，等裁决
    const m = matchAutoPath(rel);
    if (!m) continue;                                    // 非备份布局文件：不碰
    const { domain, shardKey } = m;
    const cutoff = ctx.cutoffs.get(domain.id);
    if (cutoff && shardKey < cutoff) continue;           // 超窗分片不拉（云端本不该有）
    const stamp: RemoteStamp = { etag: f.etag, lastmod: f.lastmod, size: f.size };
    const prev = ctx.prevStamps[rel];
    // 自己上一轮上传的同长度结果不重复拉：长度比对只对采集大文件生效——用户域文件小，
    // 同长度改值（阈值 25→30）完全可能，永远老实 GET 保正确性
    const lenMatchesOwn = !BASELINE_DOMAINS.has(domain.id)
      && prev?.size !== undefined && stamp.size !== undefined && stamp.size === prev.size;
    if (!remoteFileChanged(prev, stamp) || lenMatchesOwn) {
      ctx.nextStamps[rel] = stamp;                       // 未拉取也要回填当前戳：K_ETAGS 整体覆盖持久化，
      continue;                                          // 漏回填会让未变文件下轮 prev 缺失 → 隔轮全量重拉
    }
    const text = await ctx.client.getFile(f.path);
    if (text === null) continue;
    let file: BackupFile;
    try {
      const v = validateBackupFile(JSON.parse(text));
      if (!v.ok) continue;                               // 坏文件隔离：不拉不记戳（下轮保守重拉）
      file = v.file;
    } catch { continue; }
    if (file.domain !== domain.id) continue;             // 文件头与路径不符（布局异常）：跳过
    ctx.nextStamps[rel] = stamp;

    if (domain.id === 'logs') {
      // 纯补缺：官方日志行不可变，同 id 必同值（getAllKeys 与「从云端恢复」同口径；整表读内存）
      const existing = new Set((await DB.getAllKeys(domain.store)).map(String));
      const plan = planImport(existing, file.rows, domain.keyPath, 'merge');
      await importDomainRows(domain, plan.toWrite);
      continue;
    }

    // 只持有被拉分片对应的本机行（检视 M-002：readDomainShard 按 shardKey 直接定范围，
    // 替代「forEachDomainShard 全域流式遍历找匹配分片」——N 个远端文件不再触发 N 次全表游标）
    const localRows = await readDomainShard(domain, shardKey);
    const localByKey = new Map(localRows.map((r) => [String(r[domain.keyPath]), r] as const));

    if (BASELINE_DOMAINS.has(domain.id)) {
      const base = ctx.baseline[domain.id] ?? {};
      const remoteKeys = new Set<string>();
      const writes: BackupRow[] = [];
      const removes: IDBValidKey[] = [];
      for (const r of file.rows) {
        const k = r?.[domain.keyPath];
        if (k === undefined || k === null || k === '') continue;
        const key = String(k);
        remoteKeys.add(key);
        const act = resolveRow3way(base[key], localByKey.get(key), r);
        if (act.kind === 'write-local') {
          writes.push(act.row);
          ctx.baseline[domain.id] = { ...(ctx.baseline[domain.id] ?? {}), [key]: rowHash(act.row) };
        } else if (act.kind === 'conflict') {
          conflicts.push({ id: `${domain.id}:${key}`, domainId: domain.id, key, rawKey: k as string | number, shardPath: rel, local: act.local, remote: act.remote });
        }
      }
      // 删除传播：基线有 & 本机有 & 云端此文件无 → 云端删过 → 本机同步删 + 基线条目清掉
      for (const r of localRows) {
        const k = r?.[domain.keyPath];
        if (k === undefined || k === null || k === '') continue;
        const key = String(k);
        if (base[key] !== undefined && !remoteKeys.has(key)) {
          removes.push(k as IDBValidKey);
          const nb = { ...(ctx.baseline[domain.id] ?? {}) };
          delete nb[key];
          ctx.baseline[domain.id] = nb;
        }
      }
      if (writes.length) await importDomainRows(domain, writes);
      if (removes.length) await DB.removeMany(domain.store, removes);
      continue;
    }

    // 采集域（company-finance / employee-snapshots / industry-weekly）：同键取行内 ts 较新
    const collectWrites = mergeCollectRows(localByKey, file.rows, domain.keyPath);
    if (collectWrites.length) await importDomainRows(domain, collectWrites);
  }
  return conflicts;
}

async function syncTwoWay(version: string, migrated = false): Promise<CloudSyncResult> {
  const cfg = await getWebdavConfig();
  if (!cfg?.enabled) return { uploaded: 0, conflicts: 0 };
  try {
    const client = new WebdavClient(cfg);
    const ctx = await loadSyncContext(version, client);
    const pulled = await pullRemoteChanges(ctx);
    const { uploaded, nextQueue } = await uploadShards(ctx, pulled);

    // 超窗清理：扫本轮列出的远端清单（不是猜分片键——反解不出分片键的文件不动，只认
    // davSegments 命名的文件，避免误删网盘上的其他东西）
    await cleanupOverWindow(ctx);

    // —— 收尾持久化 ——
    await persistSyncState(ctx, nextQueue);
    if (migrated) await cleanupLegacyCloud(ctx.client);
    await ctx.client.putFile(META_PATH, JSON.stringify({
      format: CLOUD_META_FORMAT, metaVer: 1, deviceId: ctx.deviceId, appVersion: version, lastSyncAt: Date.now(),
    })).catch((e) => log.warn('meta.json 写入失败（不影响备份结果，下轮重写）', e));
    return { uploaded, conflicts: nextQueue.length };
  } catch (e) {
    const error = (e as Error)?.message ?? '未知错误';
    log.warn('轻量同步失败', e);
    await setWebdavState({ lastSyncAt: Date.now(), lastError: error }).catch(() => { /* ignore */ });
    return { uploaded: 0, error, conflicts: 0 };
  }
}

/** 上传段：云端水位线增量；挂起冲突的分片整片跳过；用户域整文件上传成功后基线对齐到本机内容。
 *  返回上传文件数与最终挂起队列（= 旧挂起 + 本轮新增，供收尾落库与冲突计数）。 */
async function uploadShards(ctx: SyncContext, newConflicts: ConflictItem[]): Promise<{ uploaded: number; nextQueue: ConflictItem[] }> {
  const nextQueue = [...ctx.pending, ...newConflicts.filter((c) => !ctx.pendingIds.has(c.id))];
  const uploadHeld = new Set(nextQueue.map((c) => c.shardPath));
  let uploaded = 0;
  const uploadedUserDomains = new Set<string>();
  for (const domain of BACKUP_DOMAINS) {
    const cutoff = ctx.cutoffs.get(domain.id);
    await forEachDomainShard(domain, async (shard) => {
      if (cutoff && shard.shardKey < cutoff) return;         // 超窗：不上传（云端清理在后统一做）
      const path = davSegments('auto', undefined, domain, shard.shardKey);
      const rel = path.join('/');
      if (uploadHeld.has(rel)) return;                       // 挂起分片不上传
      const wm: Record<string, WatermarkEntry> = ctx.cloudWm[domain.id] ?? {};
      const unchanged = !shardChanged(wm[shard.shardKey], shard.rows);
      if (unchanged && ctx.remoteByPath.has(rel)) return;    // 内容没变且云端还在：跳过
      await ctx.client.ensureDir(path.slice(0, -1));
      const plan = makeShardPlan(domain, shard, autoPath(domain, shard.shardKey), ctx.version, Date.now());
      await ctx.client.putFile(path, plan.json);
      wm[shard.shardKey] = plan.watermark;
      ctx.cloudWm[domain.id] = wm;
      uploaded++;
      // 记录上传长度：下轮拉取时采集大文件可按「同长度 = 自己上传的结果」跳过（用户域仍老实 GET）
      ctx.nextStamps[rel] = { size: plan.json.length };
      // 用户域是单文件域：整文件上传成功 → 基线对齐到当前本机内容
      if (BASELINE_DOMAINS.has(domain.id)) uploadedUserDomains.add(domain.id);
    });
  }
  for (const id of uploadedUserDomains) {
    const d = getDomain(id) as BackupDomainMeta;
    const rows = (await exportDomainRows(d)).filter((r) => (d.keepRow ? d.keepRow(r) : true));
    ctx.baseline[id] = makeBaselineForDomain(rows, d.keyPath);
  }
  return { uploaded, nextQueue };
}

/** 超窗清理：按云端保留窗口（cloudCutoff）删除远端超期分片；水位线同步裁剪（收尾一起落库） */
async function cleanupOverWindow(ctx: SyncContext): Promise<void> {
  for (const domain of BACKUP_DOMAINS) {
    const cutoff = ctx.cutoffs.get(domain.id);
    if (!cutoff) continue;
    const wm = ctx.cloudWm[domain.id];
    if (wm) for (const k of Object.keys(wm)) if (k < cutoff) delete wm[k];
    // 有 cutoff 的必然是分片域：用窗口键本身当占位分片键，保证拿到的是目录段（'all' 会走单文件形态）
    const dir = davSegments('auto', undefined, domain, cutoff).slice(0, -1).join('/');
    for (const f of ctx.remoteFiles) {
      const rp = f.path.join('/');
      if (!rp.startsWith(`${dir}/`)) continue;
      const key = shardKeyFromFileName(domain, f.name);
      if (!key || key >= cutoff) continue;
      await ctx.client.deleteRec(f.path).catch((e) => log.warn(`云端超窗分片删除失败：${rp}`, e));
    }
  }
}

/** 收尾持久化：云端水位线 / 基线 / etag 快照 / 冲突队列 / 面板状态（一轮的全部结果在此落库） */
async function persistSyncState(ctx: SyncContext, nextQueue: ConflictItem[]): Promise<void> {
  await setSetting(K_CLOUD_WATERMARKS, ctx.cloudWm);
  await setSetting(K_BASELINE, ctx.baseline);
  await setSetting(K_ETAGS, ctx.nextStamps);
  await setSetting(K_CONFLICTS, nextQueue);
  await setWebdavState({ lastSyncAt: Date.now(), lastError: null });
}

// —— 远端 meta.json（信息性设备标记）：面板展示「云端上次由谁更新」；不做任何拦截 ——

const CLOUD_META_FORMAT = 'torn-workbench-backup-meta';
export interface CloudMeta { deviceId: string; appVersion?: string; lastSyncAt?: number; }

function parseCloudMeta(text: string): CloudMeta | undefined {
  try {
    const o = JSON.parse(text) as Record<string, unknown>;
    if (o?.format !== CLOUD_META_FORMAT || typeof o.deviceId !== 'string') return undefined;
    return {
      deviceId: o.deviceId,
      appVersion: typeof o.appVersion === 'string' ? o.appVersion : undefined,
      lastSyncAt: typeof o.lastSyncAt === 'number' ? o.lastSyncAt : undefined,
    };
  } catch { return undefined; }
}

/** 本机设备身份：惰性生成（crypto.randomUUID，退化时间+随机），重装即新身份 */
async function getDeviceId(): Promise<string> {
  const existing = await getSetting<string>(K_DEVICE_ID);
  if (existing) return existing;
  const fresh = typeof crypto !== 'undefined' && 'randomUUID' in crypto
    ? crypto.randomUUID()
    : `dev-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
  await setSetting(K_DEVICE_ID, fresh);
  return fresh;
}

// —— 冲突队列与裁决（P3，需求 §8.1；UI 在 lib/stores/backup.ts + SettingsView 裁决弹窗） ——

async function getConflicts(): Promise<ConflictItem[]> {
  return (await getSetting<ConflictItem[]>(K_CONFLICTS)) ?? [];
}

/** 面板/弹窗读挂起冲突（含所在分片路径与双方行快照） */
export async function listConflicts(): Promise<ConflictItem[]> {
  await DB.init();
  return getConflicts();
}

/** 裁决应用：pick=local 保留本机**当前行**（用户可能挂起后又改过——基线对齐到当前行，不写库）；
 *  本机已删该行且选保留本机 → 删除生效：基线对齐到云端行内容（下轮拉取判「云端未改」不复活），
 *  上传段水位线检测本机缺行把云端行删掉，基线随上传重建清除。
 *  pick=cloud 把云端行写入本机。落选值进 backup.conflictArchive（封顶最近 20 条，可找回）。
 *  基线对齐到胜出行 → 上传/下轮拉取不再判冲突。返回剩余挂起数；>0 还有未裁决行。
 *  调用方在裁决后触发一次补传（runAutoBackup），把结果推上云端。 */
export async function resolveConflicts(decisions: ConflictDecision[]): Promise<{ resolved: number; remaining: number }> {
  await DB.init();
  const queue = await getConflicts();
  const byId = new Map(queue.map((c) => [c.id, c] as const));
  const resolvedIds = new Set<string>();
  const archive = (await getSetting<ConflictArchiveEntry[]>(K_ARCHIVE)) ?? [];
  const baseline: SyncBaseline = (await getSetting<SyncBaseline>(K_BASELINE)) ?? {};
  const now = Date.now();
  for (const d of decisions) {
    const item = byId.get(d.id);
    if (!item) continue;
    const domain = getDomain(item.domainId);
    if (!domain) continue;
    const keyAsIdb = item.rawKey ?? item.key;
    let winner: BackupRow;
    if (d.pick === 'cloud') {
      const current = await DB.get<BackupRow>(domain.store, keyAsIdb);
      await DB.put(domain.store, item.remote);
      winner = item.remote;
      archive.push({ ts: now, domainId: item.domainId, key: item.key, side: 'local', row: current ?? item.local });
    } else {
      // 保留本机：行还在 → 对齐当前行；本机已删（含挂起后补删）→ 删除生效（见函数头注释）
      const current = await DB.get<BackupRow>(domain.store, keyAsIdb);
      winner = current ?? item.remote;
      archive.push({ ts: now, domainId: item.domainId, key: item.key, side: 'cloud', row: item.remote });
    }
    baseline[item.domainId] = { ...(baseline[item.domainId] ?? {}), [item.key]: rowHash(winner) };
    resolvedIds.add(d.id);
  }
  const nextQueue = queue.filter((c) => !resolvedIds.has(c.id));
  await setSetting(K_ARCHIVE, archive.slice(-ARCHIVE_KEEP));
  await setSetting(K_BASELINE, baseline);
  await setSetting(K_CONFLICTS, nextQueue);
  return { resolved: resolvedIds.size, remaining: nextQueue.length };
}

/** 布局 v2 迁移的云端旧路径清理：新组目录确认非空（本轮全量重写已落）才删旧；
 *  单个删除失败只记日志，不影响备份结果（404 视为已删除，deleteRec 内部消化）。 */
async function cleanupLegacyCloud(client: WebdavClient): Promise<void> {
  const grouped = await client.listDir(['auto', 'company']).catch(() => []);
  if (!grouped.length) {
    log.warn('云端 company/ 组目录为空，跳过旧路径清理（下次迁移轮再试）');
    return;
  }
  for (const p of [['auto', 'company-finance'], ['auto', 'employee-snapshots'], ['auto', 'economy-manual.json'], ['auto', 'economy-snapshots.json'], ['auto', 'economy-logs'], ['auto', 'faction-targets.json'], ['auto', 'training-snapshots']]) {
    await client.deleteRec(p).catch((e) => log.warn(`云端旧路径删除失败：${p.join('/')}`, e));
  }
}

/** 手动备份节流入口：alarm 通道绕过节流；页面/采集/启动通道 24h 一次；失败静默（不打扰）。
 *  页面上下文（弹窗/全屏页/预览）调用时自动转发后台 SW：downloads 的下载 UI 会抢焦点顶掉弹窗
 *  ——路由锁在本函数而非各调用点，杜绝新触发点漏接（2026-11-29：finance 'collect' 曾绕过
 *  页面侧路由，在弹窗内直跑下载，是「点图标弹窗闪退」久治不愈的漏网路径）。
 *  SW 内执行前必须 DB.init()：getSetting 依赖已打开连接（DB.db 为 null 时 _tx 直接抛 TypeError），
 *  SW 生命周期里本函数可能是第一个 DB 使用者（不 init 则首次触备永远静默 no-op，Edge 实测定位）。 */
export async function maybeAutoBackup(channel: BackupChannel): Promise<BackupRunResult | null> {
  if (typeof window !== 'undefined') {
    // 页面环境：转发 SW（预览环境无扩展 runtime → 不备份）
    try {
      const runtime = chromeApi()?.runtime;
      if (!runtime?.id) return null;
      const resp: unknown = await runtime.sendMessage({ type: 'backup:maybe', channel });
      return resp as BackupRunResult | null;
    } catch (e) {
      log.warn(`备份触发转发失败（${channel}）`, e);
      return null;
    }
  }
  try {
    await DB.init();
    // 节流时钟的读取必须在锁内：两个触发点几乎同时到达时，抢到锁的那轮会把 lastAutoAt 推到现在，
    // 排到锁后的那轮读到的就是新值 → 直接被节流挡掉（锁外读的话两轮都读到 0，仍会并发全量重写）
    return await withBackupLock(async () => {
      const enabled = (await getSetting<boolean>(K_AUTO_ENABLED)) ?? true;
      if (!enabled) return null;
      const last = (await getSetting<number>(K_LAST_AUTO)) ?? 0;
      if (channel !== 'alarm' && Date.now() - last < AUTO_THROTTLE_MS) return null;
      return runAutoBackupUnlocked();
    });
  } catch (e) {
    const msg = `自动备份失败（${channel}）：${(e as Error)?.message ?? String(e)}`;
    log.warn(msg, e);
    await setSetting(K_LAST_ERROR, msg).catch(() => { /* DB 不可用时写不进去，仅控制台 */ });
    return null;
  }
}

// —— 手动完整备份（manual 时间戳轮次；云端镜像 + 远端滚窗，需求 §6.2/§8） ——

async function runManualBackupUnlocked(): Promise<ManualRunResult> {
  await DB.init();
  const stamp = roundStamp();
  const version = appVersion();
  const migrated = await ensureLayoutMigrated();
  const cfg = await getWebdavConfig();
  const cloudOnly = !!cfg?.enabled;

  // 云端在前，两段互不阻塞。本地段：云备份模式下整体跳过（2026-12-06，用户实测「完整备份连下 11 个
  // 下载(N).json」——本地重复归档只有噪音没有收益，云端 manual/<轮次> 已是带滚窗的时间点归档）；
  // 未启用 WebDAV 时本地段是唯一归档层，照常落盘。
  const cloud = await mirrorManualRound(stamp, version, migrated);
  const local = cloudOnly
    ? { files: 0, localSkipped: true, localSkipReason: 'cloud' as const }
    : await writeManualRound(stamp, version);

  // 至少一边完整落住才算「做过一次完整备份」
  if (cloud.cloudFiles !== undefined || (!local.localSkipped && !local.localError)) {
    await setSetting(K_LAST_MANUAL, Date.now());
  }
  return { stamp, ...local, ...cloud };
}

/** 对外入口：与自动备份共用单飞锁（两轮同时落盘会互相顶掉下载条目）。 */
export function runManualBackup(): Promise<ManualRunResult> {
  return withBackupLock(runManualBackupUnlocked);
}

/** 完整备份结果 → 提示文案与级别。各段如实汇报：跑没跑、成没成、为什么。 */
export function manualBackupToast(r: ManualRunResult): { text: string; level: 'success' | 'warning' | 'error' } {
  const cloudTried = r.cloudFiles !== undefined || !!r.cloudError;
  if (r.localSkipped && !cloudTried) {
    return { text: '完整备份未执行：当前环境不支持写入下载目录，请先启用云同步（WebDAV）', level: 'error' };
  }
  const parts: string[] = [];
  let tried = 0;
  let ok = 0;
  if (r.localSkipped) {
    parts.push(r.localSkipReason === 'cloud'
      ? '本地已跳过（云备份模式下完整备份只落云端）'
      : '本地已跳过（当前环境不支持写入下载目录）');
  } else {
    tried++;
    if (r.localError) parts.push(`本地写入失败：${r.localError}`);
    else { ok++; parts.push(`本地 ${BACKUP_ROOT}/manual/${r.stamp}/（${r.files} 个文件）`); }
  }
  if (cloudTried) {
    tried++;
    if (r.cloudError) parts.push(`云同步失败：${r.cloudError}`);
    else { ok++; parts.push(`云端 manual/${r.stamp}/（${r.cloudFiles} 个文件）`); }
  }
  if (!ok) return { text: `完整备份失败：${parts.join('；')}`, level: 'error' };
  return tried > ok
    ? { text: `完整备份部分完成：${parts.join('；')}`, level: 'warning' }
    : { text: `完整备份完成：${parts.join('；')}`, level: 'success' };
}

/** 云端镜像：上传本轮 + 远端 manual 滚窗（PROPFIND 列轮次目录 → DELETE 超限轮，递归删除）。
 *  未启用 WebDAV → 空结果（这一轮没有云端副本）；失败只带错误回来，不影响本地段。 */
async function mirrorManualRound(stamp: string, version: string, migrated = false): Promise<CloudOutcome> {
  const cfg = await getWebdavConfig();
  if (!cfg?.enabled) return {};
  try {
    const cloudFiles = await uploadManualRound(cfg, stamp, version);
    const client = new WebdavClient(cfg);
    const remote = (await client.listDir(['manual'])).filter((e) => e.isDir).map((e) => e.name).sort();
    for (const old of remote.slice(0, Math.max(0, remote.length - MANUAL_KEEP_ROUNDS))) {
      await client.deleteRec(['manual', old]).catch(() => { /* 单轮失败不阻塞 */ });
    }
    await setWebdavState({ lastSyncAt: Date.now(), lastError: null });
    if (migrated) await cleanupLegacyCloud(client);
    return { cloudFiles };
  } catch (e) {
    const cloudError = (e as Error)?.message ?? '未知错误';
    log.warn('云端镜像失败', e);
    await setWebdavState({ lastError: cloudError }).catch(() => { /* ignore */ });
    return { cloudError };
  }
}

/** 本地 manual 轮次：逐分片落盘、登记自建文件、滚窗清理（需求 §6.2）。
 *  没有 downloads API（PWA / 预览页）→ 整段跳过，不算失败。
 *  文件名由 downloadName 监听器兜底（2026-12-09）：Chromium 150+ 对 blob:/data: URL 忽略 filename 参数。
 *  中途失败不往上抛：已写出的文件是自建文件，照常登记进轮次——不登记就永远不进滚窗清理。 */
async function writeManualRound(stamp: string, version: string): Promise<LocalOutcome> {
  const downloads = chromeApi()?.downloads;
  if (!downloads) return { files: 0, localSkipped: true, localSkipReason: 'no-downloads' };
  const ids: number[] = [];
  let files = 0;
  let localError: string | undefined;
  try {
    // 手动备份是「全量轮次」：不分水位线，但同样按分片流式导出（审核 F2）
    for (const domain of BACKUP_DOMAINS) {
      await forEachDomainShard(domain, async (shard) => {
        const plan = makeShardPlan(domain, shard, manualPath(stamp, domain, shard.shardKey), version, Date.now());
        const id = await saveFile(plan.filename, plan.json, 'uniquify');
        if (typeof id === 'number') ids.push(id);
        files++;
      });
    }
  } catch (e) {
    localError = (e as Error)?.message ?? '未知错误';
    log.warn(`完整备份的本地段中断：已写出 ${files} 个分片`, e);
  }
  if (files > 0) {
    const rounds = (await getSetting<ManualRound[]>(K_ROUNDS)) ?? [];
    rounds.push({ stamp, ts: Date.now(), fileIds: ids });
    // 超限轮次：删除自建文件（用户已移走/下载历史被清 → 静默跳过，不影响保留窗口推进）
    const excess = rounds.slice(0, Math.max(0, rounds.length - MANUAL_KEEP_ROUNDS));
    for (const r of excess) {
      for (const id of r.fileIds) {
        try { await downloads.removeFile(id); await downloads.erase({ id }); } catch { /* ignore */ }
      }
    }
    await setSetting(K_ROUNDS, rounds.slice(-MANUAL_KEEP_ROUNDS));
  }
  return { files, ...(localError ? { localError } : {}) };
}

/** 本地 manual 计划 → 云端同构路径（相对远端根目录；客户端统一补 {dir} 前缀），返回上传的文件数。
 *  与本地一致按分片流式导出，一次只持有一年的行（审核 F2）。
 *  逐分片确保父目录：webdav 库的 PUT 不建父目录，而按年分片落在 manual/<轮次>/<域>/ 下——
 *  这一层此前没建过（只在轮次根目录建了一层），父目录不存在时服务器对 PUT 回 409。
 *  auto 那条路径（syncCloud）一直是逐分片 ensureDir，这里与它对齐；同一父目录只建一次。 */
async function uploadManualRound(cfg: WebdavConfig, stamp: string, version: string): Promise<number> {
  const client = new WebdavClient(cfg);
  const ensured = new Set<string>();
  let files = 0;
  for (const domain of BACKUP_DOMAINS) {
    const cutoff = cloudCutoff(domain);
    await forEachDomainShard(domain, async (shard) => {
      if (cutoff && shard.shardKey < cutoff) return;   // 云端保留窗口（logs=3 个月）：手动轮次与 auto 同规则，网盘不无限增长
      const segments = davSegments('manual', stamp, domain, shard.shardKey);
      const parent = segments.slice(0, -1).join('/');
      if (!ensured.has(parent)) {
        await client.ensureDir(segments.slice(0, -1));
        ensured.add(parent);
      }
      const plan = makeShardPlan(domain, shard, manualPath(stamp, domain, shard.shardKey), version, Date.now());
      await client.putFile(segments, plan.json);
      files++;
    });
  }
  return files;
}

// —— 恢复 ——

export interface FileImportResult {
  file: string;
  ok: boolean;
  reason?: string;
  label?: string;                    // 域显示名
  stats?: ImportStats;
}

/** 导入核心：条目化输入（本地 File 与云端 GET 共用同一套校验/判重/落库） */
export async function importFromTexts(entries: { name: string; text: string }[], mode: ImportMode): Promise<{ results: FileImportResult[] }> {
  await DB.init();
  const results: FileImportResult[] = [];
  for (const e of entries) {
    try {
      const v = validateBackupFile(JSON.parse(e.text));
      if (!v.ok) { results.push({ file: e.name, ok: false, reason: v.reason }); continue; }
      const domain = getDomain(v.file.domain) as BackupDomainMeta;
      const keys = await DB.getAllKeys(domain.store);
      const plan = planImport(new Set(keys.map(String)), v.file.rows, domain.keyPath, mode);
      await importDomainRows(domain, plan.toWrite);
      results.push({ file: e.name, ok: true, label: domain.label, stats: plan.stats });
    } catch (err) {
      results.push({ file: e.name, ok: false, reason: (err as Error)?.message || '解析失败' });
    }
  }
  return { results };
}

export async function importFromFiles(files: File[], mode: ImportMode): Promise<{ results: FileImportResult[] }> {
  const entries: { name: string; text: string }[] = [];
  for (const f of files) entries.push({ name: f.name, text: await f.text() });
  return importFromTexts(entries, mode);
}

/** 从云端恢复（主力换设备路径）：列 {远端}/auto/ 全部文件 → GET → 同一套导入流程（需求 §8） */
export async function restoreFromCloud(mode: ImportMode): Promise<{ results: FileImportResult[] }> {
  await DB.init();
  const cfg = await getWebdavConfig();
  if (!cfg?.enabled) throw new Error('未配置或未启用 WebDAV');
  const client = new WebdavClient(cfg);
  const files = await client.listRecursive(['auto'], 3);
  if (!files.length) throw new Error('云端 auto 目录为空（先完成一次同步）');
  const entries: { name: string; text: string }[] = [];
  for (const f of files) {
    const text = await client.getFile(f.path);
    if (text !== null) entries.push({ name: f.path.join('/'), text });
  }
  await setWebdavState({ lastError: null }).catch(() => { /* ignore */ });
  return importFromTexts(entries, mode);
}

/** 连接测试（保存配置时调用） */
export async function testWebdav(): Promise<string> {
  const cfg = await getWebdavConfig();
  if (!cfg) throw new Error('请先填写服务器 URL');
  return await new WebdavClient(cfg).testConnection();
}

// —— 状态与设置（设置页面板用） ——

export interface BackupState {
  lastAutoAt: number;
  lastManualAt: number;
  autoEnabled: boolean;
  remindDays: number;
  rounds: number;
  lastError: string | null;          // 最近一轮自动备份的失败摘要（设置页展示）
}

export async function getBackupState(): Promise<BackupState> {
  const rounds = (await getSetting<ManualRound[]>(K_ROUNDS)) ?? [];
  return {
    lastAutoAt: (await getSetting<number>(K_LAST_AUTO)) ?? 0,
    lastManualAt: (await getSetting<number>(K_LAST_MANUAL)) ?? 0,
    autoEnabled: (await getSetting<boolean>(K_AUTO_ENABLED)) ?? true,
    remindDays: (await getSetting<number>(K_REMIND_DAYS)) ?? 7,
    rounds: rounds.length,
    lastError: (await getSetting<string | null>(K_LAST_ERROR)) ?? null,
  };
}

export async function setAutoEnabled(v: boolean): Promise<void> { await setSetting(K_AUTO_ENABLED, v); }
export async function setRemindDays(d: number): Promise<void> { await setSetting(K_REMIND_DAYS, d); }
