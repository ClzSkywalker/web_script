// 备份 I/O 编排：导出落盘（chrome.downloads）/ WebDAV 云同步 / 导入恢复 / 水位线与状态存取
// —— 需求 docs/common/备份模块-需求文档.md §5-§8。纯逻辑（分片/水位线/判重/路径/校验）在 registry.ts，
// 协议实现在 webdav.ts；本文件只做 IO 编排，无业务规则。
// 合规：外部写 = 本地下载目录（downloads 权限）+ 用户自有 WebDAV 网盘（optional host 权限，凭据不出本机）。
// 扩展句柄一律经 core/chrome.ts 取（不用 #imports）：本文件要在 vitest 的 node 环境里跑 fake-indexeddb（tests/backup.io.test.ts）。
import { chromeApi } from '../chrome';
import { DB, getSetting, setSetting } from '../db';
import {
  BACKUP_DOMAINS, BACKUP_ROOT, MANUAL_KEEP_ROUNDS, autoPath, cloudCutoff, davSegments, getDomain, makeShardPlan, manualPath,
  planImport, roundStamp, shardChanged, shardKeyFromFileName, validateBackupFile,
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
const K_LAYOUT = 'backup.layoutVer';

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

export interface CloudSyncResult { uploaded: number; error?: string; }
export interface BackupRunResult {
  wroteFiles: number;
  cloud?: CloudSyncResult;
  localSkipped?: boolean;         // 当前环境没有 downloads API（PWA / 预览页）：这一轮哪里都没写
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

/** 落盘到下载目录：页面环境用 blob URL；SW 无 createObjectURL → data URL。
 *  conflictAction 'overwrite'=原地覆盖（auto），'uniquify'=防撞名（manual）。 */
async function saveFile(filename: string, json: string, conflict: 'overwrite' | 'uniquify'): Promise<number | null> {
  const dl = chromeApi()?.downloads;
  if (!dl) throw new Error('downloads API 不可用（权限缺失或非扩展环境）');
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
  const migrated = await ensureLayoutMigrated();
  if (cfg?.enabled) {
    // 云备份模式（2026-11-29）：分片只上传 WebDAV，不写本地下载目录。SW 内落盘只能走 data: URL，
    // Chrome 会忽略 filename 参数（Chromium 已知问题）→ 文件落成「下载 (N).json」且下载历史条目
    // 持续膨胀（用户实测反馈纯噪音）；云端已是完整副本，本地落盘仅保留给未配置网盘的降级路径。
    const cloud = await syncCloud(version, migrated);
    await setSetting(K_LAST_ERROR, cloud.error ?? null);
    if (!cloud.error) await setSetting(K_LAST_AUTO, Date.now());
    return { wroteFiles: cloud.uploaded, cloud };
  }
  // 网页形态（PWA / 本地预览）没有 downloads API，本地这一层不存在。此前不判，分片逐个失败后带着
  // wroteFiles=0 返回，界面据此提示「数据无变化，备份已是最新」（2026-12-05 修复）。
  if (!chromeApi()?.downloads) {
    const msg = '当前环境不支持写入下载目录（网页形态没有浏览器下载 API）：请启用 WebDAV 云备份';
    await setSetting(K_LAST_ERROR, msg);
    return { wroteFiles: 0, localSkipped: true };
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
      const plan = makeShardPlan(domain, shard, autoPath(domain, shard.shardKey), version, Date.now());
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
 *  与本地一样按分片流式导出（审核 F2），一次只持有一年的行。
 *  远端缺失自愈（2026-12-06，用户删空云端 auto 后只剩 1 个文件）：水位线只判「内容有没有变」，不判「云端文件在不在」
 *  ——手动删云端文件后，未变化的分片永远不重传。因此每轮先 PROPFIND 列云端 auto/ 全部文件，
 *  计划分片中云端缺失的强制重传（多一次列目录请求，换来删错也能自愈）。 */
async function syncCloud(version: string, migrated = false): Promise<CloudSyncResult> {
  const cfg = await getWebdavConfig();
  if (!cfg?.enabled) return { uploaded: 0 };
  try {
    const client = new WebdavClient(cfg);
    const cloudWm = (await getSetting<Watermarks>(K_CLOUD_WATERMARKS)) ?? {};
    const remote = new Set(
      (await client.listRecursive(['auto'], 3)).map((f) => f.path.join('/')),
    );
    // 云端保留窗口（2026-12-06 用户裁定，logs=3）：超窗月份业务用不到，网盘没必要无限增长——
    // 超窗分片不上传，云端已存的旧月份删除，水位线对应条目一并清掉。自愈不会复活它们：
    // 「计划中应该存在」的集合本就不含超窗分片。
    const cutoffs = new Map(BACKUP_DOMAINS.map((d) => [d.id, cloudCutoff(d)] as const));
    let uploaded = 0;
    for (const domain of BACKUP_DOMAINS) {
      const cutoff = cutoffs.get(domain.id);
      await forEachDomainShard(domain, async (shard) => {
        if (cutoff && shard.shardKey < cutoff) return;         // 超窗：不上传（云端清理在后统一做）
        const wm: Record<string, WatermarkEntry> = cloudWm[domain.id] ?? {};
        const path = davSegments('auto', undefined, domain, shard.shardKey);
        const unchanged = !shardChanged(wm[shard.shardKey], shard.rows);
        if (unchanged && remote.has(path.join('/'))) return;   // 内容没变且云端还在：跳过
        await client.ensureDir(path.slice(0, -1));
        const plan = makeShardPlan(domain, shard, autoPath(domain, shard.shardKey), version, Date.now());
        await client.putFile(path, plan.json);
        wm[shard.shardKey] = plan.watermark;
        cloudWm[domain.id] = wm;
        uploaded++;
      });
    }
    // 超窗清理：扫本轮开头列出的远端清单（不是猜分片键——反解不出分片键的文件不动，只认
    // davSegments 命名的文件，避免误删网盘上的其他东西）
    for (const domain of BACKUP_DOMAINS) {
      const cutoff = cutoffs.get(domain.id);
      if (!cutoff) continue;
      const wm = cloudWm[domain.id];
      if (wm) for (const k of Object.keys(wm)) if (k < cutoff) delete wm[k];
      // 有 cutoff 的必然是分片域：用窗口键本身当占位分片键，保证拿到的是目录段（'all' 会走单文件形态）
      const dir = davSegments('auto', undefined, domain, cutoff).slice(0, -1).join('/');
      for (const rp of remote) {
        if (!rp.startsWith(`${dir}/`)) continue;
        const key = shardKeyFromFileName(domain, rp.slice(dir.length + 1));
        if (!key || key >= cutoff) continue;
        await client.deleteRec(rp.split('/')).catch((e) => log.warn(`云端超窗分片删除失败：${rp}`, e));
      }
    }
    await setSetting(K_CLOUD_WATERMARKS, cloudWm);
    await setWebdavState({ lastSyncAt: Date.now(), lastError: null });
    if (migrated) await cleanupLegacyCloud(client);
    return { uploaded };
  } catch (e) {
    const error = (e as Error)?.message ?? '未知错误';
    await setWebdavState({ lastSyncAt: Date.now(), lastError: error }).catch(() => { /* ignore */ });
    return { uploaded: 0, error };
  }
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
  const migrated = await ensureLayoutMigrated();
  const cfg = await getWebdavConfig();
  const cloudOnly = !!cfg?.enabled;

  // 云端在前，两段互不阻塞。本地段：云备份模式下整体跳过（2026-12-06，用户实测「完整备份连下 11 个
  // 下载(N).json」）——SW 落盘只能走 data: URL，Chromium 忽略 filename 参数（与 auto 走云端-only 同一个根因），
  // 且云端 manual/<轮次> 已是带滚窗的时间点归档，本地重复归档只有噪音没有收益；未启用 WebDAV 时本地段
  // 是唯一归档层，照常落盘（仍有文件名丢失的 Chromium 限制，见 writeManualRound 注释）。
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
    await setWebdavState({ lastError: cloudError }).catch(() => { /* ignore */ });
    return { cloudError };
  }
}

/** 本地 manual 轮次：逐分片落盘、登记自建文件、滚窗清理（需求 §6.2）。
 *  没有 downloads API（PWA / 预览页）→ 整段跳过，不算失败。
 *  ⚠ SW 落盘走 data: URL，Chromium 忽略 filename → 文件落成「下载 (N).json」（Chromium 已知问题）。
 *  云备份模式已整体跳过本段；纯本地模式（未配置网盘）没有别的归档层，只能接受这个限制。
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
