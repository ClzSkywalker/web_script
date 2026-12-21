// 悬赏看板状态：全服悬赏列表 + 本地过滤 + 状态核验 + 暂停/自动刷新
// 口径依据 docs/悬赏/需求文档.md：官方整表 5 分钟统一快照、按 reward 降序（阈值驱动提前停止）；
// 住院/状态需额外 1 请求/候选（v1 profile）。全部请求经 lib/core/api 统一限速闸门。
import { computed, reactive, ref } from 'vue';
import { defineStore } from 'pinia';
import {
  cloneFilter, crossedThreshold, defaultSettings, emptyFilter, fetchBountyPage, fetchTargetStatus,
  fetchFfStats, hasArrivedUnrefreshed, isStatusDue, passBaseFilter, passFilter, planBudget, planNextListDelay,
  remainSec, selectStatusCandidates, splitBudget,
  type Bounty, type BountyFilter, type BountyListMeta, type BountyPreset, type BountySettings, type BountyStatusInfo,
} from '../bounty';
import type { FfStat } from '../utils/ffstats';
import { CONFIG } from '../core/config';
import { API } from '../core/api';
import { getSetting, setSetting } from '../core/db';
import { apiErrorText } from '../core/errors';
import { logger } from '../core/log';
import { toast } from '../../components/toast';

const log = logger('bounty-store');
const CONFIG_KEY = 'bounty.config';

interface BountyRow {
  b: Bounty;
  st: BountyStatusInfo | undefined;
  /** 住院/监狱剩余秒；null = 无到期时刻 */
  remain: number | null;
  /** ffscouter 战力 / FF；undefined = 未取到 */
  ff: FfStat | undefined;
}

export const useBountyStore = defineStore('bounty', () => {
  const bounties = ref<Bounty[]>([]);
  const meta = ref<BountyListMeta | null>(null);
  const statusMap = ref<Record<number, BountyStatusInfo>>({});
  const ffMap = ref<Record<number, FfStat>>({});
  const ffError = ref<string | null>(null);
  const ffLoading = ref(false);
  const settings = reactive<BountySettings>(defaultSettings());
  const filter = reactive<BountyFilter>(emptyFilter());
  const presets = ref<BountyPreset[]>([]);
  const loading = ref(false);
  const statusLoading = ref(false);
  const error = ref<string | null>(null);
  const progress = ref('');
  const now = ref(Date.now());
  /** 下一次列表刷新时刻（ms）；null = 未排期 / 已暂停 */
  const nextListAt = ref<number | null>(null);

  let listTimer: ReturnType<typeof setTimeout> | undefined;
  let statusTimer: ReturnType<typeof setInterval> | undefined;
  let nowTimer: ReturnType<typeof setInterval> | undefined;
  let refetchTimer: ReturnType<typeof setTimeout> | undefined;
  let candidatesTimer: ReturnType<typeof setTimeout> | undefined;
  /** 上一轮成功拿到的服务器快照时点（秒）；用于判断服务器是否真的出了新快照 */
  let lastListTs: number | null = null;
  /** 上次「出院/出狱到点自动复核」的检查时刻（ms）：节流，避免预算不足时每秒空转 */
  let lastArrivalSweep = 0;
  /** 状态核验遇到限速 / 鉴权错误时的冷却截止（ms）；期间不再发状态请求 */
  let statusCooldownUntil = 0;
  const statusErrors = ref(0);
  const statusPaused = ref(false);
  /** 本轮请求预算（adaptive 模式下的窗口余量；0 = 已用满） */
  const listBudget = ref(0);
  const listPagesAllowed = ref(0);
  /** 本轮实际用于状态核验的人数上限（adaptive 下是预算余量，fixed 下 = statusCap） */
  const statusCapUsed = ref(0);
  /** 列表拉取的「代」：暂停/新一轮时自增，让在途循环自行放弃 */
  let listRun = 0;
  let initialized = false;

  const filterCtx = () => ({ myId: settings.myId, nowSec: Math.floor(now.value / 1000) });

  /** 通过基础条件（不含状态）的条数：状态核验候选池大小 */
  const baseCount = computed(() => {
    const ctx = filterCtx();
    return bounties.value.filter((b) => passBaseFilter(b, filter, ctx)).length;
  });

  /** 最终展示行（含状态过滤） */
  const rows = computed<BountyRow[]>(() => {
    const nowSec = Math.floor(now.value / 1000);
    const ctx = { myId: settings.myId, nowSec };
    const out: BountyRow[] = [];
    for (const b of bounties.value) {
      const st = statusMap.value[b.targetId];
      const ff = ffMap.value[b.targetId];
      if (!passFilter(b, st, filter, ctx, ff)) continue;
      out.push({ b, st, remain: st ? remainSec(st.until, nowSec) : null, ff });
    }
    return out;
  });

  const statusCheckedCount = computed(() => Object.keys(statusMap.value).length);

  /* ── 配置持久化（存 settings 域，随既有备份同步） ── */
  function persist(): void {
    void setSetting(CONFIG_KEY, {
      settings: { ...settings },
      filter: { ...filter },
      presets: JSON.parse(JSON.stringify(presets.value)),
    }).catch((e) => log.warn('保存悬赏配置失败', (e as Error).message));
  }

  async function loadConfig(): Promise<void> {
    try {
      const cfg = await getSetting<{ settings?: Partial<BountySettings>; filter?: Partial<BountyFilter>; presets?: BountyPreset[] }>(CONFIG_KEY);
      if (cfg?.settings) Object.assign(settings, defaultSettings(), cfg.settings);
      if (cfg?.filter) Object.assign(filter, emptyFilter(), cfg.filter);
      if (Array.isArray(cfg?.presets)) presets.value = cfg.presets.map((p) => ({ ...p, filter: { ...emptyFilter(), ...p.filter } }));
    } catch (e) {
      log.warn('读取悬赏配置失败', (e as Error).message);
    }
  }

  /* ── 拉列表：阈值驱动分页 + 整表同快照（官方 5 分钟缓存） ── */
  async function refreshList(opts: { forceStatus?: boolean } = {}): Promise<void> {
    const my = ++listRun;
    clearListTimer();                 // 手动/定时/阈值重拉统一在这里重排下一次，避免旧定时器叠加触发
    const prevListTs = lastListTs;    // 上一轮快照时点：用于判断服务器是否真的出了新快照
    loading.value = true;
    error.value = null;
    progress.value = '拉取第 1 页…';
    try {
      // ── 本轮预算（v1.3 方案 2：窗口余量自适应）──
      // 旧口径是 maxPages 与 statusCap 两把固定闸各管各的，一轮满配 30 次，
      // 而硬上限是滚动 60 秒 60 次 → 白扔一半额度。现在先算总预算，再分给翻页/核验。
      const budget = settings.budgetMode === 'adaptive'
        ? planBudget(await API.usageShared(), CONFIG.RATE_LIMIT_SHARED_CAP, settings.windowReserve)
        : settings.maxPages + settings.statusCap;
      const pagesAllowed = settings.budgetMode === 'adaptive'
        ? splitBudget(budget, settings.maxPages, settings.statusCap).pages
        : settings.maxPages;
      listBudget.value = budget;
      listPagesAllowed.value = pagesAllowed;

      const collected: Bounty[] = [];
      let offset = 0;
      let pages = 0;
      let total: number | null = null;
      let ts = 0;
      let delay = 0;
      let stoppedByThreshold = false;
      let hitPageCap = false;
      let stoppedByBudget = false;
      while (pages < pagesAllowed) {
        const page = await fetchBountyPage(offset);
        if (my !== listRun) return; // 被暂停 / 新一轮取代
        collected.push(...page.bounties);
        total = page.total ?? total;
        ts = page.timestamp || ts;
        delay = page.delay || delay;
        pages++;
        progress.value = `已拉 ${pages} 页 / ${collected.length} 条${total != null ? `（全服 ${total}）` : ''}…`;
        if (page.bounties.length === 0) break;
        if (total != null && offset + page.bounties.length >= total) break;
        // 降序列表：本页出现低于阈值的金额 → 后续只会更小，可停
        if (crossedThreshold(page.bounties.map((b) => b.reward), filter.amountMin)) { stoppedByThreshold = true; break; }
        offset += page.bounties.length;
      }
      // 预算不够翻完想要的页数 → 如实标记（不是阈值停、也不是撞 maxPages）
      if (settings.budgetMode === 'adaptive' && pages >= pagesAllowed && pagesAllowed < settings.maxPages && !stoppedByThreshold) {
        stoppedByBudget = true;
      }
      if (my !== listRun) return;
      if (pages >= settings.maxPages && !stoppedByThreshold) hitPageCap = true;
      // 窗口被其它模块占满时 pagesAllowed 可能为 0，本轮一条未拉：保留上一轮列表与状态缓存，
      // 否则用户看到「没有符合当前条件的悬赏」，下一轮恢复又被误读成数据突变。
      if (pagesAllowed > 0 || bounties.value.length === 0) {
        bounties.value = collected;
        meta.value = { total, timestamp: ts, delay, pagesFetched: pages, at: Date.now(), stoppedByThreshold, hitPageCap, stoppedByBudget };
        lastListTs = ts;
        // 清理已不在列表里的状态缓存
        const ids = new Set(collected.map((b) => b.targetId));
        const next: Record<number, BountyStatusInfo> = {};
        for (const [k, v] of Object.entries(statusMap.value)) if (ids.has(Number(k))) next[Number(k)] = v;
        statusMap.value = next;
        const nextFf: Record<number, FfStat> = {};
        for (const [k, v] of Object.entries(ffMap.value)) if (ids.has(Number(k))) nextFf[Number(k)] = v;
        ffMap.value = nextFf;
      } else if (meta.value) {
        // 列表不动，只把「本轮被预算挡住」如实写进 meta，避免展示成阈值命中
        meta.value = { ...meta.value, at: Date.now(), stoppedByBudget: true };
      }
    } catch (e) {
      if (my !== listRun) return;
      error.value = apiErrorText(e);
      log.warn('拉取悬赏列表失败', error.value);
    } finally {
      if (my === listRun) { loading.value = false; progress.value = ''; }
    }
    if (my === listRun) {
      // 下一次列表刷新按「服务器快照时点 + 缓存时长 + 1s」排期（见 planNextListDelay）；
      // 失败时 meta 仍是上一轮（或空），会退回本地兜底周期，不会连环重试。
      if (settings.autoRefresh) scheduleNextList(prevListTs);
      // 过滤优先级：列表字段（本地）→ 批量 FF（1 次/200 人）→ 逐人状态（1 次/人，只对前两级筛剩的候选）。
      // 必须串行：状态候选池依赖 FF 过滤结果，并发发状态请求会把请求浪费在 FF 条件本来就会筛掉的人身上。
      void syncCandidates(opts.forceStatus === true);
    }
  }

  /** 候选链路：先补批量 FF 数据，再对「列表 + FF」筛剩的候选逐人核验状态 */
  async function syncCandidates(forceStatus = false): Promise<void> {
    try {
      await refreshFf();
    } catch (e) {
      log.warn('战力/FF 获取异常', (e as Error).message);
    }
    try {
      await refreshStatuses(forceStatus);
    } catch (e) {
      log.warn('状态核验异常', (e as Error).message);
    }
  }

  /* ── 战力 / FF：ffscouter 一次批量取（单批 200，按批顺序取） ── */
  async function refreshFf(force = false): Promise<void> {
    if (ffLoading.value) return;
    const nowSec = Math.floor(now.value / 1000);
    const ctx = { myId: settings.myId, nowSec };
    // 只对基础过滤后的候选取（与状态核验同一批人，避免为无关条目花请求）；同一目标多条悬赏只查一次
    const ids = [...new Set(bounties.value.filter((b) => passBaseFilter(b, filter, ctx)).map((b) => b.targetId))];
    if (!ids.length) return;
    const missing = force ? ids : ids.filter((id) => !Object.prototype.hasOwnProperty.call(ffMap.value, id));
    if (!missing.length) return;
    ffLoading.value = true;
    try {
      const { stats, error } = await fetchFfStats(missing);
      ffError.value = error;
      const next = { ...ffMap.value };
      let changed = false;
      for (const [pid, st] of stats) { next[pid] = st; changed = true; }
      // 整批成功：请求过但 ffscouter 没返回的 id 记为「未收录」（noData）——
      // 这样「未收录」条件与状态候选池不会把「没查过（undefined）」当成「查过没收录」。
      // 失败（含多批中途失败）不补 noData：没查到的留 undefined，状态候选池会跳过它们，等下一轮重试。
      if (!error) {
        for (const id of missing) {
          if (Object.prototype.hasOwnProperty.call(next, id)) continue;
          next[id] = { playerId: id, fairFight: null, bsEstimate: null, bsHuman: null, lastUpdated: null, noData: true };
          changed = true;
        }
      }
      if (changed) ffMap.value = next;
    } finally {
      ffLoading.value = false;
    }
  }

  /* ── 状态核验：对「列表 + FF」筛剩的候选逐人查 profile（含住院倒计时） ── */
  /**
   * 对候选逐人核验状态。
   *
   * 四个关键点（2026-12-20 用户反馈「到达请求限制暂停后，后续请求直接停止、一直未核验」）：
   * 0. **候选池先过批量过滤**：基础条件（列表字段）+ FF/战力（批量数据）都通过才进池，
   *    未取到 FF 的不进池（等批量请求覆盖），同一目标只查一次（见 selectStatusCandidates）。
   * 1. **轮转**：候选按「最久未核验优先」排序，每轮最多查 statusCap 人，游标推进——
   *    以前每轮都取 slice(0, cap) 的同一批前 N 人，后面的候选永远轮不到，于是长期停在「未核验」。
   * 2. **失败即停**：限速（kind=rate）/ 鉴权错误时不继续请求下一个人（继续只会连环撞限速），
   *    直接冷却一段时间；成功则清零计数。
   * 3. **冷却期跳过**：冷却中不发请求，界面如实显示「限速冷却中」，而不是静默停摆。
   */
  async function refreshStatuses(force = false): Promise<void> {
    if (statusLoading.value) return;
    // 说明：即使没设状态/位置条件，也照常核验——「未核验」本身对用户没有信息量，
    // 而且用户随时可能加上状态条件。请求量由 statusCap 与周期控制（needsStatus 只用于提示文案）。
    if (Date.now() < statusCooldownUntil) {
      statusPaused.value = true;
      return;
    }
    // 冷却已过：必须复位暂停标记，否则上一轮的 true 会一直留在界面上，
    // 看起来像「永久停止」（用户 2026-12-20 反馈「没到限额就暂停了」的另一半原因）。
    if (statusPaused.value) {
      statusPaused.value = false;
      statusCooldownUntil = 0;
    }

    const nowSec = Math.floor(now.value / 1000);
    const ctx = { myId: settings.myId, nowSec };
    const staleMs = settings.statusInterval * 1000;
    // 候选 = 通过「基础过滤 + 批量 FF 过滤」的目标（selectStatusCandidates：去重、未取到 FF 的不进池）；
    // 按「从未核验 → 最久未核验」排序，实现轮转
    const candidates = selectStatusCandidates(bounties.value, filter, ctx, (id) => ffMap.value[id])
      .sort((a, c) => {
        const sa = statusMap.value[a];
        const sc = statusMap.value[c];
        if (!sa && !sc) return 0;
        if (!sa) return -1;
        if (!sc) return 1;
        return sa.at - sc.at;
      });
    if (!candidates.length) return;

    const nowMs = Date.now();
    const dueAll = candidates
      .filter((id) => isStatusDue(statusMap.value[id], nowMs, nowSec, staleMs, force));
    // 抢占并发守卫：下面的 API.usageShared() 是 async。若等算完 cap 才置位，
    // statusTimer / candidatesTimer / updateSettings / refreshNow 四路并发会在 await 期间
    // 同时越过守卫，各自发满一轮 profile 请求并互相覆盖 statusMap。
    statusLoading.value = true;
    // 本轮核验额度：adaptive 用「总预算 - 本轮已翻页消耗」的余量，fixed 用 statusCap
    let cap = settings.statusCap;
    try {
      if (settings.budgetMode === 'adaptive') {
        const budget = planBudget(await API.usageShared(), CONFIG.RATE_LIMIT_SHARED_CAP, settings.windowReserve);
        cap = splitBudget(budget, 0, settings.statusCap).status;
      }
    } catch (e) {
      statusLoading.value = false;
      throw e;
    }
    statusCapUsed.value = cap;
    const due = dueAll.slice(0, cap);
    if (!due.length) {
      statusLoading.value = false;
      return;
    }
    statusPaused.value = false;
    let consecutiveFail = 0;
    try {
      for (const id of due) {
        try {
          const st = await fetchTargetStatus(id);
          statusMap.value = { ...statusMap.value, [id]: st };
          consecutiveFail = 0;
          statusErrors.value = 0;
        } catch (e) {
          consecutiveFail++;
          statusErrors.value++;
          const msg = apiErrorText(e);
          log.warn(`状态核验失败 #${id}`, msg);
          // 只有「继续发也一定会失败」的错误才冷却：限速（RATE）与 key 无效/权限不足（BAD_KEY/NO_ACCESS）。
          // 其余（网络抖动、超时、单个玩家 404）属于单点失败，跳过这个人继续下一个即可——
          // 旧实现用 consecutiveFail>=2 兜底，会让两次偶发失败就白停 60 秒，用户看到「没到限额就停了」。
          const kind = (e as { kind?: string })?.kind;
          if (kind === 'RATE' || kind === 'BAD_KEY' || kind === 'NO_ACCESS' || kind === 'NO_KEY') {
            statusCooldownUntil = Date.now() + Math.max(60_000, settings.statusInterval * 1000);
            statusPaused.value = true;
            log.warn(`状态核验暂停：${msg}（冷却至 ${new Date(statusCooldownUntil).toLocaleTimeString()}）`);
            break;
          }
          // 偶发失败太多（>=5）说明接口整体不可用，本轮先收手，但不进入长冷却
          if (consecutiveFail >= 5) {
            log.warn(`状态核验本轮收手：连续失败 ${consecutiveFail} 次`);
            break;
          }
        }
      }
    } finally {
      statusLoading.value = false;
    }
  }

  /**
   * 单目标立即复核（行内「刷新」按钮）：1 次 profile 请求，不受 statusInterval 过期判断限制。
   * 仍受并发与冷却保护；限速 / 鉴权错误同样进入冷却，避免连环撞限速。
   */
  async function refreshOneStatus(targetId: number): Promise<boolean> {
    if (statusLoading.value) return false;
    if (Date.now() < statusCooldownUntil) {
      toast('状态核验冷却中，稍后再试');
      return false;
    }
    statusLoading.value = true;
    try {
      const st = await fetchTargetStatus(targetId);
      statusMap.value = { ...statusMap.value, [targetId]: st };
      statusErrors.value = 0;
      return true;
    } catch (e) {
      const msg = apiErrorText(e);
      log.warn(`状态核验失败 #${targetId}`, msg);
      toast(`刷新 #${targetId} 状态失败：${msg}`, 'warning');
      const kind = (e as { kind?: string })?.kind;
      if (kind === 'RATE' || kind === 'BAD_KEY' || kind === 'NO_ACCESS' || kind === 'NO_KEY') {
        statusCooldownUntil = Date.now() + Math.max(60_000, settings.statusInterval * 1000);
        statusPaused.value = true;
      }
      return false;
    } finally {
      statusLoading.value = false;
    }
  }

  /* ── 定时器 / 暂停 ── */
  function clearListTimer(): void {
    if (listTimer) { clearTimeout(listTimer); listTimer = undefined; }
    nextListAt.value = null;
  }
  /**
   * 排期下一次列表刷新：按服务器下发的 `bounties_timestamp + bounties_delay + 1s` 判断
   * （不再用本地固定 5 分钟周期）。服务器没给时点 / 快照未推进时退回 `listInterval` 兜底。
   */
  function scheduleNextList(prevTs: number | null = lastListTs): void {
    clearListTimer();
    if (!settings.autoRefresh) return;
    const nowMs = Date.now();
    const m = meta.value;
    const wait = planNextListDelay({
      timestampSec: m?.timestamp ?? 0,
      delaySec: m?.delay ?? 0,
      nowMs,
      lastTimestampSec: prevTs,
      fallbackMs: Math.max(60, settings.listInterval) * 1000,
    });
    nextListAt.value = nowMs + wait;
    listTimer = setTimeout(() => { listTimer = undefined; void refreshList(); }, wait);
  }
  function startTimers(): void {
    stopTimers();
    scheduleNextList();
    statusTimer = setInterval(() => void refreshStatuses(), Math.max(30, settings.statusInterval) * 1000);
  }
  function stopTimers(): void {
    clearListTimer();
    if (statusTimer) { clearInterval(statusTimer); statusTimer = undefined; }
  }

  function pause(): void {
    settings.autoRefresh = false;
    listRun++;                 // 让在途列表循环放弃
    stopTimers();
    loading.value = false;
    statusLoading.value = false;
    progress.value = '';
    persist();
    toast('已暂停自动刷新');
  }
  function resume(): void {
    settings.autoRefresh = true;
    startTimers();
    persist();
    void refreshList();
    toast('已恢复自动刷新');
  }
  function togglePause(): void { if (settings.autoRefresh) pause(); else resume(); }

  /* ── 过滤 / 设置 ── */
  /** 金额阈值变化需要重新翻页；输入框逐键触发，防抖以免一个数字打好几次请求 */
  function scheduleRefetch(): void {
    if (refetchTimer) clearTimeout(refetchTimer);
    if (candidatesTimer) { clearTimeout(candidatesTimer); candidatesTimer = undefined; }
    refetchTimer = setTimeout(() => { refetchTimer = undefined; void refreshList(); }, 500);
  }
  /** 会影响「状态候选池」的条件：L1 列表字段 + L2 FF/战力（状态/位置/城市只影响展示，不改变候选池） */
  const CANDIDATE_KEYS: (keyof BountyFilter)[] = [
    'amountMin', 'amountMax', 'levelMin', 'levelMax', 'reasonKeyword', 'anonymity', 'excludeMine', 'excludeExpired',
    'ffMin', 'ffMax', 'bsMin', 'bsMax', 'ffFilter',
  ];
  function changesCandidates(patch: Partial<BountyFilter>): boolean {
    return CANDIDATE_KEYS.some((k) => Object.prototype.hasOwnProperty.call(patch, k) && patch[k] !== filter[k]);
  }
  /** 候选条件变化（如放宽等级/FF 范围）：按优先级补跑 批量 FF → 逐人状态，别让新候选干等下一轮定时器 */
  function scheduleCandidates(): void {
    if (candidatesTimer) clearTimeout(candidatesTimer);
    candidatesTimer = setTimeout(() => { candidatesTimer = undefined; void syncCandidates(); }, 500);
  }
  function setFilter(patch: Partial<BountyFilter>): void {
    const needRefetch = Object.prototype.hasOwnProperty.call(patch, 'amountMin') && patch.amountMin !== filter.amountMin;
    const candidateDirty = changesCandidates(patch);
    Object.assign(filter, patch);
    persist();
    if (needRefetch) scheduleRefetch();
    else if (candidateDirty) scheduleCandidates();
  }
  function resetFilter(): void {
    Object.assign(filter, emptyFilter());
    persist();
    scheduleRefetch();
  }
  function updateSettings(patch: Partial<BountySettings>): void {
    const prev = { ...settings };
    const restart = ('listInterval' in patch && patch.listInterval !== settings.listInterval)
      || ('statusInterval' in patch && patch.statusInterval !== settings.statusInterval)
      || ('autoRefresh' in patch);
    Object.assign(settings, patch);
    persist();
    if (restart && settings.autoRefresh) startTimers();
    // 状态核验上限：立即生效——先更新展示，自动刷新开着就立刻按新上限补跑一轮（不等到下个状态周期）。
    // 否则「上限 20 人/轮」改大后顶部仍显示旧值、剩余预算也不动，看起来像「参数没法调整」。
    if ('statusCap' in patch && patch.statusCap !== prev.statusCap) {
      statusCapUsed.value = Math.max(1, Math.floor(settings.statusCap));
      if (settings.autoRefresh) void refreshStatuses();
    }
    // 列表预算相关参数（最大页数 / 预算模式 / 预留）：等下一轮快照太慢，自动刷新开着就立刻重拉一轮
    const listDirty = ('maxPages' in patch && patch.maxPages !== prev.maxPages)
      || ('budgetMode' in patch && patch.budgetMode !== prev.budgetMode)
      || ('windowReserve' in patch && patch.windowReserve !== prev.windowReserve);
    if (listDirty && settings.autoRefresh) void refreshList();
  }

  /* ── 预设 ── */
  function savePreset(name: string): void {
    const nm = name.trim();
    if (!nm) { toast('给预设起个名字'); return; }
    presets.value = [...presets.value, { id: `p${Date.now().toString(36)}`, name: nm, filter: cloneFilter(filter) }];
    persist();
    toast(`已保存预设「${nm}」`);
  }
  function applyPreset(id: string): void {
    const p = presets.value.find((x) => x.id === id);
    if (!p) return;
    Object.assign(filter, emptyFilter(), p.filter);
    persist();
    void refreshList();
    toast(`已套用「${p.name}」`);
  }
  function deletePreset(id: string): void {
    presets.value = presets.value.filter((x) => x.id !== id);
    persist();
  }

  /* ── 生命周期 ── */
  async function init(): Promise<void> {
    if (initialized) return;
    initialized = true;
    await loadConfig();
    nowTimer = setInterval(() => {
      now.value = Date.now();
      // 出院/出狱时刻到点（界面显示「已到达」）：不用等整轮状态周期，自动补一轮复核（10s 节流 + 冷却/并发保护）
      if (!settings.autoRefresh || statusLoading.value || Date.now() < statusCooldownUntil) return;
      const nowSec = Math.floor(now.value / 1000);
      if (!hasArrivedUnrefreshed(statusMap.value, nowSec)) return;
      if (now.value - lastArrivalSweep < 10_000) return;
      lastArrivalSweep = now.value;
      void refreshStatuses();
    }, 1000);
    if (settings.autoRefresh) startTimers();
    void refreshList();
  }
  function dispose(): void {
    stopTimers();
    if (refetchTimer) { clearTimeout(refetchTimer); refetchTimer = undefined; }
    if (candidatesTimer) { clearTimeout(candidatesTimer); candidatesTimer = undefined; }
    if (nowTimer) { clearInterval(nowTimer); nowTimer = undefined; }
    listRun++;
    initialized = false;
  }

  return {
    bounties, meta, statusMap, ffMap, ffError, ffLoading, settings, filter, presets, loading, statusLoading, error, progress, now, nextListAt,
    baseCount, rows, statusCheckedCount,
    statusErrors, statusPaused, statusCooldownUntil,
    listBudget, listPagesAllowed, statusCapUsed,
    init, dispose, refreshList, refreshStatuses, refreshFf, refreshOneStatus, refreshNow: () => refreshList({ forceStatus: true }),
    pause, resume, togglePause, setFilter, resetFilter, updateSettings,
    savePreset, applyPreset, deletePreset,
  };
});
