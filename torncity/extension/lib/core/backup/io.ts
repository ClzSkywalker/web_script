// 备份 I/O 编排：导出落盘（chrome.downloads）/ WebDAV 云同步 / 导入恢复 / 水位线与状态存取
// —— 需求 docs/common/备份模块-需求文档.md §5-§8。纯逻辑（分片/水位线/判重/路径/校验）在 registry.ts，
// 协议实现在 webdav.ts；本文件只做 IO 编排，无业务规则。
// 合规：外部写 = 本地下载目录（downloads 权限）+ 用户自有 WebDAV 网盘（optional host 权限，凭据不出本机）。
import { browser } from '#imports';
import { DB, getSetting, setSetting } from '../db';
import {
  BACKUP_DOMAINS, MANUAL_KEEP_ROUNDS, autoPath, getDomain, makeShardPlan, manualPath,
  planImport, roundStamp, shardChanged, validateBackupFile,
  type BackupDomainMeta, type ImportMode, type ImportStats, type WatermarkEntry, type Watermarks,
} from './registry';
import { forEachDomainShard, importDomainRows } from './domains';
import { WebdavClient, type WebdavConfig } from './webdav';
import { getWebdavConfig, setWebdavState } from './webdavConfig';
import { logger } from '../log';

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

export type BackupChannel = 'alarm' | 'collect' | 'startup' | 'page' | 'manual-button';
export const AUTO_THROTTLE_MS = 24 * 3600 * 1000;      // 非 alarm 通道的节流（需求 §6.1）

export interface CloudSyncResult { uploaded: number; error?: string; }
export interface BackupRunResult { wroteFiles: number; cloud?: CloudSyncResult; }
export interface ManualRunResult { stamp: string; files: number; cloudError?: string; }
export interface ManualRound { stamp: string; ts: number; fileIds: number[]; }

function appVersion(): string {
  try { return browser?.runtime?.getManifest?.().version ?? 'dev'; } catch { return 'dev'; }
}

/** 落盘到下载目录：页面环境用 blob URL；SW 无 createObjectURL → data URL。
 *  conflictAction 'overwrite'=原地覆盖（auto），'uniquify'=防撞名（manual）。 */
async function saveFile(filename: string, json: string, conflict: 'overwrite' | 'uniquify'): Promise<number | null> {
  const dl = (browser as { downloads?: { download(o: { url: string; filename: string; conflictAction: string; saveAs: boolean }): Promise<number> } } | undefined)?.downloads;
  if (!dl?.download) throw new Error('downloads API 不可用（权限缺失或非扩展环境）');
  let url: string;
  let revoke = false;
  if (typeof document !== 'undefined' && typeof URL.createObjectURL === 'function') {
    url = URL.createObjectURL(new Blob([json], { type: 'application/json' }));
    revoke = true;
  } else {
    url = 'data:application/json;charset=utf-8,' + encodeURIComponent(json);
  }
  try {
    const id = await dl.download({ url, filename, conflictAction: conflict, saveAs: false });
    return typeof id === 'number' ? id : null;
  } finally {
    if (revoke) setTimeout(() => URL.revokeObjectURL(url), 30_000);
  }
}

// —— 自动备份（水位线增量）：WebDAV 启用 → 仅云同步（不碰本地下载目录）；未启用 → 本地落盘降级 ——

export async function runAutoBackup(): Promise<BackupRunResult> {
  await DB.init();
  const cfg = await getWebdavConfig();
  const version = appVersion();
  if (cfg?.enabled) {
    // 云备份模式（2026-11-29）：分片只上传 WebDAV，不写本地下载目录。SW 内落盘只能走 data: URL，
    // Chrome 会忽略 filename 参数（Chromium 已知问题）→ 文件落成「下载 (N).json」且下载历史条目
    // 持续膨胀（用户实测反馈纯噪音）；云端已是完整副本，本地落盘仅保留给未配置网盘的降级路径。
    const cloud = await syncCloud(version);
    await setSetting(K_LAST_ERROR, cloud.error ?? null);
    if (!cloud.error) await setSetting(K_LAST_AUTO, Date.now());
    return { wroteFiles: cloud.uploaded, cloud };
  }
  // 本地降级路径（云备份未启用时的唯一备份层）：落盘到下载目录，水位线增量。
  // 2026-12-03 起按分片流式导出（审核 F2）：一次只持有一年的行，写完即释放——
  // 此前 exportAllDomainRows() 把全部域的全部行读进内存，econ_log 三年就是几十 MB 的峰值。
  //
  // 分片级容错（2026-11-29）：原先任一分片失败会作废整轮（水位线与 lastAutoAt 都不落库）→
  // 每个触发点全量重试，开弹窗触发的轮次还会反复弹下载 UI 顶掉弹窗。改为单分片失败只跳过它：
  // 成功者照常记水位线（下次不再写），失败者下次触发自动重试（覆盖式语义，无半态）；
  // 全部成功才推进节流时钟 lastAutoAt，失败摘要记 backup.lastError 供设置页展示。
  const watermarks = (await getSetting<Watermarks>(K_WATERMARKS)) ?? {};
  let failed = 0;
  let wrote = 0;
  let seen = 0;
  for (const domain of BACKUP_DOMAINS) {
    await forEachDomainShard(domain, async (shard) => {
      seen++;
      const wm: Record<string, WatermarkEntry> = watermarks[domain.id] ?? {};
      if (!shardChanged(wm[shard.shardKey], shard.rows)) return;   // 内容没变：磁盘文件保持不动
      const plan = makeShardPlan(domain, shard, autoPath(domain.id, shard.shardKey), version, Date.now());
      try {
        await saveFile(plan.filename, plan.json, 'overwrite');
        wm[shard.shardKey] = plan.watermark;
        watermarks[domain.id] = wm;
        wrote++;
      } catch (e) {
        failed++;
        log.warn(`分片落盘失败：${plan.filename}`, e);
      }
    });
  }
  await setSetting(K_WATERMARKS, watermarks);
  if (failed === 0) await setSetting(K_LAST_AUTO, Date.now());
  await setSetting(K_LAST_ERROR, failed ? `最近一轮 ${failed}/${seen} 个分片写入失败（详情见 SW 控制台）` : null);
  return { wroteFiles: wrote };
}

/** 云同步（auto 镜像，同名覆盖上传）：失败不影响本地备份，错误记录到 webdavState。
 *  与本地一样按分片流式导出（审核 F2），一次只持有一年的行。 */
async function syncCloud(version: string): Promise<CloudSyncResult> {
  const cfg = await getWebdavConfig();
  if (!cfg?.enabled) return { uploaded: 0 };
  try {
    const client = new WebdavClient(cfg);
    const cloudWm = (await getSetting<Watermarks>(K_CLOUD_WATERMARKS)) ?? {};
    let uploaded = 0;
    for (const domain of BACKUP_DOMAINS) {
      await forEachDomainShard(domain, async (shard) => {
        const wm: Record<string, WatermarkEntry> = cloudWm[domain.id] ?? {};
        if (!shardChanged(wm[shard.shardKey], shard.rows)) return;
        // WebDAV 路径均相对远端根目录（客户端统一补 {dir} 前缀，勿再手拼 dir，否则双重前缀 409）
        const path = shard.shardKey === 'all' ? ['auto', `${domain.id}.json`] : ['auto', domain.id, `${shard.shardKey}.json`];
        await client.ensureDir(path.slice(0, -1));
        const plan = makeShardPlan(domain, shard, autoPath(domain.id, shard.shardKey), version, Date.now());
        await client.putFile(path, plan.json);
        wm[shard.shardKey] = plan.watermark;
        cloudWm[domain.id] = wm;
        uploaded++;
      });
    }
    await setSetting(K_CLOUD_WATERMARKS, cloudWm);
    await setWebdavState({ lastSyncAt: Date.now(), lastError: null });
    return { uploaded };
  } catch (e) {
    const error = (e as Error)?.message ?? '未知错误';
    await setWebdavState({ lastSyncAt: Date.now(), lastError: error }).catch(() => { /* ignore */ });
    return { uploaded: 0, error };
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
      if (!(browser as { runtime?: { id?: string } })?.runtime?.id) return null;
      const resp: unknown = await browser.runtime.sendMessage({ type: 'backup:maybe', channel });
      return resp as BackupRunResult | null;
    } catch (e) {
      log.warn(`备份触发转发失败（${channel}）`, e);
      return null;
    }
  }
  try {
    await DB.init();
    const enabled = (await getSetting<boolean>(K_AUTO_ENABLED)) ?? true;
    if (!enabled) return null;
    const last = (await getSetting<number>(K_LAST_AUTO)) ?? 0;
    if (channel !== 'alarm' && Date.now() - last < AUTO_THROTTLE_MS) return null;
    return await runAutoBackup();
  } catch (e) {
    const msg = `自动备份失败（${channel}）：${(e as Error)?.message ?? String(e)}`;
    log.warn(msg, e);
    await setSetting(K_LAST_ERROR, msg).catch(() => { /* DB 不可用时写不进去，仅控制台 */ });
    return null;
  }
}

// —— 手动完整备份（manual 时间戳轮次；云端镜像 + 远端滚窗，需求 §6.2/§8） ——

export async function runManualBackup(): Promise<ManualRunResult> {
  await DB.init();
  const stamp = roundStamp();
  const version = appVersion();
  const ids: number[] = [];
  let files = 0;
  // 手动备份是「全量轮次」：不分水位线，但同样按分片流式导出（审核 F2）
  for (const domain of BACKUP_DOMAINS) {
    await forEachDomainShard(domain, async (shard) => {
      const plan = makeShardPlan(domain, shard, manualPath(stamp, domain.id, shard.shardKey), version, Date.now());
      const id = await saveFile(plan.filename, plan.json, 'uniquify');
      if (typeof id === 'number') ids.push(id);
      files++;
    });
  }
  await setSetting(K_LAST_MANUAL, Date.now());
  const rounds = (await getSetting<ManualRound[]>(K_ROUNDS)) ?? [];
  rounds.push({ stamp, ts: Date.now(), fileIds: ids });
  // 超限轮次：删除自建文件（用户已移走/下载历史被清 → 静默跳过，不影响保留窗口推进）
  const excess = rounds.slice(0, Math.max(0, rounds.length - MANUAL_KEEP_ROUNDS));
  for (const r of excess) {
    for (const id of r.fileIds) {
      try { await browser.downloads.removeFile(id); await browser.downloads.erase({ id }); } catch { /* ignore */ }
    }
  }
  await setSetting(K_ROUNDS, rounds.slice(-MANUAL_KEEP_ROUNDS));

  // 云端镜像：上传本轮 + 远端 manual 滚窗（PROPFIND 列轮次目录 → DELETE 超限轮，递归删除）
  let cloudError: string | undefined;
  try {
    const cfg = await getWebdavConfig();
    if (cfg?.enabled) {
      await uploadManualRound(cfg, stamp, version);
      const client = new WebdavClient(cfg);
      const remote = (await client.listDir(['manual'])).filter((e) => e.isDir).map((e) => e.name).sort();
      for (const old of remote.slice(0, Math.max(0, remote.length - MANUAL_KEEP_ROUNDS))) {
        await client.deleteRec(['manual', old]).catch(() => { /* 单轮失败不阻塞 */ });
      }
      await setWebdavState({ lastSyncAt: Date.now(), lastError: null });
    }
  } catch (e) {
    cloudError = (e as Error)?.message ?? '未知错误';
    await setWebdavState({ lastError: cloudError }).catch(() => { /* ignore */ });
  }
  return { stamp, files, ...(cloudError ? { cloudError } : {}) };
}

/** 本地 manual 计划 → 云端同构路径（相对远端根目录；客户端统一补 {dir} 前缀）。
 *  与本地一致按分片流式导出，一次只持有一年的行（审核 F2）。 */
async function uploadManualRound(cfg: WebdavConfig, stamp: string, version: string): Promise<void> {
  const client = new WebdavClient(cfg);
  await client.ensureDir(['manual', stamp]);
  for (const domain of BACKUP_DOMAINS) {
    await forEachDomainShard(domain, async (shard) => {
      const segments = shard.shardKey === 'all'
        ? ['manual', stamp, `${domain.id}.json`]
        : ['manual', stamp, domain.id, `${shard.shardKey}.json`];
      const plan = makeShardPlan(domain, shard, manualPath(stamp, domain.id, shard.shardKey), version, Date.now());
      await client.putFile(segments, plan.json);
    });
  }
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
