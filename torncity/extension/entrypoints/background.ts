import { defineBackground, browser } from '#imports';
import { collectFinance } from '../lib/finance/collect';
import { maybeAutoBackup, runAutoBackup, runManualBackup } from '../lib/core/backup/io';
import { getWebdavConfig } from '../lib/core/backup/webdavConfig';
import { setSetting } from '../lib/core/db';
import { MSG_OPEN_BOARD } from '../lib/torn-site/protocol';

// 经营数据每日采集（需求 docs/经营数据/需求文档.md §4）：
// B1/B2 闹钟 18:25 / 19:30 UTC（TCT，日报 ~18:03 生成后）→ 闸门采集，每日至多 1 条先到先得；
// A2 启动补采：浏览器启动时尝试一次（F1 实测 daily 字段保留至下次日报，窗口约 24h，可补昨日）。
// 备份自动触发（需求 docs/common/备份模块-需求文档.md §6.1）：
//   采集成功后顺带节流检查（'collect'，24h）+ 每周兜底闹钟（'alarm'，绕过节流）+ 启动补漏（'startup'，24h）。
// 合规：仅定时调用官方 API 只读 selection（每日 ≤2 次闹钟 + ≤1 次启动），走 670ms 串行限速客户端；
//       备份写用户自有存储（WebDAV 启用 → 云端；未启用 → 本地下载目录 downloads 权限），不碰游戏站请求。
const ALARMS = [
  { name: 'finance-collect-b1', hour: 18, minute: 25 },
  { name: 'finance-collect-b2', hour: 19, minute: 30 },
] as const;

const BACKUP_ALARM = 'backup-weekly';

/** 下一个 UTC HH:MM 的毫秒时间戳（chrome.alarms 的 when） */
function nextUtcTime(hour: number, minute: number): number {
  const now = new Date();
  const t = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate(), hour, minute, 0, 0);
  return t > Date.now() ? t : t + 86_400_000;
}

function ensureAlarms() {
  for (const a of ALARMS) {
    void browser.alarms.create(a.name, { when: nextUtcTime(a.hour, a.minute), periodInMinutes: 1440 });
  }
  // 备份周闹钟：装上 2h 后先跑一轮，此后每 7 天兜底（页面/采集通道平时 24h 节流覆盖日常）
  void browser.alarms.create(BACKUP_ALARM, { delayInMinutes: 120, periodInMinutes: 7 * 1440 });
}

async function runCollect(tag: string) {
  try {
    const r = await collectFinance();
    if (r.status === 'collected') {
      console.log(`[finance] ${tag}: ${r.message}`);
      await maybeAutoBackup('collect');            // 数据有更新 → 顺带节流备份（内部自行判水位线）
    } else {
      console.log(`[finance] ${tag}: ${r.status} ${r.message}`);
    }
  } catch (e) {
    console.warn(`[finance] ${tag} 采集异常`, e);
  }
}

export default defineBackground(() => {
  browser.runtime.onInstalled.addListener(ensureAlarms);
  browser.runtime.onStartup.addListener(async () => {
    ensureAlarms();
    await runCollect('启动补采');
    await maybeAutoBackup('startup');
  });
  browser.alarms.onAlarm.addListener(async (alarm) => {
    if (ALARMS.some((a) => a.name === alarm.name)) await runCollect(alarm.name);
    else if (alarm.name === BACKUP_ALARM) await maybeAutoBackup('alarm');
  });
  // 备份执行统一在 SW；本地落盘路径在弹窗开启期间一律延迟（2026-11-29「点图标弹窗闪退」最终修复）：
  // 下载 UI（下载气泡/下载栏）抢焦点会顶掉 action popup——即使下载由 SW 发起也一样；叠加
  // io.ts 曾有的「任一分片失败→整轮作废→lastAutoAt 不推进」，导致每次开弹窗都重试下载、弹窗
  // 次次被顶。对策：弹窗经 runtime.connect({name:'backup-ui'}) 报备存活（无 sender.tab），
  // 期间触发的备份任务进 pendingJobs，弹窗关闭（端口断开）后统一执行；水位线让无变化轮次
  // 成为 no-op，多次排队无害。SW 若在等待期间被杀，任务随 SW 丢失、下个触发点自愈重试。
  const uiPorts = new Set<ReturnType<typeof browser.runtime.connect>>();
  const pendingJobs: Array<() => Promise<unknown>> = [];
  const isUiOpen = () => uiPorts.size > 0;
  const flushJobs = async () => {
    const jobs = pendingJobs.splice(0);
    for (const job of jobs) {
      try { await job(); } catch (e) {
        console.warn('[backup] 延迟备份任务失败', e);
        await setSetting('backup.lastError', `延迟备份任务失败：${(e as Error)?.message ?? e}`).catch(() => { /* ignore */ });
      }
    }
  };
  browser.runtime.onConnect.addListener((port) => {
    if (port.name !== 'backup-ui') return;
    if (port.sender?.tab) return;                  // 标签页（含 ?mode=full 全屏页）不受下载影响，不纳入门控
    if ((port.sender?.url ?? '').includes('?')) return;  // 兜底：带参数的页面不是弹窗（个别环境 sender.tab 可能缺失）
    uiPorts.add(port);
    port.onDisconnect.addListener(() => {
      uiPorts.delete(port);
      if (uiPorts.size === 0) void flushJobs();
    });
  });
  browser.runtime.onMessage.addListener(async (msg: unknown) => {
    const m = msg as { type?: string; kind?: string; channel?: string };
    // 帮派战看板入口：torn.com 内容脚本 🎯 按钮 → 在新标签页打开看板（?mode=full 全屏布局 + /targets 路由）
    if (m?.type === MSG_OPEN_BOARD) {
      void browser.tabs.create({ url: browser.runtime.getURL('/popup.html?mode=full#/targets') });
      return { ok: true };
    }
    // 云备份模式（WebDAV 启用）不产生本地下载 → 无下载 UI 抢焦点，弹窗开启期间也立即执行；
    // 仅本地落盘路径需要门控延迟（2026-11-29，随 runAutoBackup 云优先一并调整）
    const cloudOnly = async () => await getWebdavConfig().then((c) => !!c?.enabled).catch(() => false);
    if (m?.type === 'backup:maybe') {
      const ch = m.channel === 'collect' || m.channel === 'startup' || m.channel === 'alarm' ? m.channel : 'page';
      if (await cloudOnly()) return await maybeAutoBackup(ch);
      if (isUiOpen()) { pendingJobs.push(() => maybeAutoBackup(ch)); return { deferred: true }; }
      return await maybeAutoBackup(ch);
    }
    if (m?.type === 'backup:run') {
      if (m.kind !== 'manual' && await cloudOnly()) return await runAutoBackup();
      const job = m.kind === 'manual' ? runManualBackup : runAutoBackup;
      if (isUiOpen()) { pendingJobs.push(job); return { deferred: true }; }
      return await job();
    }
    return undefined;
  });
  // 就绪日志带构建标记：用于向用户确认运行的 SW 是否为最新代码（「备份门控v2」出现=门控+分片容错+DB.init 修复已生效）
  console.log('[Torn 工作台] background ready（经营数据采集闹钟 + 备份周闹钟 + 备份门控v2）');
});
