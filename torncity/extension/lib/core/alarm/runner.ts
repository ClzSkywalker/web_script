// 提醒闹钟 · 触发编排（alarms 到点 → 响铃 + 通知 + 标记已提醒）与通知点击路由。
// 多闹钟同时到点（方案 §5.4）：铃声由 offscreen 单会话天然顶替不叠音；通知合并进当前活动通知
//（update 文案），不再各弹各卡。活动通知被点掉 / 停止 / 手动关闭后重置，下一个到点重新起一张。
// 活动通知状态落 chrome.storage.session：SW 30s 空闲回收后内存丢失，下个到点会新开第二张卡（2026-12-30 检视 🟡）。
import { chromeApi } from '../chrome';
import { getRecord, markFired } from './registry';
import { playRing, stopRing } from './ring';
import { alarmNotificationId, clearAlarmNotification, parseAlarmNotificationId, showAlarmNotification, updateAlarmNotification } from './notify';
import { mergeAlarmText } from './model';

interface ActiveNotif { id: string; title: string; message: string; count: number }

const ACTIVE_NOTIF_KEY = 'alarm.activeNotif';
/** 当前活动闹钟通知（null = 无活动通知，下一个到点新建）；session 存储不可用时退回内存 */
let activeNotif: ActiveNotif | null = null;

function sessionStore() {
  return chromeApi()?.storage?.session ?? null;
}

async function loadActiveNotif(): Promise<ActiveNotif | null> {
  const store = sessionStore();
  if (!store) return activeNotif;
  try {
    const got = await store.get(ACTIVE_NOTIF_KEY);
    const v = got[ACTIVE_NOTIF_KEY] as ActiveNotif | undefined;
    activeNotif = v && typeof v.id === 'string' ? v : null;
  } catch { /* 读失败保留内存值 */ }
  return activeNotif;
}

async function saveActiveNotif(v: ActiveNotif | null): Promise<void> {
  activeNotif = v;
  const store = sessionStore();
  if (!store) return;
  try {
    if (v) await store.set({ [ACTIVE_NOTIF_KEY]: v });
    else await store.remove(ACTIVE_NOTIF_KEY);
  } catch { /* ignore */ }
}

/** chrome.alarms 到点：响铃 + 弹通知 + 标记已提醒（同一航班重复触发时直接忽略） */
export async function fireAlarm(businessId: string): Promise<void> {
  const record = await getRecord(businessId);
  if (!record || record.firedAt != null) return;
  const soundOn = record.sound ? record.sound.enabled !== false : true;
  if (soundOn) void playRing(record.sound);
  const active = await loadActiveNotif();
  if (active) {
    // 合并：不新建通知卡，更新当前活动通知文案（mergeAlarmText 内带上限防过长）
    const m = mergeAlarmText(active.title, active.message, active.count, record.title, record.message);
    const next: ActiveNotif = { id: active.id, title: m.title, message: m.message, count: active.count + 1 };
    await saveActiveNotif(next);
    updateAlarmNotification(next.id, next.title, next.message);
  } else {
    const notifId = showAlarmNotification(record);
    if (notifId) await saveActiveNotif({ id: notifId, title: record.title, message: record.message, count: 1 });
  }
  await markFired(businessId, Date.now());
}

export async function stopActiveAlarm(): Promise<void> {
  const active = await loadActiveNotif();
  if (active) { clearAlarmNotification(active.id); await saveActiveNotif(null); }
  await stopRing();
}

/** 通知点击（点卡片打开对应页面；点「停止闹钟」按钮停铃） */
export function bindAlarmNotificationClick(): void {
  const api = chromeApi();
  if (!api?.notifications) return;
  api.notifications.onClicked?.addListener((id) => {
    const parsed = parseAlarmNotificationId(id);
    if (!parsed) return;
    void (async () => {
      const record = await getRecord(parsed.businessId);
      let target: string | undefined;
      if (record && record.onClick && record.onClick !== 'none') {
        // 外链优先（CD/资源满类跳 Torn 页面），否则扩展页路由（popup.html#/xxx）
        target = record.onClick.url
          ?? (record.onClick.popup ? api.runtime?.getURL?.(`popup.html${record.onClick.popup}`) : undefined);
      }
      const active = await loadActiveNotif();
      if (active?.id === id) { clearAlarmNotification(id); await saveActiveNotif(null); }
      await stopRing();
      if (target) { try { void api.tabs?.create?.({ url: target }); } catch { /* ignore */ } }
    })();
  });
  api.notifications.onButtonClicked?.addListener((id, buttonIndex) => {
    const parsed = parseAlarmNotificationId(id);
    if (!parsed) return;
    if (buttonIndex === 0) {
      void (async () => {
        clearAlarmNotification(id);
        const active = await loadActiveNotif();
        if (active?.id === id) await saveActiveNotif(null);
        await stopRing();
      })();
    }
  });
  // 用户手动关掉通知（× / 滑掉）：重置活动通知，避免下一个到点 update 到不存在的 id 丢通知
  api.notifications.onClosed?.addListener((id) => {
    if (!parseAlarmNotificationId(id)) return;
    void (async () => {
      const active = await loadActiveNotif();
      if (active?.id === id) await saveActiveNotif(null);
    })();
  });
}

export { alarmNotificationId };
