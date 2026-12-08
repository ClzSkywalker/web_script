import { defineBackground, browser } from '#imports';
import { maybeAutoBackup, runAutoBackup, runManualBackup } from '../lib/core/backup/io';
import { getWebdavConfig } from '../lib/core/backup/webdavConfig';
import { DB, setSetting } from '../lib/core/db';
import { sweepCaches } from '../lib/core/cache';
import { logger } from '../lib/core/log';
import { collectFinance } from '../lib/finance';
import { bindNotificationClick, pruneEvents, runTick as runWatchTick } from '../lib/watch';
import { bindDealsNotificationClick, dealsPageAlive, DEALS_SCAN_ALARM, DEALS_SCAN_KICK, pruneEvents as pruneDealsEvents } from '../lib/deals';
import { canSync, ensureDay } from '../lib/loghub';
import { LOGHUB_POLICY } from '../lib/loghub/policy';

const log = logger('background');

// 经营数据每日采集（需求 docs/经营数据/需求文档.md §4）：
// B1/B2 闹钟 18:25 / 19:30 UTC（TCT，日报 ~18:03 生成后）→ 闸门采集，每日至多 1 条先到先得；
// A2 启动补采：浏览器启动时尝试一次（F1 实测 daily 字段保留至下次日报，窗口约 24h，可补昨日）。
// 这两个闹钟时刻是「等日报出来再跑」的调度点，不是日界——内部算日统一按 Torn 日 UTC 00:00
//（见 docs/common/时间口径与日归属规范.md §3.1），不要把它挪成 00:25，否则会采到旧日报。
// 备份自动触发（需求 docs/common/备份模块-需求文档.md §6.1）：
//   采集成功后顺带节流检查（'collect'，24h）+ 每周兜底闹钟（'alarm'，绕过节流）+ 启动补漏（'startup'，24h）。
// 合规：仅定时调用官方 API 只读 selection（每日 ≤2 次闹钟 + ≤1 次启动），走 1000ms 串行限速客户端；
//       备份写用户自有存储（WebDAV 启用 → 云端；未启用 → 本地下载目录 downloads 权限），不碰游戏站请求。
const ALARMS = [
  { name: 'finance-collect-b1', hour: 18, minute: 25 },
  { name: 'finance-collect-b2', hour: 19, minute: 30 },
] as const;

const BACKUP_ALARM = 'backup-weekly';
// 监视（docs/监视/需求文档.md §4.2）：30s 一颗心跳，只在「没有页面持刷新权」时才发请求
// （页面可见时由页面自管 5s 节拍；后台让出，靠 Web Lock 'tci:watch-poll' 判定）。
// Chrome 120+ 允许 30s 周期；更老的 Chromium 会退化成 60s，只是慢一点，不影响正确性。
const WATCH_ALARM = 'watch-tick';
const WATCH_TICK_MS = 30_000;

// 扫货（docs/weav3r/技术文档-扫货.md §5）：一次性闹钟，由扫货页按「每件目标间隔」排下一拍。
// SW 只负责：页面开着（持 'tci:deals-alive'）就发消息唤醒页面扫描；页面关了就清闹钟、零请求。
// 页面可见与否同一套逻辑，不再有「后台降级到 1 分钟」的第二套节拍。
const LEGACY_DEALS_ALARM = 'deals-poll';

// 日志后台补采（docs/common/日志公共模块-技术方案.md §4，D1=5 分钟）：每轮缺口补采恰好 1–2 页
// ≈288 条请求/天；只在浏览器运行时段发生，关浏览器零请求，下次启动/开页由缺口自愈补齐。
// 失败静默 warn（SW 闹钟无 UI 可打扰）；无 key 跳过。
const LOG_ALARM = 'log-sync-bg';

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
  void browser.alarms.create(WATCH_ALARM, { delayInMinutes: 0.5, periodInMinutes: 0.5 });
  // 扫货：旧周期闹钟退役；新节拍由页面开着时排的一次性闹钟驱动，SW 不自建周期闹钟
  void browser.alarms.clear(LEGACY_DEALS_ALARM);
  // 日志后台补采：装上 1 分钟后先跑一轮，此后固定 5 分钟（D1）
  void browser.alarms.create(LOG_ALARM, { delayInMinutes: 1, periodInMinutes: LOGHUB_POLICY.BG_ALARM_PERIOD_MIN });
}

/** 日志后台补采（log-sync-bg）：无 key 静默跳过；失败 warn 不重试（下个 tick 由 coverage 自然收敛） */
async function runLogSync(tag: string) {
  try {
    if (!(await canSync())) return;
    const r = await ensureDay({ reason: 'background' });
    if (r.fetched > 0) log.info(`日志后台补采 ${tag}: ${r.fetched} 条 / ${r.pages} 页`);
    if (r.stopped) log.warn(`日志后台补采 ${tag}: 未翻到底（页数上限），下轮续补`);
  } catch (e) {
    log.warn(`日志后台补采 ${tag} 异常`, e);
  }
}

/** 清扫过期缓存行（L2 `cache` 的 exp 已过）：只在 SW 启动 / 周闹钟 / 采集成功后做，天然低频 */
async function runSweep() {
  try {
    await DB.init();
    const n = await sweepCaches();
    if (n > 0) log.info(`缓存清扫：删除 ${n} 条过期行`);
  } catch (e) {
    log.warn('缓存清扫失败', e);
  }
}

async function runCollect(tag: string) {
  try {
    const r = await collectFinance();
    if (r.status === 'collected') {
      log.info(`经营采集 ${tag}: ${r.message}`);
      await maybeAutoBackup('collect');            // 数据有更新 → 顺带节流备份（内部自行判水位线）
      void runSweep();                             // 顺便清一次过期缓存（每天至多一次）
    } else {
      log.info(`经营采集 ${tag}: ${r.status} ${r.message}`);
    }
  } catch (e) {
    log.warn(`经营采集 ${tag} 异常`, e);
  }
}

export default defineBackground(() => {
  bindNotificationClick();
  bindDealsNotificationClick();
  browser.runtime.onInstalled.addListener(ensureAlarms);
  browser.runtime.onStartup.addListener(async () => {
    ensureAlarms();
    await runCollect('启动补采');
    await maybeAutoBackup('startup');
    await runSweep();
  });
  browser.alarms.onAlarm.addListener(async (alarm) => {
    if (ALARMS.some((a) => a.name === alarm.name)) await runCollect(alarm.name);
    else if (alarm.name === WATCH_ALARM) {
      try { await runWatchTick(WATCH_TICK_MS); await pruneEvents(); } catch (e) { log.warn('监视 tick 异常', e); }
    } else if (alarm.name === DEALS_SCAN_ALARM) {
      // 页面关了：没人持存活锁 → 清掉闹钟，不唤醒、不请求
      if (!(await dealsPageAlive())) { await browser.alarms.clear(DEALS_SCAN_ALARM); return; }
      try {
        await browser.runtime.sendMessage({ type: DEALS_SCAN_KICK });
        await pruneDealsEvents();
      } catch (e) { log.warn('扫货闹钟唤醒异常', e); }
    } else if (alarm.name === LOG_ALARM) {
      await runLogSync('log-sync-bg');
    } else if (alarm.name === BACKUP_ALARM) {
      await maybeAutoBackup('alarm');
      await runSweep();                            // 周兜底：顺手清过期缓存行
    }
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
        log.warn('延迟备份任务失败', e);
        await setSetting('backup.lastError', `延迟备份任务失败：${(e as Error)?.message ?? e}`).catch(() => { /* ignore */ });
      }
    }
  };
  // 端口名由页面自己声明（main.ts）：只有 action popup 用 'backup-ui'，全屏标签页用 'backup-ui-full'。
  // 不再用 sender.url 猜「带参数 = 非弹窗」——那条启发式方向是反的，且某版本 sender.tab 缺失时会误判。
  browser.runtime.onConnect.addListener((port) => {
    if (port.name !== 'backup-ui') return;
    uiPorts.add(port);
    port.onDisconnect.addListener(() => {
      uiPorts.delete(port);
      if (uiPorts.size === 0) void flushJobs();
    });
  });
  // 云备份模式（WebDAV 启用）不产生本地下载 → 无下载 UI 抢焦点，弹窗开启期间也立即执行；
  // 仅本地落盘路径需要门控延迟（2026-11-29，随 runAutoBackup 云优先一并调整）
  const cloudOnly = async () => await getWebdavConfig().then((c) => !!c?.enabled).catch(() => false);

  /** 备份消息编排：返回给页面的结果（deferred / 各轮次结果） */
  async function routeBackup(m: { type?: string; kind?: string; channel?: string }): Promise<unknown> {
    if (m.type === 'backup:maybe') {
      const ch = m.channel === 'collect' || m.channel === 'startup' || m.channel === 'alarm' ? m.channel : 'page';
      if (await cloudOnly()) return await maybeAutoBackup(ch);
      if (isUiOpen()) { pendingJobs.push(() => maybeAutoBackup(ch)); return { deferred: true }; }
      return await maybeAutoBackup(ch);
    }
    if (m.kind !== 'manual' && await cloudOnly()) return await runAutoBackup();
    const job = m.kind === 'manual' ? runManualBackup : runAutoBackup;
    if (isUiOpen()) { pendingJobs.push(job); return { deferred: true }; }
    return await job();
  }

  // 回应一律走 sendResponse + 同步 return true：Chrome 148 之前的 onMessage 不认「监听器返回 Promise」，
  // 那时页面侧收到的是 undefined，备份按钮会误报「失败」、私聊桥会误判「桥未就绪」。
  browser.runtime.onMessage.addListener((msg: unknown, _sender, sendResponse) => {
    const m = msg as { type?: string; kind?: string; channel?: string };
    if (m?.type !== 'backup:maybe' && m?.type !== 'backup:run') return false;
    void routeBackup(m).then(
      (r) => sendResponse(r),
      (e: unknown) => {
        log.warn('备份消息处理失败', e);
        sendResponse({ error: (e as Error)?.message ?? String(e) });
      },
    );
    return true;                                   // 保持消息通道直到 sendResponse 被调用
  });
  // 就绪日志带构建标记：用于向用户确认运行的 SW 是否为最新代码（「备份门控v2」出现=门控+分片容错+DB.init 修复已生效）
  log.info('background ready（经营数据采集闹钟 + 备份周闹钟 + 备份门控v2 + 日志后台补采 log-sync-bg）');
});
