// 提醒闹钟 · 待触发/已提醒清单（chrome.storage.local 持久化；SW 与扩展页共享）。
// 跨浏览器重启靠 chrome.alarms 的 persistAcrossSessions + 本清单在启动时对账。
import { chromeStorageLocal } from '../chrome';
import { logger } from '../log';
import type { AlarmRecord } from './model';

const log = logger('alarm');
const KEY = 'alarm.registry';
const STALE_FIRED_MS = 30 * 60_000;
const STALE_UNFIRED_MS = 10 * 60_000;

export async function loadRecords(): Promise<AlarmRecord[]> {
  const store = chromeStorageLocal();
  if (!store) return [];
  try {
    const r = await store.get(KEY);
    const v = r[KEY];
    return Array.isArray(v) ? (v as AlarmRecord[]) : [];
  } catch (e) {
    log.warn('读取闹钟清单失败', e);
    return [];
  }
}

export async function getRecord(id: string): Promise<AlarmRecord | null> {
  const all = await loadRecords();
  return all.find((x) => x.id === id) ?? null;
}

async function saveRecords(records: AlarmRecord[]): Promise<void> {
  const store = chromeStorageLocal();
  if (!store) return;
  await store.set({ [KEY]: records });
}

// 读-改-写串行化：同一上下文里 upsert / markFired / remove / prune 可能并发（scan 与 fireAlarm / 通知点击），
// 「读全量 → 改 → 写全量」互相覆盖会丢更新（丢 firedAt → 重复响；丢 travel 记录 → 重排）。
// 模块级 Promise 链即可（单 SW 单线程；跨上下文各有各的链，scanAlarms 本身有单飞，实际写者只有 SW）。
let writeChain: Promise<unknown> = Promise.resolve();
function withWriteLock<T>(fn: () => Promise<T>): Promise<T> {
  const run = writeChain.then(fn, fn);
  writeChain = run.catch(() => {});
  return run;
}

export function upsertRecord(record: AlarmRecord): Promise<void> {
  return withWriteLock(async () => {
    const all = await loadRecords();
    const idx = all.findIndex((x) => x.id === record.id);
    if (idx >= 0) all[idx] = record; else all.push(record);
    await saveRecords(all);
  });
}

export function markFired(id: string, at: number): Promise<void> {
  return withWriteLock(async () => {
    const all = await loadRecords();
    const rec = all.find((x) => x.id === id);
    if (!rec) return;
    rec.firedAt = at;
    await saveRecords(all);
  });
}

export function removeRecord(id: string): Promise<void> {
  return withWriteLock(async () => {
    const all = await loadRecords();
    const next = all.filter((x) => x.id !== id);
    if (next.length !== all.length) await saveRecords(next);
  });
}

/** 清理陈旧行：已提醒超过 30 分钟，或未提醒却早已过了目标时刻（>10 分钟）的记录 */
export function pruneRecords(now: number): Promise<number> {
  return withWriteLock(async () => {
    const all = await loadRecords();
    const keep = all.filter((r) => (r.firedAt != null ? now - r.firedAt < STALE_FIRED_MS : now - r.fireAt < STALE_UNFIRED_MS));
    if (keep.length !== all.length) await saveRecords(keep);
    return all.length - keep.length;
  });
}
