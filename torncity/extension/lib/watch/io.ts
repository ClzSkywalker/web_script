// 监视域 · I/O 与调度（页面与后台 SW 共用同一份实现）
// 数据流：due 目标 → API（1 次 profile；慢车道到期再加 bazaar/bounties）→ diff → 落库 → 必要时系统通知
// 合规：全部走 lib/core/api（1000ms 串行 + 60 次/分共享窗口）；本域自压到 settings.cap（默认 30 次/分）。
import { API } from '../core/api';
import { chromeApi } from '../core/chrome';
import { webLocks } from '../core/locks';
import { apiErrorText } from '../core/errors';
import { DB, getSetting, setSetting } from '../core/db';
import { logger } from '../core/log';
import { planRate, perTickBudget } from './budget';
import { transitionsOf, type EventDraft } from './diff';
import { parseBazaar, parseBounties, parseProfile } from './parse';
import { hitsOf, watchesDim } from './states';
import { batchText, eventText } from './format';
import { DEFAULT_SETTINGS, MAX_TARGETS, migrateRules, type WatchEvent, type WatchSettings, type WatchSnapshot, type WatchTarget } from './types';

const log = logger('watch');

/** 该目标是否盯摆摊（决定是否把 bazaar 并进 profile 请求） */
function hasBazaarRule(r: WatchTarget['rules']): boolean {
  return watchesDim(r, 'bazaar');
}
/** 该目标是否盯悬赏（没盯就不发 v2 请求——省掉 0.2 次/分/目标） */
function hasBountyRule(r: WatchTarget['rules']): boolean {
  return watchesDim(r, 'bounty');
}

const EVENTS_KEEP = 500;
const EVENTS_MAX_AGE_MS = 30 * 86_400_000;
const QUIET = 'quiet';
/** 本域系统通知 id 前缀：点击路由靠它认领自己的通知（notifications.onClicked 是全局事件，不按域分） */
const NOTIFICATION_PREFIX = 'watch';

/* ── 设置 ─────────────────────────────────────────────────── */
export async function loadSettings(): Promise<WatchSettings> {
  const saved = await getSetting<Partial<WatchSettings>>('watch.settings');
  return { ...DEFAULT_SETTINGS, ...(saved ?? {}), quiet: { ...DEFAULT_SETTINGS.quiet, ...(saved?.quiet ?? {}) } };
}
export async function saveSettings(s: WatchSettings): Promise<void> {
  await setSetting('watch.settings', s);
}

/* ── 目标 ─────────────────────────────────────────────────── */
export async function listTargets(): Promise<WatchTarget[]> {
  await DB.init();
  const rows = await DB.getAll<WatchTarget>('watch_target');
  // v0.7.27 规则结构变更：读到老规则就地迁移并回写（一次性，之后不再触发）
  const out: WatchTarget[] = [];
  for (const raw of rows) {
    const prevRules: unknown = raw.rules;
    const rules = migrateRules(prevRules);
    const changed = JSON.stringify(rules) !== JSON.stringify(prevRules);
    const t: WatchTarget = { ...raw, rules };
    if (changed) await DB.put('watch_target', t);
    out.push(t);
  }
  return out.sort((a, b) => a.addedAt - b.addedAt);
}
export async function saveTarget(t: WatchTarget): Promise<void> {
  await DB.init();
  await DB.put('watch_target', t);
}
export async function removeTarget(xid: number): Promise<void> {
  await DB.init();
  await DB.remove('watch_target', xid);
  const evs = await DB.getAllByIndex<WatchEvent>('watch_event', 'by_xid', xid);
  for (const e of evs) if (e.id != null) await DB.remove('watch_event', e.id);
}
export async function getTarget(xid: number): Promise<WatchTarget | null> {
  await DB.init();
  return (await DB.get<WatchTarget>('watch_target', xid)) ?? null;
}

/* ── 事件 ─────────────────────────────────────────────────── */
export async function listEvents(limit = 100): Promise<WatchEvent[]> {
  await DB.init();
  const rows = await DB.getAll<WatchEvent>('watch_event');
  return rows.sort((a, b) => b.at - a.at).slice(0, limit);
}
export async function appendEvents(evs: Omit<WatchEvent, 'id'>[]): Promise<number> {
  if (!evs.length) return 0;
  await DB.init();
  await DB.putMany('watch_event', evs);
  return evs.length;
}
export async function markAllRead(): Promise<void> {
  await DB.init();
  const rows = await DB.getAll<WatchEvent>('watch_event');
  const unread = rows.filter((e) => !e.read && e.id != null).map((e) => ({ ...e, read: true }));
  await DB.putMany('watch_event', unread);
}
export async function pruneEvents(): Promise<void> {
  await DB.init();
  const rows = (await DB.getAll<WatchEvent>('watch_event')).sort((a, b) => b.at - a.at);
  const cutoff = Date.now() - EVENTS_MAX_AGE_MS;
  const dead = rows.filter((e, i) => (i >= EVENTS_KEEP || e.at < cutoff) && e.id != null).map((e) => e.id as number);
  await DB.removeMany('watch_event', dead);
}

/* ── 单目标轮询 ───────────────────────────────────────────── */
function mergeSnapshot(prev: WatchSnapshot | null, next: Partial<WatchSnapshot>): WatchSnapshot {
  return {
    state: next.state ?? prev?.state ?? 'Unknown',
    description: next.description ?? prev?.description ?? '',
    detail: next.detail ?? prev?.detail ?? '',
    until: next.until ?? prev?.until ?? 0,
    online: next.online ?? prev?.online ?? 'Unknown',
    lastActionTs: next.lastActionTs ?? prev?.lastActionTs ?? 0,
    bazaar: next.bazaar !== undefined ? next.bazaar : (prev?.bazaar ?? null),
    bounty: next.bounty !== undefined ? next.bounty : (prev?.bounty ?? null),
  };
}

/**
 * 拉一个目标。wantSlow=true 时顺带取 bazaar + bounties（两个慢车道请求）。
 * 返回新的目标记录与待落库事件；请求失败不产生事件、不清空既有快照（数据中断 ≠ 状态变化）。
 */
export async function pollTarget(t: WatchTarget, wantBounty: boolean, nowMs: number): Promise<{ target: WatchTarget; events: Omit<WatchEvent, 'id'>[]; requests: number }> {
  let requests = 0;
  const next: Partial<WatchSnapshot> = {};
  try {
    // v1 支持 selection 合并（v0.7.23 实测）：profile + bazaar 一次取回，摆摊不再额外花请求；
    // 悬赏只有 v2 端点（v1 会报 code 23），所以仍单发，且只在勾了悬赏规则时才发。
    const wantsBazaar = hasBazaarRule(t.rules);
    const selections = wantsBazaar ? 'profile,bazaar' : 'profile';
    const prof = await API.raw('user', selections, t.xid);
    requests++;
    if (prof?.error) throw new Error(`API ${prof.error.code}: ${prof.error.error}`);
    const p = parseProfile(prof);
    next.state = p.state;
    next.description = p.description;
    next.detail = p.detail;
    next.until = p.until;
    next.online = p.online;
    next.lastActionTs = p.lastActionTs;
    if (wantsBazaar) next.bazaar = parseBazaar(prof);
    if (p.name) t = { ...t, name: p.name || t.name, level: p.level || t.level };
  } catch (e) {
    const msg = apiErrorText(e);
    return {
      target: { ...t, failCount: t.failCount + 1, lastError: msg, lastPollAt: nowMs },
      events: [],
      requests,
    };
  }

  let slowAt = t.lastSlowAt;
  if (wantBounty) {
    try {
      const bo = await API.v2(`/user/${t.xid}/bounties`);
      requests++;
      next.bounty = bo?.error ? (t.snapshot?.bounty ?? null) : parseBounties(bo);
      slowAt = nowMs;
    } catch (e) {
      log.warn(`悬赏拉取失败 #${t.xid}`, apiErrorText(e));
    }
  }

  const snapshot = mergeSnapshot(t.snapshot, next);
  const drafts: EventDraft[] = transitionsOf(t.snapshot, snapshot, t.rules, nowMs);
  const events = drafts.map((d) => ({
    xid: t.xid, type: d.type, at: nowMs, occurredAt: d.occurredAt, data: d.data, read: false,
  }));
  const updated: WatchTarget = {
    ...t, snapshot, lastPollAt: nowMs, lastSlowAt: slowAt, failCount: 0, lastError: null,
  };
  return { target: updated, events, requests };
}

/* ── 一 tick ──────────────────────────────────────────────── */
export interface TickResult { polled: number; events: number; skipped?: 'disabled' | 'page' | 'busy' }

export async function runTick(tickMs = 30_000, opts: { fromPage?: boolean } = {}): Promise<TickResult> {
  const settings = await loadSettings();
  if (!settings.enabled) return { polled: 0, events: 0, skipped: 'disabled' };
  if (!opts.fromPage && await pageLeaderActive()) return { polled: 0, events: 0, skipped: 'page' };

  const now = Date.now();
  const all = await listTargets();
  await publishStats(all);                      // 命中数：每拍先对一次，规则改完不用等下一次请求
  const targets = all.filter((t) => t.enabled);
  if (!targets.length) return { polled: 0, events: 0 };

  const plan = planRate(targets.length, settings.interval, settings.slowInterval, settings.cap);
  const dueMs = Math.max(plan.effectiveInterval, settings.interval) * 1000;
  const bountyDueMs = plan.bountyEffective * 1000;
  const budget = perTickBudget(settings.cap, tickMs);

  const due = targets
    .filter((t) => now - t.lastPollAt >= (t.intervalOverride ? t.intervalOverride * 1000 : dueMs))
    .sort((a, b) => a.lastPollAt - b.lastPollAt)
    .slice(0, budget);
  if (!due.length) return { polled: 0, events: 0 };

  let polled = 0;
  let spent = 0;
  const allEvents: Omit<WatchEvent, 'id'>[] = [];
  const changed: WatchTarget[] = [];
  for (const t of due) {
    const wantBounty = hasBountyRule(t.rules) && now - t.lastSlowAt >= bountyDueMs;
    const cost = 1 + (wantBounty ? 1 : 0);
    // 每拍请求数不超预算；至少放行一个目标，避免慢车道把这一拍挤空
    if (polled > 0 && spent + cost > budget) break;
    const r = await pollTarget(t, wantBounty, Date.now());
    changed.push(r.target);
    allEvents.push(...r.events);
    spent += cost;
    polled++;
  }
  // 一拍一个事务写完（审核 F3：此前每个目标一次 put，几十个目标就是几十次事务）
  await DB.putMany('watch_target', changed);
  if (allEvents.length) {
    await appendEvents(allEvents);
    await pruneEvents();
    await notifyEvents(allEvents, settings);
  }
  await publishStats(await listTargets());
  return { polled, events: allEvents.length };
}

/** 侧栏徽标数据：当前命中（值就在勾选状态里）的目标数，页面外也能读 */
export async function publishStats(targets?: WatchTarget[]): Promise<{ hits: number; total: number }> {
  const list = (targets ?? await listTargets()).filter((t) => t.enabled);
  const hits = list.filter((t) => hitsOf(t.rules, t.snapshot).length > 0).length;
  // 值没变就不写：页面 5s 一拍，每拍写一次 IndexedDB 纯属空转（12 次/分的无用写盘）
  const prev = await getSetting<{ hits: number; total: number } | null>('watch.stats');
  if (prev?.hits !== hits || prev?.total !== list.length) {
    await setSetting('watch.stats', { hits, total: list.length, at: Date.now() });
  }
  return { hits, total: list.length };
}

/* ── 系统通知 ─────────────────────────────────────────────── */

/** 页面是否持着刷新权（后台据此让出，避免双跑） */
export async function pageLeaderActive(): Promise<boolean> {
  const locks = webLocks();
  if (!locks?.query) return false;
  try {
    const snap = await locks.query();
    return (snap?.held ?? []).some((l) => l.name === 'tci:watch-poll');
  } catch { return false; }
}

export function inQuietHours(q: WatchSettings['quiet'], date = new Date()): boolean {
  if (!q.on) return false;
  const now = date.getHours() * 60 + date.getMinutes();
  const [fh, fm] = q.from.split(':').map(Number);
  const [th, tm] = q.to.split(':').map(Number);
  const from = fh * 60 + fm, to = th * 60 + tm;
  return from <= to ? now >= from && now < to : now >= from || now < to;
}

async function notifyEvents(events: Omit<WatchEvent, 'id'>[], settings: WatchSettings): Promise<void> {
  if (inQuietHours(settings.quiet)) return;
  const api = chromeApi();
  if (!api?.notifications?.create) return;
  const targets = await listTargets();
  // 目标级口径：关掉提醒的目标只记事件不弹窗；inherit 跟随全局开关
  const allowed = new Set(
    targets.filter((t) => (t.notify === 'on' ? true : t.notify === 'off' ? false : settings.notify)).map((t) => t.xid),
  );
  events = events.filter((e) => allowed.has(e.xid));
  if (!events.length) return;
  const nameOf = (xid: number) => targets.find((t) => t.xid === xid)?.name ?? `#${xid}`;
  const title = 'Torn 监视';
  const iconUrl = api.runtime?.getURL ? api.runtime.getURL('icon/128.png') : undefined;

  if (events.length === 1) {
    const e = events[0] as WatchEvent;
    api.notifications.create(`${NOTIFICATION_PREFIX}:${e.xid}:${e.at}`, { type: 'basic', title, message: eventText(e, nameOf(e.xid)), iconUrl, silent: false });
    return;
  }
  const names = [...new Set(events.map((e) => nameOf(e.xid)))];
  api.notifications.create(`${NOTIFICATION_PREFIX}:batch:${Date.now()}`, {
    type: 'basic', title,
    message: batchText(names, events.length),
    iconUrl, silent: false,
  });
}

/** 通知点击 → 打开监视页（事件页定位到目标在 P1） */
export function bindNotificationClick(): void {
  const api = chromeApi();
  if (!api?.notifications?.onClicked) return;
  api.notifications.onClicked.addListener((id) => {
    if (!id.startsWith(`${NOTIFICATION_PREFIX}:`)) return;      // 别域通知（如扫货 deals:）不归本域路由
    const url = api.runtime?.getURL?.('popup.html#/watch');
    if (url) { try { void api.tabs?.create?.({ url }); } catch { /* 打不开就算了 */ } }
  });
}

export { MAX_TARGETS, QUIET };
