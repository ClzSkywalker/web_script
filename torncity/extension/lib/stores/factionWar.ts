// 帮派战目标看板 · 状态与动作（lib/faction-war 域的数据编排；视图层只渲染）
// 数据流：输入帮派 ID → 缓存优先（faction_targets store 秒读）→ 强刷走官方 API（2 次请求，限速客户端）
//        → ffscouter 批量阅兵（200/批，可停）→ mergeStats 落盘。合规边界见 docs/帮派战目标看板/需求文档.md。
import { computed, reactive, ref } from 'vue';
import { defineStore } from 'pinia';
import { API } from '../core/api';
import { CONFIG } from '../core/config';
import { apiErrorText } from '../core/errors';
import { getSetting, setSetting } from '../core/db';
import { toast } from '../../components/toast';
import { isDmBridgeEnabled, openChatFor } from '../torn-site/chatClient';
import { useTriSort } from '../ui/triSort';
import { exportCSV } from '../utils/csv';
import { logger } from '../core/log';
import { fetchFactionBoard, mergeStats, normalizeMembers, statsFromSnapshot, scanFactionStats, filterMembers, sortMembers, buildCsvRows, regionDistribution, loadSnapshot, saveSnapshot, clearSnapshot, listSnapshots, resolveFFKey, ensureFfPermission, makeDefaultFilters, type FactionSnapshot, type SortKey, type TargetsFilters } from '../faction-war';

const log = logger('faction-war');

const K_LAST_FACTION = 'factionWar.lastFactionId';
const K_AUTO_REFRESH = 'factionWar.autoRefresh';
const K_TOPBAR_OPEN = 'factionWar.topbarOpen';      // 手机档顶栏工具区展开（方案 A 摘要条折叠）
const TICK_MS = 1_000;            // 倒计时逐秒跳动（渲染基准，非请求）
const AUTO_REFRESH_MS = CONFIG.FW_AUTO_REFRESH_MS;   // 成员状态自动刷新节奏（默认 3s，对齐冰蛙目标）
const AUTO_REFRESH_MAX_MS = 60_000;  // 连续失败时的退避上限
const PERSIST_MIN_MS = 15_000;       // 3s 刷新只在内存里转，落盘最多 15s 一次（IDB 写入不必跟满节拍）
/** 单刷新者锁：同一时刻只允许一个看板标签页轮询（跨标签页互斥，页面卸载自动释放） */
const REFRESHER_LOCK = 'tci:faction-war-refresher';
const ELECTION_RETRY_MS = 5_000;     // 非刷新者每隔 5s 试一次抢锁（原刷新者关页后接手）

/** "已缓存帮派"下拉条目 */
export interface CachedFactionMeta {
  factionId: number;
  factionName: string;
  tag: string;
  membersScannedAt: number;
  ffScannedAt: number | null;
  count: number;
}

export const useFactionWarStore = defineStore('factionWar', () => {
  // ── state ──
  const factionIdInput = ref('');
  const loading = ref(false);
  const stage = ref('');
  const error = ref<string | null>(null);
  const snap = ref<FactionSnapshot | null>(null);
  const now = ref(Date.now());                       // 1s tick：住院剩余/最后行动相对时间刷新
  const autoRefresh = ref(true);                     // 页面可见时按 AUTO_REFRESH_MS 静默刷新成员状态（可关）
  const refreshing = ref(false);                     // 静默刷新进行中（不与手动加载/阅兵抢请求）
  const isRefresher = ref(false);                    // 本页是否为「单刷新者」（多标签页时只有一页轮询）
  const refresherRole = ref<'pending' | 'leader' | 'follower'>('pending');  // 刷新者选举状态（UI 提示用）
  const filters = reactive<TargetsFilters>(makeDefaultFilters());
  const groupByRegion = ref(false);                   // 表格是否按地区分组展示（视图模式，不持久化）
  const { sort, toggleSort } = useTriSort({ key: 'hospitalUntil', dir: 1 });
  const topbarOpen = ref(false);                      // 手机档顶栏工具区是否展开（摘要条点击切换；持久化，桌面档 CSS 不受影响）
  const ffScanning = ref(false);
  const scanProgress = ref<{ done: number; total: number } | null>(null);
  const ffWait = ref<string | null>(null);           // ffscouter 退避提示（限速/重试）
  const cachedFactions = ref<CachedFactionMeta[]>([]);  // 已缓存帮派（下拉直选，免重输 ID）

  let scanCtl: AbortController | null = null;
  let nowTimer: ReturnType<typeof setInterval> | undefined;
  let lastRefreshAttempt = 0;                        // 上次自动刷新的发起时刻（失败也计入，避免重试风暴）
  let lastPersistAt = 0;                             // 上次落盘时刻（自动刷新节流用）
  let failStreak = 0;                                // 连续失败次数 → 指数退避
  let lastElection = 0;                              // 上次尝试抢「单刷新者」锁的时刻
  let refresherRelease: (() => void) | null = null;   // 结束 hold Promise → 释放锁，让别人接手
  let refresherActive = false;                       // 本页是否持有「单刷新者」锁
  let electionPending = false;                       // 有一笔抢锁请求在排队（避免每 5s 重复入队）

  // ── computed ──
  const scanned = computed(() => snap.value?.ffScannedAt != null);   // 已阅兵过（决定未收录隐藏是否生效）
  const filtered = computed(() => (snap.value
    ? sortMembers(filterMembers(snap.value.members, filters, now.value, scanned.value), sort.key as SortKey | null, sort.dir)
    : []));
  // 不分页：全量 filtered 直接进表格，纵向滚动交给 .tbl-wrap（需求 v1.1）
  // 地区分布统计条：与表格同一套筛选，但不吃「地区」筛选本身——选了某地区后统计条仍是全局分布
  //（选中项高亮）。否则一选地区其它地区全变 0，统计条就失去了「谁在哪」的意义
  const regionStats = computed(() => (snap.value
    ? regionDistribution(filterMembers(snap.value.members, { ...filters, region: null }, now.value, scanned.value), now.value)
    : []));

  function pageVisible(): boolean {
    return typeof document === 'undefined' || document.visibilityState !== 'hidden';
  }

  function ensureTick() {
    if (nowTimer) return;
    nowTimer = setInterval(() => {
      if (!pageVisible()) return;                    // 后台不空转；回前台由 visibilitychange 补一拍
      now.value = Date.now();
      maybeAutoRefresh();
    }, TICK_MS);
    if (typeof document !== 'undefined') {
      document.addEventListener('visibilitychange', () => {
        if (!pageVisible()) { releaseRefresher(); return; }   // 后台页不轮询：交出刷新权
        now.value = Date.now();
        lastElection = 0;                                    // 立刻尝试接手刷新
        maybeAutoRefresh();
      });
    }
  }

  /**
   * 自动刷新节拍：
   * - 多标签页保护：同一时刻只有一个页面持 REFRESHER_LOCK，只有它轮询；页面隐藏主动放锁，
   *   于是「正在看的那个标签页」接手刷新，后台标签页不会跟着打接口
   * - 距上次刷新（或本次名册拉取）满 AUTO_REFRESH_MS 才发起；连续失败按 2 的幂退避到 60s
   * - 手动加载 / 阅兵 / 在途静默刷新期间一律让路
   */
  function maybeAutoRefresh() {
    if (!autoRefresh.value || !snap.value) return;
    if (loading.value || ffScanning.value || refreshing.value) return;
    if (!refresherActive) {
      if (now.value - lastElection < ELECTION_RETRY_MS) return;
      lastElection = now.value;
      void claimRefresher();
      return;
    }
    // 节拍从「上次发起」算起（响应耗时不该计入周期）；手动加载后 lastRefreshAttempt=0，退回名册时刻
    const at = lastRefreshAttempt || snap.value.membersScannedAt;
    const wait = failStreak > 0 ? Math.min(AUTO_REFRESH_MS * 2 ** failStreak, AUTO_REFRESH_MAX_MS) : AUTO_REFRESH_MS;
    if (now.value - at < wait) return;
    lastRefreshAttempt = now.value;
    void refreshMembers();
  }

  /**
   * 抢「单刷新者」锁：拿到就持到页面隐藏/卸载；没拿到说明别的标签页在刷（本页只显示）。
   * 两个 Chrome 实现约束决定了写法：
   * - `signal` 与 `ifAvailable` 不能同时给（NotSupportedError），所以只能排队请求；
   * - **中止 signal 不会释放已持有的锁**（实测：abort 后 locks.query() 仍显示 held），
   *   要放手必须让回调返回的 Promise 完成 → 用一个可手动 resolve 的 hold Promise。
   * 于是隐藏页在 visibilitychange 里 resolve 掉 hold（锁立刻释放、队列里的下一个可见页接手）；
   * 若在后台才抢到锁，回调直接返回已完成 Promise，等于立刻让出。
   */
  function claimRefresher(): Promise<boolean> {
    if (electionPending || refresherActive) return Promise.resolve(refresherActive);
    const locks = (globalThis as {
      navigator?: { locks?: { request(name: string, cb: (lock: unknown) => Promise<void>): Promise<void> } };
    }).navigator?.locks;
    if (!locks || typeof locks.request !== 'function') {
      refresherActive = true;                        // 无 Web Locks（单测/老浏览器）：退回单页假设
      isRefresher.value = true;
      refresherRole.value = 'leader';
      return Promise.resolve(true);
    }
    if (!pageVisible()) return Promise.resolve(false);
    electionPending = true;
    return new Promise<boolean>((resolve) => {
      let releaseHold: () => void = () => {};
      const hold = new Promise<void>((r) => { releaseHold = r; });
      const settle = (granted: boolean) => { electionPending = false; resolve(granted); };
      // 1.5s 还没拿到锁 → 说明别的页在刷（排队中），UI 据此提示「其它标签页在刷新」
      const hintTimer = setTimeout(() => { if (!refresherActive) refresherRole.value = 'follower'; }, 1_500);
      void locks.request(REFRESHER_LOCK, (lock): Promise<void> => {
        clearTimeout(hintTimer);
        if (!lock || !pageVisible()) return Promise.resolve();   // 后台才抢到 → 立刻让出
        refresherActive = true;
        isRefresher.value = true;
        refresherRole.value = 'leader';
        failStreak = 0;
        refresherRelease = releaseHold;
        settle(true);
        return hold;                                            // 持锁到 releaseRefresher()
      }).catch(() => { clearTimeout(hintTimer); settle(false); });
    });
  }

  /** 放掉刷新者身份（页面隐藏时调：可见的那个标签页才是该刷新的人） */
  function releaseRefresher() {
    refresherRelease?.();
    refresherRelease = null;
    refresherActive = false;
    isRefresher.value = false;
    refresherRole.value = 'pending';
  }

  // 错误文案统一走 lib/core/errors.ts（v0.5.6 自 errText 上移）
  const errText = apiErrorText;

  /** 刷新"已缓存帮派"下拉数据（按名册时间倒序） */
  async function refreshCachedList() {
    try {
      const rows = await listSnapshots();
      cachedFactions.value = rows
        .map((r) => ({
          factionId: r.factionId,
          factionName: r.factionName || String(r.factionId),
          tag: r.tag || '',
          membersScannedAt: r.membersScannedAt,
          ffScannedAt: r.ffScannedAt,
          count: r.members?.length ?? 0,
        }))
        .sort((a, b) => b.membersScannedAt - a.membersScannedAt);
    } catch (e) {
      log.warn('缓存帮派列表读取失败', e);
      cachedFactions.value = [];
    }
  }

  // ── actions ──

  /** 主加载：缓存优先（秒读快照），force=true 强刷成员列表（保留既有 BS/FF 数据） */
  async function load({ force = false, factionId }: { force?: boolean; factionId?: number } = {}) {
    const id = Number(factionId ?? factionIdInput.value);
    if (!Number.isFinite(id) || id <= 0) { toast('请输入数字帮派 ID', 'warning'); return; }
    if (loading.value) return;
    if (force && ffScanning.value) { toast('阅兵进行中，请先停止阅兵再刷新成员列表', 'warning'); return; }
    loading.value = true;
    error.value = null;
    ensureTick();
    try {
      if (!force) {
        const cached = await loadSnapshot(id);
        if (cached) {
          snap.value = cached;
          factionIdInput.value = String(id);
          void refreshCachedList();
          return;                                       // 缓存优先：下次打开免重扫（需求 P0-1）
        }
      }
      stage.value = '正在获取帮派成员（官方 API，2 次请求）…';
      const { basic, rows } = await fetchFactionBoard(id);
      const old = await loadSnapshot(id);
      snap.value = {
        factionId: id,
        factionName: basic.name,
        tag: basic.tag,
        tagImage: basic.tagImage,
        membersScannedAt: Date.now(),
        ffScannedAt: old?.ffScannedAt ?? null,
        members: mergeStats(rows, statsFromSnapshot(old)),   // 保留既有 BS/FF（需求：重拉成员不重扫）
      };
      factionIdInput.value = String(id);
      await saveSnapshot(snap.value);
      lastPersistAt = Date.now();
      await setSetting(K_LAST_FACTION, id);
      lastRefreshAttempt = 0;                        // 名册刚拉完，下一个周期才需要自动刷新
      void refreshCachedList();
    } catch (e) {
      error.value = errText(e);
    } finally {
      loading.value = false;
      stage.value = '';
    }
  }

  /** 顶栏 ⟳ 刷新：强刷成员列表 */
  function refresh() {
    const id = snap.value?.factionId ?? Number(factionIdInput.value);
    if (!Number.isFinite(id) || id <= 0) { toast('请先加载帮派', 'warning'); return Promise.resolve(); }
    return load({ force: true, factionId: id });
  }

  /** 进入页面时自动装载上次帮派（无则静默跳过）；同时刷新"已缓存帮派"下拉 */
  async function loadLast() {
    void refreshCachedList();
    const saved = await getSetting<boolean>(K_AUTO_REFRESH, true);
    autoRefresh.value = saved !== false;
    topbarOpen.value = (await getSetting<boolean>(K_TOPBAR_OPEN, false)) === true;
    if (snap.value) return;
    const last = Number(await getSetting<number | null>(K_LAST_FACTION, null));
    if (Number.isFinite(last) && last > 0) {
      factionIdInput.value = String(last);
      await load({ factionId: last });
    }
  }

  /** 从"已缓存帮派"下拉直选（缓存优先，秒读快照） */
  function pickCached(id: number) {
    return load({ factionId: id });
  }

  /** ffscouter 批量阅兵：手动开始、可停止（需求 P0-2 + 红线：无后台自动轮询） */
  async function scanFF() {
    if (!snap.value?.members.length || ffScanning.value) return;
    // 权限申请必须在第一个 await 之前（用户手势上下文）——ffscouter 不在 manifest 预授权域里
    if (!(await ensureFfPermission())) { toast('需要授权 ffscouter.com 才能阅兵（授权弹窗被拒绝）', 'warning', 5000); return; }
    const key = await resolveFFKey(await API.getKey());   // 独立 FF key 优先，回退主 key
    if (!key) { error.value = '未配置任何 key（ffscouter 阅兵需要：设置页配置主 key 或 FF Scouter key）'; return; }
    ffScanning.value = true;
    error.value = null;
    const ctl = new AbortController();
    scanCtl = ctl;
    scanProgress.value = { done: 0, total: snap.value.members.length };
    try {
      const ids = snap.value.members.map((m) => m.xid);
      const { stats } = await scanFactionStats(key, ids, {
        signal: ctl.signal,
        onProgress: (done, total) => { scanProgress.value = { done, total }; ffWait.value = null; },
        onWait: (sec, reason) => { ffWait.value = `${reason}：${sec}s 后自动继续`; },
      });
      if (!snap.value) return;
      snap.value = { ...snap.value, members: mergeStats(snap.value.members, stats), ffScannedAt: Date.now() };
      await saveSnapshot(snap.value);
      toast(`阅兵完成（${stats.size} 人有数据）`, 'success');
    } catch (e) {
      error.value = errText(e);
      toast('阅兵中止', 'warning');
    } finally {
      ffScanning.value = false;
      scanProgress.value = null;
      ffWait.value = null;
      scanCtl = null;
      void refreshCachedList();                           // ffScannedAt 变化 → 下拉标签更新
    }
  }

  function stopScan() { scanCtl?.abort(); }

  /**
   * 静默刷新成员状态（只打 v2 /faction/{id}/members，1 次请求；保留既有 BS/FF）。
   * 用途：自动刷新（默认 3s，同冰蛙目标）—— 住院/在线/最后行动随官方数据更新，而阅兵结果不重扫。
   */
  async function refreshMembers(): Promise<void> {
    const cur = snap.value;
    if (!cur || refreshing.value || ffScanning.value || loading.value) return;
    if (!(await API.getKey())) return;               // 无 key（纯缓存查看）→ 静默跳过
    refreshing.value = true;
    try {
      const rows = normalizeMembers(await API.v2(`/faction/${cur.factionId}/members`));
      const latest = snap.value;
      if (!latest || latest.factionId !== cur.factionId) return;   // 期间切了帮派 → 丢弃本次结果
      snap.value = {
        ...latest,
        membersScannedAt: Date.now(),
        members: mergeStats(rows, statsFromSnapshot(latest)),
      };
      failStreak = 0;
      // 3s 节拍只更新内存；落盘按 PERSIST_MIN_MS 节流（重开页面时最多看到 ~15s 前的名册）
      if (Date.now() - lastPersistAt >= PERSIST_MIN_MS) {
        lastPersistAt = Date.now();
        await saveSnapshot(snap.value);
      }
    } catch (e) {
      failStreak++;
      log.warn(`成员状态自动刷新失败（连续 ${failStreak} 次，退避后再试）`, e);
    } finally {
      refreshing.value = false;
    }
  }

  /** 自动刷新开关（持久化；打开时立刻补一次） */
  async function setAutoRefresh(on: boolean) {
    autoRefresh.value = on;
    await setSetting(K_AUTO_REFRESH, on);
    if (!on) return;
    ensureTick();
    lastRefreshAttempt = 0;
    maybeAutoRefresh();
  }

  /** 手机档顶栏展开开关（持久化：重开页面保持上次选择） */
  async function setTopbarOpen(on: boolean) {
    topbarOpen.value = on;
    await setSetting(K_TOPBAR_OPEN, on);
  }

  /** 单成员刷新：重新查询该成员的 ffscouter 数据（需求 P0-2） */
  async function refreshMember(xid: number) {
    if (!snap.value || ffScanning.value) return;
    if (!(await ensureFfPermission())) { toast('需要授权 ffscouter.com 才能查询（授权弹窗被拒绝）', 'warning', 5000); return; }
    const key = await resolveFFKey(await API.getKey());
    if (!key) { toast('未配置任何 key（设置页主 key 或 FF Scouter key）', 'warning'); return; }
    try {
      const { stats } = await scanFactionStats(key, [xid], {});
      if (!snap.value) return;
      snap.value = {
        ...snap.value,
        members: mergeStats(snap.value.members, stats),
        ffScannedAt: snap.value.ffScannedAt ?? Date.now(),
      };
      await saveSnapshot(snap.value);
      const m = snap.value.members.find((r) => r.xid === xid);
      toast(m && !m.noData ? `${m.name}：BS ${m.bsHuman ?? m.bs} · FF ${m.ff?.toFixed(2) ?? '—'}` : `${xid}：ffscouter 未收录该玩家`, 'info');
    } catch (e) {
      toast(errText(e), 'error');
    }
  }

  /** 私聊（单次手动点击触发；桥不在时降级资料页） */
  async function chat(xid: number, name: string) {
    // 即时反馈：openDm 链在 torn 页面里逐级尝试（有界等待），失败路径最长约 10s——先告知用户"在调起"。
    // 原生调起关闭时（默认）不弹这条：直接开资料页，说「正在调起」反而是误导。
    if (await isDmBridgeEnabled()) toast(`正在调起与「${name || xid}」的聊天窗…`, 'info');
    const r = await openChatFor(xid, name);
    toast(r.message, r.ok ? 'success' : 'warning', 5000);
  }

  /** 清除当前帮派快照（视图侧 AppModal 二次确认） */
  async function clearCache() {
    const id = snap.value?.factionId ?? Number(factionIdInput.value);
    if (!Number.isFinite(id) || id <= 0) return;
    await clearSnapshot(id);
    snap.value = null;
    toast(`帮派 ${id} 快照已清除`, 'success');
    void refreshCachedList();
  }

  /** 三态排序切换已收敛至 useTriSort（lib/ui/triSort.ts） */

  /** CSV 导出（当前筛选全集） */
  function exportCsv() {
    const { headers, data } = buildCsvRows(filtered.value, now.value);
    exportCSV(headers, data, `faction_${snap.value?.factionId ?? 'targets'}_${new Date().toISOString().slice(0, 10)}.csv`);
    toast('CSV 已导出', 'success');
  }

  return {
    factionIdInput, loading, stage, error, snap, scanned, now, autoRefresh, refreshing, isRefresher, refresherRole, filters, sort,
    ffScanning, scanProgress, ffWait, cachedFactions, filtered, groupByRegion, regionStats, topbarOpen,
    load, refresh, loadLast, pickCached, scanFF, stopScan, refreshMembers, setAutoRefresh, setTopbarOpen, refreshMember, chat, clearCache, toggleSort, exportCsv,
  };
});
