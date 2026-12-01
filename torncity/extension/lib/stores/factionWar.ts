// 帮派战目标看板 · 状态与动作（lib/faction-war 域的数据编排；视图层只渲染）
// 数据流：输入帮派 ID → 缓存优先（faction_targets store 秒读）→ 强刷走官方 API（2 次请求，限速客户端）
//        → ffscouter 批量阅兵（200/批，可停）→ mergeStats 落盘。合规边界见 docs/帮派战目标看板/需求文档.md。
import { computed, reactive, ref, watch } from 'vue';
import { defineStore } from 'pinia';
import { API } from '../core/api';
import { apiErrorText } from '../core/errors';
import { getSetting, setSetting } from '../core/db';
import { toast } from '../../components/toast';
import { isDmBridgeEnabled, openChatFor } from '../torn-site/chatClient';
import { useTriSort } from '../ui/triSort';
import { exportCSV } from '../utils/csv';
import { logger } from '../core/log';
import { fetchFactionBoard, mergeStats, statsFromSnapshot, scanFactionStats, filterMembers, sortMembers, buildCsvRows, PAGE_SIZE, loadSnapshot, saveSnapshot, clearSnapshot, listSnapshots, resolveFFKey, ensureFfPermission, makeDefaultFilters, type FactionSnapshot, type SortKey, type TargetsFilters } from '../faction-war';

const log = logger('faction-war');

const K_LAST_FACTION = 'factionWar.lastFactionId';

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
  const page = ref(1);
  const now = ref(Date.now());                       // 30s tick：住院剩余/最后行动相对时间刷新
  const filters = reactive<TargetsFilters>(makeDefaultFilters());
  const { sort, toggleSort } = useTriSort({ key: 'hospitalUntil', dir: 1 });
  const ffScanning = ref(false);
  const scanProgress = ref<{ done: number; total: number } | null>(null);
  const ffWait = ref<string | null>(null);           // ffscouter 退避提示（限速/重试）
  const cachedFactions = ref<CachedFactionMeta[]>([]);  // 已缓存帮派（下拉直选，免重输 ID）

  let scanCtl: AbortController | null = null;
  let nowTimer: ReturnType<typeof setInterval> | undefined;

  // ── computed ──
  const scanned = computed(() => snap.value?.ffScannedAt != null);   // 已阅兵过（决定未收录隐藏是否生效）
  const filtered = computed(() => (snap.value
    ? sortMembers(filterMembers(snap.value.members, filters, now.value, scanned.value), sort.key as SortKey | null, sort.dir)
    : []));
  const pages = computed(() => Math.max(1, Math.ceil(filtered.value.length / PAGE_SIZE)));
  const paged = computed(() => {
    const start = (page.value - 1) * PAGE_SIZE;
    return filtered.value.slice(start, start + PAGE_SIZE);
  });

  // 过滤变化 → 回到第 1 页（reactive watch 隐式深追踪）
  watch(filters, () => { page.value = 1; });

  function ensureTick() {
    if (nowTimer) return;
    nowTimer = setInterval(() => { now.value = Date.now(); }, 30_000);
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
          page.value = 1;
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
      await setSetting(K_LAST_FACTION, id);
      page.value = 1;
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
    factionIdInput, loading, stage, error, snap, scanned, page, now, filters, sort,
    ffScanning, scanProgress, ffWait, cachedFactions, filtered, pages, paged,
    load, refresh, loadLast, pickCached, scanFF, stopScan, refreshMember, chat, clearCache, toggleSort, exportCsv,
  };
});
