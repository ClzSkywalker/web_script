// 提醒闹钟 · 系统通知（silent:true 只做视觉，声音交给铃声；带「停止闹钟」按钮）。
import { chromeApi } from '../chrome';
import type { AlarmRecord } from './model';

const NS = 'alarm';

export function alarmNotificationId(record: Pick<AlarmRecord, 'id' | 'fireAt'>): string {
  return `${NS}:${record.id}:${record.fireAt}`;
}

export interface ParsedAlarmNotification {
  businessId: string;
  fireAt: number;
}

/** 通知 id = alarm:<业务id>:<fireAt>；业务 id 本身可含冒号（travel:arrive），故取最后一个冒号切分 */
export function parseAlarmNotificationId(id: string): ParsedAlarmNotification | null {
  if (!id.startsWith(NS + ':')) return null;
  const rest = id.slice(NS.length + 1);
  const cut = rest.lastIndexOf(':');
  if (cut <= 0) return null;
  const businessId = rest.slice(0, cut);
  const fireAt = Number(rest.slice(cut + 1));
  if (!businessId || !Number.isFinite(fireAt)) return null;
  return { businessId, fireAt };
}

export function showAlarmNotification(record: AlarmRecord): string | null {
  const api = chromeApi();
  if (!api?.notifications?.create) return null;
  const id = alarmNotificationId(record);
  const iconUrl = api.runtime?.getURL ? api.runtime.getURL('icon/128.png') : undefined;
  const options: Record<string, unknown> = {
    type: 'basic', title: record.title, message: record.message, iconUrl,
    silent: true, requireInteraction: true, priority: 2,
  };
  if (record.showStopButton !== false) options.buttons = [{ title: '停止闹钟' }];
  api.notifications.create(id, options);
  return id;
}

export function clearAlarmNotification(id: string): void {
  try { chromeApi()?.notifications?.clear?.(id); } catch { /* ignore */ }
}

/** 更新已存在的闹钟通知（多闹钟合并文案用）；不存在/失败静默（回来方下一轮自然重建） */
export function updateAlarmNotification(id: string, title: string, message: string): void {
  const api = chromeApi();
  if (!api?.notifications?.update) return;
  const iconUrl = api.runtime?.getURL ? api.runtime.getURL('icon/128.png') : undefined;
  try {
    api.notifications.update(id, { type: 'basic', title, message, iconUrl, silent: true, requireInteraction: true, priority: 2, buttons: [{ title: '停止闹钟' }] });
  } catch { /* ignore */ }
}
