// NPC Loot 页状态（Pinia）：LZPT 轮询 + 时钟校准 + 可见性 + 官方降级切换
// 口径：docs/npc-loot/需求文档.md §4–§7；工程约定：docs/npc-loot/技术文档.md §5。
// 视图只读本 store；网络只在 lib/npc-loot/{lzpt,official}.ts 发生；P0 不写 DB / 缓存 / settings。
import { computed, ref } from 'vue';
import { defineStore } from 'pinia';
import { API } from '../core/api';
import { logger } from '../core/log';
import { tornDayKey } from '../utils/date';
import { toast } from '../../components/toast';
import {
  MANUAL_MIN_GAP_MS, OFFICIAL_MIN_GAP_MS, POLL_BACKOFF_MS, POLL_IDLE_MS,
  buildView, computeOffsetMs, fallbackNpcIds, fetchLzptLoot, fetchOfficialBatch, lzptErrorText, nextPollDelayMs,
  serverNowSec as toServerNowSec,
  type DataSource, type LzptLoot, type NpcLootView, type OfficialNpc,
} from '../npc-loot';

const log = logger('npc-loot');

export const useNpcLootStore = defineStore('npcLoot', () => {
  // ── 状态 ──
  const lzpt = ref<LzptLoot | null>(null);
  const official = ref<Record<number, OfficialNpc | null> | null>(null);
  const officialIds = ref<number[]>([]);
  const officialErr = ref<string | null>(null);
  const source = ref<DataSource>('lzpt');
  const offsetMs = ref(0);
  const dataAt = ref(0);
  const nowMs = ref(Date.now());
  const loading = ref(false);
  const refreshing = ref(false);
  const error = ref<string | null>(null);
  const failCount = ref(0);
  const currentDelayMs = ref(POLL_IDLE_MS);

  // ── 派生（口径全在 lib/npc-loot/model.ts）──
  const serverNowSec = computed(() => toServerNowSec(nowMs.value, offsetMs.value));
  const view = computed<NpcLootView | null>(() => buildView({
    lzpt: lzpt.value,
    official: official.value,
    officialIds: officialIds.value,
    source: source.value,
    nowSec: serverNowSec.value,
  }));
  const stale = computed(() => dataAt.value > 0 && nowMs.value - dataAt.value > Math.max(2 * currentDelayMs.value, 60_000));

  // ── 非响应式调度状态 ──
  let active = false;
  let runId = 0;
  let pollTimer: ReturnType<typeof setTimeout> | undefined;
  let tickTimer: ReturnType<typeof setInterval> | undefined;
  let lastManualAt = 0;
  let lastOfficialAt = 0;
  let lzptInFlight: Promise<boolean> | null = null;
  let officialInFlight: Promise<void> | null = null;
  let polling = false;

  const hidden = (): boolean => typeof document !== 'undefined' && document.visibilityState === 'hidden';

  function pollDelay(): number {
    const v = view.value;
    if (!v) {
      if (failCount.value > 0) {
        const idx = Math.min(failCount.value, POLL_BACKOFF_MS.length) - 1;
        return POLL_BACKOFF_MS[idx] ?? POLL_IDLE_MS;
      }
      return POLL_IDLE_MS;
    }
    return nextPollDelayMs({
      phase: v.phase,
      source: v.source,
      failCount: failCount.value,
      clearRemainSec: v.clearRemainSec,
      rows: v.rows.map((r) => ({ next: r.next, inHospital: r.inHospital, hospOut: r.hospOut, level: r.level, toL4Sec: r.toL4Sec })),
      nowSec: v.nowSec,
    });
  }

  function clearPollTimer(): void {
    if (pollTimer !== undefined) {
      clearTimeout(pollTimer);
      pollTimer = undefined;
    }
  }

  function scheduleNext(): void {
    clearPollTimer();
    if (!active || hidden()) return;
    const delay = pollDelay();
    currentDelayMs.value = delay;
    pollTimer = setTimeout(() => {
      pollTimer = undefined;
      void pollOnce();
    }, delay);
  }

  function applyLzpt(data: LzptLoot, receivedAtMs: number): void {
    lzpt.value = data;
    offsetMs.value = computeOffsetMs(data.time.current, receivedAtMs);
    dataAt.value = Date.now();
    source.value = 'lzpt';
    error.value = null;
    failCount.value = 0;
    official.value = null;
    officialIds.value = [];
    officialErr.value = null;
    loading.value = false;
    log.debug(`LZPT 更新：${data.order.length} 只 NPC`);
  }

  function handleLzptFailure(e: unknown): void {
    error.value = lzptErrorText(e);
    failCount.value += 1;
    loading.value = false;
    log.warn('LZPT 刷新失败：', error.value);
  }

  /** LZPT 拉取（单飞）：成功写快照与校时；失败只记错误与失败计数，是否降级由调用方决定 */
  function loadLzpt(): Promise<boolean> {
    if (lzptInFlight) return lzptInFlight;
    const run = runId;
    const p = (async (): Promise<boolean> => {
      try {
        const data = await fetchLzptLoot();
        const receivedAtMs = Date.now();
        if (run !== runId) return false;
        applyLzpt(data, receivedAtMs);
        return true;
      } catch (e) {
        if (run !== runId) return false;
        handleLzptFailure(e);
        return false;
      }
    })();
    lzptInFlight = p;
    void p.finally(() => { if (lzptInFlight === p) lzptInFlight = null; });
    return p;
  }

  /** 官方降级：无 key / 间隔不足直接跳过；至少 1 只成功才切 source='official'（全失败时保留旧官方行） */
  function tryEnterOfficialFallback(): Promise<void> {
    if (officialInFlight) return officialInFlight;
    if (Date.now() - lastOfficialAt < OFFICIAL_MIN_GAP_MS) return Promise.resolve();
    const run = runId;
    const p = (async (): Promise<void> => {
      let attempted = false;
      try {
        const key = await API.getKey();
        if (!key || run !== runId) return;
        // 月份按 Torn 日（UTC 00:00 切）取，走公共日工具，不自己写 getUTCMonth()
        const month = Number(tornDayKey().slice(5, 7));
        const lastIds = lzpt.value ? lzpt.value.order.slice() : [];
        const ids = fallbackNpcIds(month, lastIds);
        attempted = true;
        const res = await fetchOfficialBatch(ids, () => run !== runId || !active);
        if (run !== runId) return;
        const okCount = ids.filter((id) => res.rows[id] != null).length;
        officialErr.value = res.errors.length ? res.errors.join('；') : null;
        if (okCount > 0) {
          officialIds.value = ids;
          official.value = res.rows;
          source.value = 'official';
          dataAt.value = Date.now();
          loading.value = false;
          // 降级成功：页面可能仍在按 LZPT 失败退避排期 → 立即改按官方 30s 节奏
          if (active && !hidden()) scheduleNext();
        } else if (res.errors.length) {
          log.warn('官方降级失败：', officialErr.value);
        }
      } catch (e) {
        if (run === runId) officialErr.value = (e as Error)?.message ?? String(e);
      } finally {
        // 仅真正发起过官方批次才计冷却：无 key / 未开始时不能把下一次重试锁在 30 s 外
        if (attempted) lastOfficialAt = Date.now();
      }
    })();
    officialInFlight = p;
    void p.finally(() => { if (officialInFlight === p) officialInFlight = null; });
    return p;
  }

  async function pollOnce(): Promise<void> {
    if (!active || hidden() || polling) return;
    polling = true;
    const run = runId;
    try {
      if (source.value === 'official') {
        await tryEnterOfficialFallback();
        if (run !== runId || !active) return;
        await loadLzpt();
      } else {
        const ok = await loadLzpt();
        // 官方降级放后台：不阻塞本轮排期 / 手动刷新（成功后会自行切源并重排 30s 节奏）
        if (!ok && run === runId) void tryEnterOfficialFallback();
      }
    } finally {
      polling = false;
    }
    if (run !== runId || !active) return;
    scheduleNext();
  }

  async function refreshManual(): Promise<void> {
    if (refreshing.value) return;
    const now = Date.now();
    if (now - lastManualAt < MANUAL_MIN_GAP_MS) return;
    lastManualAt = now;
    refreshing.value = true;
    nowMs.value = Date.now();
    try {
      const ok = await loadLzpt();
      if (ok) {
        toast('已刷新', 'success', 2000);
      } else {
        void tryEnterOfficialFallback();
        toast(`刷新失败：${error.value ?? 'LZPT 暂不可用'}`, 'error', 4000);
      }
    } finally {
      refreshing.value = false;
      if (active && !hidden()) scheduleNext();
    }
  }

  function onVisibilityChange(): void {
    if (!active) return;
    if (hidden()) {
      clearPollTimer();
      return;
    }
    nowMs.value = Date.now();
    if (!lzpt.value && !official.value) {
      void pollOnce();
      return;
    }
    if (Date.now() - dataAt.value > pollDelay()) {
      void pollOnce();
      return;
    }
    scheduleNext();
  }

  function onTick(): void {
    if (!active || hidden()) return;
    nowMs.value = Date.now();
    // 到 clear 归零 / 进入 10 分钟窗口 → phase 变化使目标间隔变短，立即重排
    if (pollTimer !== undefined) {
      const want = pollDelay();
      if (want < currentDelayMs.value) scheduleNext();
    }
  }

  function start(): void {
    if (active) return;
    active = true;
    runId += 1;
    lastOfficialAt = 0;
    nowMs.value = Date.now();
    if (typeof document !== 'undefined') document.addEventListener('visibilitychange', onVisibilityChange);
    if (tickTimer === undefined) tickTimer = setInterval(onTick, 1000);
    if (!lzpt.value && !official.value) {
      loading.value = true;
      void pollOnce();
    } else if (Date.now() - dataAt.value > pollDelay()) {
      void pollOnce();
    } else {
      scheduleNext();
    }
  }

  function stop(): void {
    if (!active) return;
    active = false;
    runId += 1;
    clearPollTimer();
    if (tickTimer !== undefined) {
      clearInterval(tickTimer);
      tickTimer = undefined;
    }
    if (typeof document !== 'undefined') document.removeEventListener('visibilitychange', onVisibilityChange);
    loading.value = false;
    refreshing.value = false;
    lzptInFlight = null;
    officialInFlight = null;
    polling = false;
  }

  return {
    lzpt, official, officialIds, officialErr, source, offsetMs, dataAt, nowMs, loading, refreshing, error,
    failCount, currentDelayMs, serverNowSec, view, stale,
    start, stop, refreshManual,
  };
});
