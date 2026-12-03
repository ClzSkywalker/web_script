// 监视页状态：目标/事件/设置 + 页面侧轮询（页面可见时接过后台刷新的班）
// 分工：后台 SW 用 chrome.alarms 每 30s 跑一次 runTick；页面可见时抢 Web Lock 并自管 5s 节拍，
//       后台看到锁被持有就跳过（与帮派战看板同款单刷新者选举）。全部请求仍走 lib/core/api 的全局闸门。
import { computed, reactive, ref } from 'vue';
import { defineStore } from 'pinia';
import { API } from '../core/api';
import { apiErrorText } from '../core/errors';
import { logger } from '../core/log';
import { webLocks } from '../core/locks';
import { toast } from '../../components/toast';
import {
  DEFAULT_SETTINGS, MAX_TARGETS, cloneRules, hasAnyRule, hitsOf,
  appendEvents, listEvents, listTargets, loadSettings, markAllRead, parseProfile, planRate,
  pollTarget, pruneEvents, publishStats, removeTarget, runTick, saveSettings, saveTarget,
  type NotifyMode, type WatchEvent, type WatchRules, type WatchSettings, type WatchTarget,
} from '../watch';

const log = logger('watch-store');
/** 添加流程第一步的结果（1 次 profile 的产物，落库前只在前端内存里） */
export interface PreviewResult {
  xid: number;
  name: string;
  level: number;
  snapshot: NonNullable<WatchTarget['snapshot']>;
}

const PAGE_TICK_MS = 5_000;
const LEADER_LOCK = 'tci:watch-poll';

export const useWatchStore = defineStore('watch', () => {
  const targets = ref<WatchTarget[]>([]);
  const events = ref<WatchEvent[]>([]);
  const settings = reactive<WatchSettings>({ ...DEFAULT_SETTINGS, quiet: { ...DEFAULT_SETTINGS.quiet } });
  const loading = ref(false);
  const error = ref<string | null>(null);
  const isLeader = ref(false);
  const now = ref(Date.now());
  const adding = ref(false);
  const previewing = ref(false);

  let tickTimer: ReturnType<typeof setInterval> | undefined;
  let nowTimer: ReturnType<typeof setInterval> | undefined;
  let release: (() => void) | null = null;

  const enabled = computed(() => targets.value.filter((t) => t.enabled));
  const unread = computed(() => events.value.filter((e) => !e.read).length);
  const hits = computed(() => targets.value.filter((t) => t.enabled && hitsOf(t.rules, t.snapshot).length > 0).length);
  const rate = computed(() => planRate(enabled.value.length, settings.interval, settings.slowInterval, settings.cap));

  const pageVisible = () => typeof document === 'undefined' || document.visibilityState !== 'hidden';

  async function init() {
    await reload();
    void publishStats(targets.value);   // 进页面先算一次命中数，侧栏徽标不用等下一拍
    Object.assign(settings, await loadSettings());
    nowTimer = setInterval(() => { now.value = Date.now(); }, 1000);
    void acquireLeader();
    if (typeof document !== 'undefined') {
      document.addEventListener('visibilitychange', onVisibility);
    }
  }

  function dispose() {
    if (tickTimer) clearInterval(tickTimer);
    if (nowTimer) clearInterval(nowTimer);
    tickTimer = undefined;
    if (typeof document !== 'undefined') document.removeEventListener('visibilitychange', onVisibility);
    release?.();
    release = null;
  }

  function onVisibility() {
    if (pageVisible()) void acquireLeader();
    else { release?.(); release = null; isLeader.value = false; if (tickTimer) { clearInterval(tickTimer); tickTimer = undefined; } }
  }

  /** 抢「页面刷新者」锁：抢到后每 5s 跑一拍（后台 30s 那颗会让出） */
  function acquireLeader() {
    if (!pageVisible() || isLeader.value) return;
    const locks = webLocks();
    if (!locks?.request) { isLeader.value = true; startLoop(); return; }
    void locks.request(LEADER_LOCK, async () => {
      isLeader.value = true;
      startLoop();
      await new Promise<void>((resolve) => { release = resolve; });
    });
  }

  function startLoop() {
    if (tickTimer) clearInterval(tickTimer);
    tickTimer = setInterval(async () => {
      const r = await runTick(PAGE_TICK_MS, { fromPage: true });
      if (r.events) await reloadEvents();
      if (r.polled) await reloadTargets();
    }, PAGE_TICK_MS);
  }

  async function reload() {
    loading.value = true;
    try {
      targets.value = await listTargets();
      events.value = await listEvents(200);
      error.value = null;
    } catch (e) {
      error.value = apiErrorText(e);
    } finally {
      loading.value = false;
    }
  }
  async function reloadTargets() { targets.value = await listTargets(); }
  async function reloadEvents() {
    events.value = await listEvents(200);
    if (!targets.value.length) await reloadTargets();
  }

  /** 目标预览：1 次 profile，只校验与取名称/状态，不落库（第一步） */
  async function previewTarget(xidRaw: number): Promise<PreviewResult | null> {
    const xid = Math.trunc(Number(xidRaw));
    if (!Number.isFinite(xid) || xid <= 0) { toast('请输入正确的 XID'); return null; }
    if (targets.value.some((t) => t.xid === xid)) { toast('这个目标已经在监视列表里了'); return null; }
    if (targets.value.length >= MAX_TARGETS) { toast(`最多监视 ${MAX_TARGETS} 个目标`); return null; }
    previewing.value = true;
    try {
      const prof = await API.raw('user', 'profile', xid);
      if (prof?.error) throw new Error(`API ${prof.error.code}: ${prof.error.error}`);
      const p = parseProfile(prof);
      return {
        xid,
        name: p.name || `#${xid}`,
        level: p.level,
        snapshot: {
          state: p.state, description: p.description, detail: p.detail, until: p.until,
          online: p.online, lastActionTs: p.lastActionTs, bazaar: null, bounty: null,
        },
      };
    } catch (e) {
      toast(`校验失败：${apiErrorText(e)}`);
      return null;
    } finally {
      previewing.value = false;
    }
  }

  /** 第二步落库：用预览结果 + 用户勾的监视项与通知口径建目标；**首拍即基线，不产生事件** */
  async function addTarget(pre: PreviewResult, rules: WatchRules, notify: NotifyMode, note = ''): Promise<boolean> {
    if (!hasAnyRule(rules)) { toast('至少勾选一项要监视的内容'); return false; }
    if (targets.value.some((t) => t.xid === pre.xid)) { toast('这个目标已经在监视列表里了'); return false; }
    if (targets.value.length >= MAX_TARGETS) { toast(`最多监视 ${MAX_TARGETS} 个目标`); return false; }
    adding.value = true;
    try {
      const target: WatchTarget = {
        xid: pre.xid,
        name: pre.name,
        level: pre.level,
        note: note.trim().slice(0, 60),
        enabled: true,
        intervalOverride: null,
        rules: cloneRules(rules),
        notify,
        snapshot: pre.snapshot,
        lastPollAt: Date.now(),
        lastSlowAt: 0,           // 慢车道留到下一拍补齐（悬赏/摆摊要先有基线才谈得上变化）
        failCount: 0,
        lastError: null,
        addedAt: Date.now(),
      };
      await saveTarget(JSON.parse(JSON.stringify(target)) as WatchTarget);
      await reloadTargets();
      void publishStats(targets.value);
      toast(`已开始监视：${target.name}`);
      return true;
    } catch (e) {
      toast(`添加失败：${apiErrorText(e)}`);
      return false;
    } finally {
      adding.value = false;
    }
  }

  async function patch(xid: number, fn: (t: WatchTarget) => WatchTarget) {
    const t = targets.value.find((x) => x.xid === xid);
    if (!t) return;
    // targets 里是 Vue 响应式代理，IndexedDB 的 structured clone 吃不下代理对象（DataCloneError），
    // 落库前必须先转成普通对象；同时让界面拿到同一份普通对象，避免再把代理写回去。
    const next = JSON.parse(JSON.stringify(fn({ ...t, rules: cloneRules(t.rules) }))) as WatchTarget;
    await saveTarget(next);
    const i = targets.value.findIndex((x) => x.xid === xid);
    if (i >= 0) targets.value[i] = next;
    void publishStats(targets.value);   // 规则/开关一变，命中数立刻重算（侧栏徽标不用等下一拍）
  }

  const toggle = (xid: number) => patch(xid, (t) => ({ ...t, enabled: !t.enabled }));
  const setRules = (xid: number, rules: WatchTarget['rules']) => patch(xid, (t) => ({ ...t, rules }));
  const setIntervalOverride = (xid: number, sec: number | null) => patch(xid, (t) => ({ ...t, intervalOverride: sec }));
  const setNotify = (xid: number, notify: NotifyMode) => patch(xid, (t) => ({ ...t, notify }));
  const setNote = (xid: number, note: string) => patch(xid, (t) => ({ ...t, note }));

  async function del(xid: number) {
    await removeTarget(xid);
    await reloadTargets();
    void publishStats(targets.value);
    toast('已删除监视目标');
  }

  async function pauseAll(paused: boolean) {
    for (const t of targets.value) if (t.enabled === paused) await patch(t.xid, (x) => ({ ...x, enabled: !paused }));
    toast(paused ? '已全部暂停' : '已全部恢复');
  }

  async function updateSettings(patchObj: Partial<WatchSettings>) {
    Object.assign(settings, patchObj);
    await saveSettings({ ...settings, quiet: { ...settings.quiet } });
  }

  async function readAll() {
    await markAllRead();
    await reloadEvents();
  }

  /** 手动强刷一个目标（不受周期限制，用于「我现在就想知道」） */
  async function refreshNow(xid: number) {
    const t = targets.value.find((x) => x.xid === xid);
    if (!t) return;
    const r = await pollTarget({ ...t, lastSlowAt: 0 }, true, Date.now());
    await saveTarget(r.target);
    if (r.events.length) { await appendEvents(r.events); await pruneEvents(); }
    await reloadTargets();
    await reloadEvents();
    if (r.target.lastError) toast(r.target.lastError);
    log.info(`手动刷新 #${xid}: ${r.events.length} 条事件`);
  }

  return {
    targets, events, settings, loading, error, isLeader, now, adding, previewing, enabled, unread, rate, hits,
    init, dispose, reload, reloadTargets, reloadEvents, previewTarget, addTarget, toggle, setRules,
    setIntervalOverride, setNotify, setNote, del, pauseAll, updateSettings, readAll, refreshNow,
  };
});
