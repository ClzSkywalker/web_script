// 提醒闹钟 · 调度（chrome.alarms 一次性闹钟，名字前缀 "alarm:" + 业务 id）。
import { chromeApi } from '../chrome';
import { logger } from '../log';
import { clampLeadSeconds, isSameFlight, scheduleWhen, shouldSkipReschedule, type AlarmRecord, type AlarmSpec } from './model';
import { getRecord, removeRecord, upsertRecord } from './registry';

const log = logger('alarm');
export const ALARM_PREFIX = 'alarm:';

export function alarmName(id: string): string {
  return ALARM_PREFIX + id;
}

export interface ScheduleResult {
  id: string;
  when: number;
  skipped: boolean;
}

export async function scheduleAlarm(spec: AlarmSpec): Promise<ScheduleResult> {
  const now = Date.now();
  const existing = await getRecord(spec.id);
  if (shouldSkipReschedule(existing, spec)) {
    return { id: spec.id, when: existing?.triggerAt ?? scheduleWhen(spec.fireAt, spec.leadSeconds, now), skipped: true };
  }
  const triggerAt = spec.fireAt - clampLeadSeconds(spec.leadSeconds) * 1000;
  const when = scheduleWhen(spec.fireAt, spec.leadSeconds, now);
  const sameFlight = isSameFlight(existing, spec);
  const record: AlarmRecord = {
    ...spec,
    leadSeconds: clampLeadSeconds(spec.leadSeconds),
    triggerAt,
    createdAt: existing && sameFlight ? existing.createdAt : now,
    firedAt: existing && sameFlight ? existing.firedAt : undefined,
  };
  await upsertRecord(record);
  const alarms = chromeApi()?.alarms;
  if (!alarms?.create) {
    log.warn('alarms API 不可用，无法创建闹钟');
    return { id: spec.id, when, skipped: false };
  }
  await alarms.create(alarmName(spec.id), { when });
  return { id: spec.id, when, skipped: false };
}

export async function cancelAlarm(id: string): Promise<void> {
  const alarms = chromeApi()?.alarms;
  if (alarms?.clear) {
    try { await alarms.clear(alarmName(id)); } catch (e) { log.warn('清除闹钟失败', e); }
  }
  await removeRecord(id);
}
