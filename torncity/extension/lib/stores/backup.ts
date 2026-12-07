// 备份面板状态与动作（设置页 + 顶栏提醒）——编排 lib/core/backup/{io,webdavConfig}，无业务规则
import { defineStore } from 'pinia';
import { computed, ref } from 'vue';
import { browser } from '#imports';
import { isOverdue } from '../core/backup/registry';
import {
  getBackupState, importFromFiles, manualBackupToast, maybeAutoBackup, restoreFromCloud, runAutoBackup, runManualBackup,
  setAutoEnabled, setRemindDays, testWebdav,
  type BackupRunResult, type BackupState, type FileImportResult, type ManualRunResult,
} from '../core/backup/io';
import {
  ensureWebdavPermission, getWebdavConfig, getWebdavState, saveWebdavConfig,
} from '../core/backup/webdavConfig';
import { toast } from '../../components/toast';
import { fmtDateTimeAuto } from '../utils/format';

/** 是否运行在真实扩展环境（决定备份执行走 SW 转发还是本地直跑） */
function inExtension(): boolean {
  try { return !!(browser as { runtime?: { id?: string } })?.runtime?.id; } catch { return false; }
}

/** 备份执行统一经 SW（popup 内跑 chrome.downloads.download 会抢焦点顶掉弹窗，2026-11-29 修复）；
 *  预览环境无 SW → 本地直跑（downloads 缺失时报错提示）。 */
async function runBackupInSW<T>(msg: Record<string, unknown>, fallback: () => Promise<T>): Promise<T> {
  if (inExtension()) {
    return (await browser.runtime.sendMessage(msg));
  }
  return fallback();
}

export const useBackupStore = defineStore('backup', () => {
  const lastAutoAt = ref(0);
  const lastManualAt = ref(0);
  const autoEnabled = ref(true);
  const remindDays = ref(7);
  const rounds = ref(0);
  const lastError = ref<string | null>(null);
  const running = ref(false);
  const importing = ref(false);
  const overdue = computed(() => isOverdue(lastAutoAt.value, remindDays.value));

  // WebDAV（P2）：表单独立于 refresh（避免同步后回填打断编辑）；凭据不入 Pinia 持久化
  const wdUrl = ref('');
  const wdUser = ref('');
  const wdPass = ref('');
  const wdDir = ref('TornWorkbench');
  const wdEnabled = ref(false);
  const wdBusy = ref(false);
  const wdLastSyncAt = ref(0);
  const wdLastError = ref<string | null>(null);

  async function refresh() {
    const s: BackupState = await getBackupState();
    lastAutoAt.value = s.lastAutoAt;
    lastManualAt.value = s.lastManualAt;
    autoEnabled.value = s.autoEnabled;
    remindDays.value = s.remindDays;
    rounds.value = s.rounds;
    lastError.value = s.lastError;
    const st = await getWebdavState();
    wdLastSyncAt.value = st.lastSyncAt;
    wdLastError.value = st.lastError;
  }

  /** 进设置页一次性回填 WebDAV 表单（password 回填到输入框；仅本机内存） */
  async function loadWebdavForm() {
    const cfg = await getWebdavConfig();
    if (cfg) {
      wdUrl.value = cfg.url;
      wdUser.value = cfg.username;
      wdPass.value = cfg.password;
      wdDir.value = cfg.dir || 'TornWorkbench';
      wdEnabled.value = cfg.enabled;
    }
    const st = await getWebdavState();
    wdLastSyncAt.value = st.lastSyncAt;
    wdLastError.value = st.lastError;
  }

  /** 保存并测试：先按 origin 申请 optional host 权限（用户手势上下文），再落配置 + 连接测试。
   *  权限申请失败直接抛真实原因（无效 pattern/manifest 未声明/用户拒绝），由外层 catch 提示。 */
  async function saveWebdav() {
    wdBusy.value = true;
    try {
      if (!wdUrl.value.trim()) throw new Error('请填写服务器 URL');
      await ensureWebdavPermission(wdUrl.value);
      await saveWebdavConfig({
        url: wdUrl.value.trim(),
        username: wdUser.value.trim(),
        password: wdPass.value,
        dir: wdDir.value.trim() || 'TornWorkbench',
        enabled: wdEnabled.value,
      });
      const msg = await testWebdav();
      await refresh();
      toast(`WebDAV ${msg}`, 'success');
      return true;
    } catch (e) {
      toast('WebDAV 保存失败：' + (e as Error).message, 'error', 5000);
      return false;
    } finally {
      wdBusy.value = false;
    }
  }

  /** 手动「立即自动备份」（不受节流限制；SW 执行）。
   *  WebDAV 启用 → 仅云同步（无下载 UI，弹窗开启时也立即执行）；未启用 → 本地下载目录落盘。
   *  本地落盘路径在弹窗开启时 SW 返回 {deferred:true}（下载 UI 会顶掉弹窗）→ 排到弹窗关闭后执行。
   *  网页形态（PWA / 预览）未启用 WebDAV 时没有可写的地方：如实报错，不提示「已是最新」。 */
  async function autoNow() {
    running.value = true;
    try {
      const r = await runBackupInSW<BackupRunResult & { deferred?: boolean }>({ type: 'backup:run', kind: 'auto' }, () => runAutoBackup());
      if (r?.deferred) {
        toast('本地备份已排队：关闭本窗口后自动执行', 'info');
        return;
      }
      if (r.localSkipped) {
        toast('备份未执行：当前环境不支持写入下载目录，请先启用云同步（WebDAV）', 'error', 6000);
        return;
      }
      let msg: string;
      if (r.cloud) {
        msg = r.cloud.error
          ? `云备份失败：${r.cloud.error}`
          : (r.cloud.uploaded ? `云备份完成：上传 ${r.cloud.uploaded} 个分片` : '数据无变化，云端已是最新');
      } else {
        msg = r.wroteFiles ? `备份完成：写入 ${r.wroteFiles} 个分片` : '数据无变化，备份已是最新';
      }
      toast(msg, r.cloud?.error ? 'warning' : 'success', 5000);
    } catch (e) {
      toast('自动备份失败：' + (e as Error).message, 'error', 5000);
    } finally {
      running.value = false;
      await refresh();
    }
  }

  /** 手动完整备份（manual 时间戳轮次；云端在前、本地按能力降级；云端镜像 + 远端滚窗；弹窗开启时同 autoNow 延迟执行） */
  async function manualNow() {
    running.value = true;
    try {
      const r = await runBackupInSW<ManualRunResult & { deferred?: boolean }>({ type: 'backup:run', kind: 'manual' }, () => runManualBackup());
      if (r?.deferred) {
        toast('完整备份已排队：关闭本窗口后自动执行', 'info');
        return;
      }
      const { text, level } = manualBackupToast(r);
      toast(text, level, 6000);
    } catch (e) {
      toast('完整备份失败：' + (e as Error).message, 'error', 5000);
    } finally {
      running.value = false;
      await refresh();
    }
  }

  /** 打开页面补漏（24h 节流，静默）：maybeAutoBackup 自带「页面→SW 转发 + 弹窗门控」 */
  async function pageCatchup() {
    try {
      await maybeAutoBackup('page');
    } catch { /* SW 不可达等，静默 */ }
    await refresh();
  }

  async function toggleAuto(v: boolean) {
    await setAutoEnabled(v);
    await refresh();
  }

  async function saveRemindDays(d: number) {
    await setRemindDays(d);
    await refresh();
  }

  /** 恢复（本地文件）：解析/校验/合并全部在 io 层完成，这里只编排与反馈 */
  async function restore(files: File[], mode: 'merge' | 'overwrite'): Promise<FileImportResult[]> {
    importing.value = true;
    try {
      const { results } = await importFromFiles(files, mode);
      return results;
    } finally {
      importing.value = false;
      await refresh();
    }
  }

  /** 从云端恢复（换设备主力路径；auto 全量） */
  async function restoreCloud(mode: 'merge' | 'overwrite'): Promise<FileImportResult[]> {
    importing.value = true;
    try {
      const { results } = await restoreFromCloud(mode);
      return results;
    } finally {
      importing.value = false;
      await refresh();
    }
  }

  return {
    lastAutoAt, lastManualAt, autoEnabled, remindDays, rounds, lastError, running, importing, overdue,
    wdUrl, wdUser, wdPass, wdDir, wdEnabled, wdBusy, wdLastSyncAt, wdLastError,
    refresh, loadWebdavForm, saveWebdav, autoNow, manualNow, pageCatchup,
    toggleAuto, saveRemindDays, restore, restoreCloud,
  };
});

/** 时间戳显示（ms；0=从未），按设置里的展示时区 */
export function fmtTs(ts: number): string {
  return ts > 0 ? fmtDateTimeAuto(ts) : '从未';
}
