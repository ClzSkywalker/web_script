import { defineBackground, browser } from '#imports';
import { getBackupState, listConflicts, maybeAutoBackup, runAutoBackup, runManualBackup } from '../lib/core/backup/io';
import { getWebdavConfig, getWebdavState } from '../lib/core/backup/webdavConfig';
import { uiClosed, uiOpened } from '../lib/core/backup/uiGate';
import { DB, setSetting } from '../lib/core/db';
import { installDownloadNameListener, sweepDownloadNames } from '../lib/core/downloadName';
import { sweepCaches } from '../lib/core/cache';
import { logger } from '../lib/core/log';
import { ALARM_PREFIX, bindAlarmNotificationClick, fireAlarm, stopActiveAlarm } from '../lib/core/alarm';
import { configureAlarmScan, fireTestAlarm, reconcileAlarmRegistry, scanAlarms, testAlarmRing, ALARM_SCAN_ALARM } from '../lib/app/alarm';
import { collectFinance } from '../lib/finance';
import { bindNotificationClick, pruneEvents, runTick as runWatchTick } from '../lib/watch';
import { bindDealsNotificationClick, dealsPageAlive, DEALS_SCAN_ALARM, DEALS_SCAN_KICK, evaluateBazaar, evaluateBazaarOwner, MSG_BAZAAR_EVAL, MSG_BAZAAR_OWNER, pruneEvents as pruneDealsEvents, type BazaarRow } from '../lib/deals';
import { canSync, ensureDay } from '../lib/loghub';
import { LOGHUB_POLICY } from '../lib/loghub/policy';
import { MSG_RECYCLE_DATA, MSG_SELL_HINT_DATA } from '../lib/recycle';
import { getRecyclePayload, getSellHintPayload } from '../lib/app/recycle';
import {
  MSG_GW_CHANGED, MSG_GW_EVENT, MSG_GW_OPEN_DETAIL, MSG_GW_PROFILE_NAME, MSG_GW_SNAPSHOT_GET,
  applyEntryEvent, applyProfileNameHint, getGiveawayTask, listGiveawayTasks, normalizeProfileName, saveGiveawayTask,
  type EntryEvent, type GiveawayTask, type GwEventResponse, type GwProfileNameResponse,
} from '../lib/giveaway';
import {
  MSG_LOCKED_CHANGED, MSG_LOCKED_CLEAR, MSG_LOCKED_GET, MSG_LOCKED_IMPORT_LEGACY, MSG_LOCKED_NOTE,
  MSG_LOCKED_OPEN, MSG_LOCKED_REMOVE, MSG_LOCKED_RESTORE, MSG_LOCKED_SEEN, MSG_LOCKED_SYNC_STATUS,
  MSG_LOCKED_TOGGLE, MSG_LOCKED_TRASH, MSG_LOCKED_VERIFY, clearLocked, clearTrash as clearTrashSetting, getLastScanAt, importLegacy, isStringArray,
  isToggleInput, legacyDone, listLocked, lockInstance, lockKeyOf, lockType, markLegacyDone,
  markScanComplete, markSeen, normalizeSnapshot, readTrash, removeLocked, restoreFromTrash, setNote,
} from '../lib/locked';

const log = logger('background');

/** alarm:scan-now 节流：每次开弹窗都会发；5s 内重复请求直接应答（scanAlarms 自身另有单飞） */
let lastAlarmScanNowAt = 0;
const ALARM_SCAN_NOW_MIN_MS = 5_000;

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
    if (r.saved > 0) log.info(`日志后台补采 ${tag}: 新增 ${r.saved} 条 / ${r.pages} 页`);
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
  // 下载命名兜底（core/downloadName.ts）：Chromium 150+ 对 blob: URL 忽略 download() 的 filename 参数
  // （用户 158 实测备份文件落成 blob UUID.json）。顶层注册——每扩展仅允许一个监听器，必须在任何下载发起前就位。
  installDownloadNameListener();
  void sweepDownloadNames();
  bindNotificationClick();
  bindDealsNotificationClick();
  bindAlarmNotificationClick();
  browser.runtime.onInstalled.addListener(() => {
    ensureAlarms();
    void configureAlarmScan();
    void reconcileAlarmRegistry();
  });
  browser.runtime.onStartup.addListener(async () => {
    ensureAlarms();
    void configureAlarmScan();
    await reconcileAlarmRegistry();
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
    } else if (alarm.name.startsWith(ALARM_PREFIX)) {
      await fireAlarm(alarm.name.slice(ALARM_PREFIX.length));
    } else if (alarm.name === ALARM_SCAN_ALARM) {
      try { await scanAlarms(); } catch (e) { log.warn('提醒扫描异常', e); }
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
    uiOpened();                                  // 同步给 io.ts 的落盘闸：未走 pendingJobs 的触发点也在此被拦
    port.onDisconnect.addListener(() => {
      uiPorts.delete(port);
      uiClosed();
      if (uiPorts.size === 0) void flushJobs();
    });
  });
  /** 备份消息编排：返回给页面的结果（deferred / 各轮次结果）。
   *  自动备份（2026-12-09）= 云端 only：配置网盘走云同步、未配置内部直接跳过——都不产生本地下载，
   *  弹窗开启也无须排队；手动完整备份未配置网盘时仍写本地 manual/ → 保留弹窗门控。 */
  async function routeBackup(m: { type?: string; kind?: string; channel?: string }): Promise<unknown> {
    if (m.type === 'backup:maybe') {
      const ch = m.channel === 'collect' || m.channel === 'startup' || m.channel === 'alarm' ? m.channel : 'page';
      return await maybeAutoBackup(ch);
    }
    if (m.kind !== 'manual') return await runAutoBackup();
    if (isUiOpen()) { pendingJobs.push(runManualBackup); return { deferred: true }; }
    return await runManualBackup();
  }

  // ── 锁定物品：内容脚本 / 管理页共用的唯一落库入口 ──
  // 变更后 5 秒防抖触发自动备份（方案 §2.3）：连点 10 把只同步 1 次；未配 WebDAV 时 io.ts 自己跳过。
  // SW 被回收会让这拍丢失，但下一个触发点（闹钟 / 下次改锁）自愈，不会造成数据错。
  let lockedBackupTimer: ReturnType<typeof setTimeout> | null = null;
  const scheduleLockedBackup = (): void => {
    if (lockedBackupTimer !== null) clearTimeout(lockedBackupTimer);
    lockedBackupTimer = setTimeout(() => {
      lockedBackupTimer = null;
      void runAutoBackup().catch((e: unknown) => log.warn('锁定物品变更后自动备份失败', e));
    }, 5000);
  };
  const broadcastLocked = async (keys: readonly string[]): Promise<void> => {
    try {
      await browser.runtime.sendMessage({ type: MSG_LOCKED_CHANGED, keys: [...keys], count: (await listLocked()).length });
    } catch { /* 没有监听方（页面全关）时 sendMessage 会抛，忽略 */ }
  };
  const lockedSyncStatus = async () => {
    const [state, cfg, webdav, conflicts] = await Promise.all([
      getBackupState(), getWebdavConfig(), getWebdavState(), listConflicts(),
    ]);
    return {
      cloudOn: cfg?.enabled === true,
      lastAutoAt: state.lastAutoAt,
      lastSyncAt: webdav.lastSyncAt,
      lastError: webdav.lastError ?? state.lastError ?? null,
      conflicts: conflicts.length,
    };
  };
  async function routeLocked(m: Record<string, unknown>): Promise<unknown> {
    const ok = { ok: true };
    if (m.type === MSG_LOCKED_GET) {
      const [rows, trash, lastScanAt, sync] = await Promise.all([
        listLocked(), readTrash(), getLastScanAt(), lockedSyncStatus(),
      ]);
      return { rows, trash, lastScanAt, sync };
    }
    if (m.type === MSG_LOCKED_SYNC_STATUS) return lockedSyncStatus();
    if (m.type === MSG_LOCKED_VERIFY) return { ok: true, lastScanAt: await getLastScanAt() };
    if (m.type === MSG_LOCKED_TRASH) {
      if (m.clear === true) await clearTrashSetting();
      return { rows: await readTrash(), ok: true };
    }
    if (m.type === MSG_LOCKED_OPEN) {
      await browser.tabs.create({ url: browser.runtime.getURL('/popup.html#/locked') });
      return ok;
    }
    if (m.type === MSG_LOCKED_SEEN) {
      const keys = isStringArray(m.keys) ? m.keys : [];
      const at = typeof m.at === 'number' ? m.at : Date.now();
      if (m.complete === true) await markScanComplete(keys, at);
      else await markSeen(keys, at);
      return { ...ok, count: keys.length };
    }
    if (m.type === MSG_LOCKED_IMPORT_LEGACY) {
      if (await legacyDone()) return { ok: true, added: 0, skipped: true };
      const items = Array.isArray(m.items) ? m.items.filter((v) => typeof v === 'number' || /^\d+$/.test(String(v))).map(Number) : [];
      const names = m.names && typeof m.names === 'object' && !Array.isArray(m.names)
        ? m.names as Record<string, string> : {};
      const added = await importLegacy(items, names);
      await markLegacyDone();
      await broadcastLocked([]);
      scheduleLockedBackup();
      return { ok: true, added };
    }
    if (m.type === MSG_LOCKED_NOTE) {
      const key = typeof m.key === 'string' ? m.key : '';
      const row = await setNote(key, typeof m.note === 'string' ? m.note : '');
      if (!row) return { ok: false, error: '锁不存在' };
      await broadcastLocked([key]);
      scheduleLockedBackup();
      return { ...ok, key };
    }
    if (m.type === MSG_LOCKED_REMOVE || m.type === MSG_LOCKED_RESTORE) {
      const key = typeof m.key === 'string' ? m.key : '';
      if (!key) return { ok: false, error: '缺少主键' };
      const changed = m.type === MSG_LOCKED_REMOVE ? await removeLocked(key) : !!(await restoreFromTrash(key));
      if (!changed) return { ok: false, error: '锁不存在' };
      await broadcastLocked([key]);
      scheduleLockedBackup();
      return { ...ok, key };
    }
    if (m.type === MSG_LOCKED_CLEAR) {
      const removed = await clearLocked();
      await broadcastLocked([]);
      scheduleLockedBackup();
      return { ...ok, removed };
    }
    if (m.type === MSG_LOCKED_TOGGLE) {
      if (!isToggleInput(m.input)) return { ok: false, error: '锁定数据不完整' };
      const input = m.input;
      const key = lockKeyOf(input);
      if (input.unlock === true) {
        // 删不到锁必须回执失败：内容脚本据此决定要不要改本地按钮/守卫。
        // 过去无条件回 ok，带实例号行只有整类锁时会「显示已解锁但库里锁还在、防误卖守卫失效」。
        const removed = await removeLocked(key);
        if (!removed) return { ok: false, error: '锁不存在或已被移除，请刷新页面' };
      } else if (input.scope === 'instance' && input.instanceId) {
        await lockInstance({
          itemId: input.itemId, instanceId: input.instanceId, name: input.name,
          snapshot: normalizeSnapshot(input.snapshot, input.itemId, input.name),
        });
      } else {
        await lockType({ itemId: input.itemId, name: input.name });
      }
      await broadcastLocked([key]);
      scheduleLockedBackup();
      return { ...ok, key, count: (await listLocked()).length };
    }
    return { ok: false, error: `未知锁定消息：${String(m.type)}` };
  }

  /* ---------- 普照助手（giveaway）：快照 / 事件写入 / 广播 / 打开明细 ---------- */

  const GIVEAWAY_TAB_PATTERNS = ['https://www.torn.com/profiles.php*', 'https://www.torn.com/item.php*'];

  async function loadActiveGiveaway(): Promise<GiveawayTask | null> {
    const tasks = await listGiveawayTasks();
    return tasks.find((t) => t.status === 'active') ?? null;
  }

  /** 配置页写库 / 内容脚本报事件后：通知所有打开着档案页 / 物品页的标签页重拉快照（tabs.query 由 host_permissions 覆盖） */
  async function notifyGiveawayTabs(taskId: string): Promise<void> {
    let tabs: Array<{ id?: number }>;
    try { tabs = await browser.tabs.query({ url: GIVEAWAY_TAB_PATTERNS }); } catch (e) {
      log.warn('普照助手查询标签页失败', e);
      return;
    }
    await Promise.all(tabs.map(async (tab) => {
      if (typeof tab.id !== 'number') return;
      try { await browser.tabs.sendMessage(tab.id, { type: MSG_GW_CHANGED, taskId }); } catch { /* 页面未注入内容脚本 */ }
    }));
  }

  /** 配置页 / 内容脚本写库后广播：向扩展页（详情标签页 / 其它配置页）发 MSG_GW_CHANGED 重拉，再转发给 Torn 页签 */
  async function broadcastGiveawayChanged(taskId: string): Promise<void> {
    try {
      await browser.runtime.sendMessage({ type: MSG_GW_CHANGED, taskId });
    } catch { /* 没有打开的扩展页 / 无监听时不阻塞 Torn 页签转发 */ }
    await notifyGiveawayTabs(taskId);
  }

  /** 内容脚本的条目事件（confirm / success / skip / markSent / notSent）：二次核对任务状态 → 写入 → 广播 → 回最新快照 */
  async function routeGiveawayEvent(m: { taskId?: string; event?: unknown }): Promise<GwEventResponse> {
    const taskId = typeof m.taskId === 'string' ? m.taskId : '';
    const ev = m.event as EntryEvent | null | undefined;
    if (!taskId || !ev || typeof ev !== 'object') return { ok: false, reason: '事件不完整' };
    const task = await getGiveawayTask(taskId);
    if (!task) return { ok: false, reason: '任务不存在' };
    if (task.status !== 'active') return { ok: false, reason: '任务不在进行中', active: await loadActiveGiveaway() };
    const r = applyEntryEvent(task, ev, { now: Date.now() });
    if (!r.ok) return { ok: false, reason: r.reason };
    await saveGiveawayTask(r.task);
    await broadcastGiveawayChanged(r.task.id);
    return { ok: true, active: await loadActiveGiveaway() };
  }

  /** 内容脚本只读档案页昵称后的回填（D11）：二次核对任务 active + UID 在名单 + 名字合法，只补空 name、不 bump updatedAt */
  async function routeGiveawayProfileName(m: { taskId?: string; uid?: string; name?: string }): Promise<GwProfileNameResponse> {
    const taskId = typeof m.taskId === 'string' ? m.taskId : '';
    const uid = typeof m.uid === 'string' && /^\d+$/.test(m.uid) ? m.uid : '';
    const name = normalizeProfileName(m.name);
    if (!taskId || !uid || !name) return { ok: false, reason: '昵称回填参数不完整' };
    const task = await getGiveawayTask(taskId);
    if (!task) return { ok: false, reason: '任务不存在' };
    if (task.status !== 'active') return { ok: false, reason: '任务不在进行中', active: await loadActiveGiveaway() };
    if (!task.entries.some((e) => e.uid === uid)) return { ok: false, reason: 'UID 不在名单中' };
    const r = applyProfileNameHint(task, uid, name);
    if (!r.changed) return { ok: true, active: await loadActiveGiveaway() };
    await saveGiveawayTask(r.task);
    await broadcastGiveawayChanged(r.task.id);
    return { ok: true, active: await loadActiveGiveaway() };
  }

  // 回应一律走 sendResponse + 同步 return true：Chrome 148 之前的 onMessage 不认「监听器返回 Promise」，
  // 那时页面侧收到的是 undefined，备份按钮会误报「失败」、私聊桥会误判「桥未就绪」。
  browser.runtime.onMessage.addListener((msg: unknown, _sender, sendResponse) => {
    const m = msg as { type?: string; kind?: string; channel?: string; rows?: BazaarRow[]; ownerId?: unknown; force?: unknown; taskId?: string; event?: unknown };
    // 普照助手：快照 / 事件 / 变更转发 / 打开配置页明细。
    if (m?.type === MSG_GW_SNAPSHOT_GET) {
      void loadActiveGiveaway().then(
        (active) => sendResponse({ active }),
        (e: unknown) => {
          log.warn('普照助手快照读取失败', e);
          sendResponse({ active: null });
        },
      );
      return true;
    }
    if (m?.type === MSG_GW_EVENT) {
      void routeGiveawayEvent(m).then(
        (r) => sendResponse(r),
        (e: unknown) => {
          log.warn('普照助手事件处理失败', e);
          sendResponse({ ok: false, reason: (e as Error)?.message ?? String(e) });
        },
      );
      return true;
    }
    if (m?.type === MSG_GW_CHANGED) {
      const taskId = typeof m.taskId === 'string' ? m.taskId : '';
      // 配置页写库后：先转发给打开的扩展页（其它详情标签页），再转发给 Torn 页签
      void broadcastGiveawayChanged(taskId).then(
        () => sendResponse({ ok: true }),
        () => sendResponse({ ok: false }),
      );
      return true;
    }
    if (m?.type === MSG_GW_OPEN_DETAIL) {
      const taskId = typeof m.taskId === 'string' ? m.taskId : '';
      if (!taskId) { sendResponse({ ok: false }); return true; }
      const url = `${browser.runtime.getURL('/popup.html')}#/giveaway/${encodeURIComponent(taskId)}`;
      void browser.tabs.create({ url }).then(
        () => sendResponse({ ok: true }),
        (e: unknown) => {
          log.warn('普照助手打开明细失败', e);
          sendResponse({ ok: false });
        },
      );
      return true;
    }
    if (m?.type === MSG_GW_PROFILE_NAME) {
      void routeGiveawayProfileName(m as { taskId?: string; uid?: string; name?: string }).then(
        (r) => sendResponse(r),
        (e: unknown) => {
          log.warn('普照助手昵称回填失败', e);
          sendResponse({ ok: false, reason: (e as Error)?.message ?? String(e) });
        },
      );
      return true;
    }
    // 飞行页海外回收浮窗：SW 读价格池（6h 缓存）→ 返回国家 × 物品矩阵；force 才重拉 1 次官方 API。
    if (m?.type === MSG_RECYCLE_DATA) {
      void getRecyclePayload({ force: m.force === true }).then(
        (data) => sendResponse({ ok: true, data }),
        (e: unknown) => {
          log.warn('海外回收数据读取失败', e);
          sendResponse({ ok: false, error: (e as Error)?.message ?? String(e) });
        },
      );
      return true;
    }
    // 卖货页「海外更贵」提示：与海外回收浮窗同一份价格池，回每物品海外/本地回收价索引（不新增请求面）。
    if (m?.type === MSG_SELL_HINT_DATA) {
      void getSellHintPayload({ force: m.force === true }).then(
        (data) => sendResponse({ ok: true, data }),
        (e: unknown) => {
          log.warn('卖货页海外提示数据读取失败', e);
          sendResponse({ ok: false, error: (e as Error)?.message ?? String(e) });
        },
      );
      return true;
    }
    // bazaar 侧栏：只读评定，内容脚本在 torn.com 源读不到扩展 IndexedDB，交给 SW 查表。
    if (m?.type === MSG_BAZAAR_EVAL) {
      void evaluateBazaar(Array.isArray(m.rows) ? m.rows : []).then(
        (deals) => sendResponse({ deals }),
        (e: unknown) => {
          log.warn('bazaar 侧栏评定失败', e);
          sendResponse({ error: (e as Error)?.message ?? String(e) });
        },
      );
      return true;
    }
    // bazaar 侧栏卖家信息：SW 调官方 v1（profile,personalstats）+ ffscouter（可选权限，未授权降级）
    if (m?.type === MSG_BAZAAR_OWNER) {
      void evaluateBazaarOwner(Number(m.ownerId)).then(
        (r) => sendResponse(r),
        (e: unknown) => {
          log.warn('bazaar 侧栏卖家信息失败', e);
          sendResponse({ error: (e as Error)?.message ?? String(e) });
        },
      );
      return true;
    }
    if (typeof m?.type === 'string' && m.type.startsWith('locked:')) {
      void routeLocked(m as unknown as Record<string, unknown>).then(
        (r) => sendResponse(r),
        (e: unknown) => {
          log.warn('锁定物品消息处理失败', e);
          sendResponse({ ok: false, error: (e as Error)?.message ?? String(e) });
        },
      );
      return true;
    }
    // 提醒闹钟：设置页「试听 / 停止」与设置变更后的重排（后台扫描闹钟）都经 SW。
    if (m?.type === 'alarm:test') {
      void testAlarmRing().then(
        (ok) => sendResponse({ ok }),
        (e: unknown) => sendResponse({ ok: false, error: (e as Error)?.message ?? String(e) }),
      );
      return true;
    }
    // 测试闹钟（完整效果预演）：必须在 SW 执行——fireAlarm 把通知 id 记进本上下文的 activeNotifications，
    // 通知点击/按钮的清理逻辑也绑在 SW；若在页面侧触发，SW 清不掉那张通知卡片。
    if (m?.type === 'alarm:preview') {
      void fireTestAlarm().then(
        (r) => sendResponse({ ok: true, ...r }),
        (e: unknown) => sendResponse({ ok: false, error: (e as Error)?.message ?? String(e) }),
      );
      return true;
    }
    if (m?.type === 'alarm:stop') {
      void stopActiveAlarm().then(
        () => sendResponse({ ok: true }),
        () => sendResponse({ ok: false }),
      );
      return true;
    }
    if (m?.type === 'alarm:reconfigure') {
      void configureAlarmScan().then(
        (on) => sendResponse({ ok: true, on }),
        (e: unknown) => sendResponse({ ok: false, error: (e as Error)?.message ?? String(e) }),
      );
      return true;
    }
    // 弹出窗打开时请后台立刻扫一次提醒数据：刷新 alarm.live 实时快照（弹出窗秒上屏靠它），顺带唤醒 SW
    if (m?.type === 'alarm:scan-now') {
      const now = Date.now();
      if (now - lastAlarmScanNowAt < ALARM_SCAN_NOW_MIN_MS) {
        sendResponse({ ok: true, throttled: true });
        return false;
      }
      lastAlarmScanNowAt = now;
      void scanAlarms().then(
        () => sendResponse({ ok: true }),
        (e: unknown) => sendResponse({ ok: false, error: (e as Error)?.message ?? String(e) }),
      );
      return true;
    }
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
  // 就绪日志带构建标记：用于向用户确认运行的 SW 是否为最新代码（「备份落盘v5」=自动备份仅云端 + 命名兜底监听器已生效）
  log.info('background ready（经营数据采集闹钟 + 备份周闹钟 + 备份门控v2 + 日志后台补采 log-sync-bg + 备份落盘v5 + 锁定物品消息路由/5s防抖同步）');
});
