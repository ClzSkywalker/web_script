// NPC Loot 域 · 纯格式化（倒计时 / 已过时长 / 血量 / 时间展示；只走 lib/utils/format.ts）
// 时间口径：展示时区由 fmtTime / fmtClock 按用户设置换算；TCT（= UTC）用显式 offsetMin=0（确定性 UTC 展示，不参与归属日）。
import { fmtClock, fmtInt, fmtTime, fmtTimeSecMs } from '../utils/format';
import { zonedParts } from '../utils/timezone';
import { SCHEDULE_SLOT_DEFS, type RoutineSlot } from './types';

const p2 = (n: number): string => String(n).padStart(2, '0');

/** 倒计时：Xh MMm SSs / MMm SSs / SSs（四舍五入、下限 0） */
export function formatCountdown(sec: number): string {
  const s = Math.max(0, Math.round(Number.isFinite(sec) ? sec : 0));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const r = s % 60;
  if (h > 0) return `${h}h ${p2(m)}m ${p2(r)}s`;
  if (m > 0) return `${m}m ${p2(r)}s`;
  return `${r}s`;
}

/** 排期卡大字倒计时：MM:SS（<1h）/ H:MM:SS */
export function formatBlockCountdown(sec: number): string {
  const s = Math.max(0, Math.round(Number.isFinite(sec) ? sec : 0));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const r = s % 60;
  if (h > 0) return `${h}:${p2(m)}:${p2(r)}`;
  return `${p2(m)}:${p2(r)}`;
}

/** 已过时长：Xh MMm / MMm */
export function formatElapsed(sec: number): string {
  const s = Math.max(0, Math.round(Number.isFinite(sec) ? sec : 0));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  if (h > 0) return `${h}h ${p2(m)}m`;
  return `${m}m`;
}

/** 血量数值：≥1e6 → 9.5m / 1.38m（至多 2 位小数、去尾零）；否则千分位整数；空 / 非数 → — */
export function formatLife(n: number | null | undefined): string {
  if (n == null || !Number.isFinite(n)) return '—';
  const v = Math.max(0, n);
  if (v >= 1e6) return (v / 1e6).toFixed(2).replace(/\.?0+$/, '') + 'm';
  return fmtInt(v);
}

/** 血量百分比（0–100 整数）；max<=0 → null */
export function lifePct(cur: number | null | undefined, max: number | null | undefined): number | null {
  if (cur == null || max == null || !Number.isFinite(cur) || !Number.isFinite(max) || max <= 0) return null;
  return Math.max(0, Math.min(100, Math.round((cur / max) * 100)));
}

/** 血量条档位：0 → zero；<50 → low；<90 → mid；否则 ok（null → zero） */
export function lifeTone(pct: number | null | undefined): 'zero' | 'low' | 'mid' | 'ok' {
  if (pct == null || !Number.isFinite(pct) || pct <= 0) return 'zero';
  if (pct < 50) return 'low';
  if (pct < 90) return 'mid';
  return 'ok';
}

/** 开始时间（用户展示时区，带月日：MM-DD HH:mm；跨天不缺日期） */
export function fmtStartTime(ts: number): string {
  return fmtLocalClock(ts);
}

/** 开始时间副标（TCT，MM-DD HH:mm） */
export function fmtStartTimeTct(ts: number): string {
  return fmtClock(ts, 0);
}

/** 本地时区 HH:mm */
export function fmtLocalTime(ts: number): string {
  return fmtTime(ts);
}

/** TCT（UTC）HH:mm */
export function fmtUtcTime(ts: number): string {
  return fmtTime(ts, 0);
}

/** 本地时区 MM-DD HH:mm（开打时间等） */
export function fmtLocalClock(ts: number): string {
  return fmtClock(ts);
}

/** TCT（UTC）MM-DD HH:mm */
export function fmtUtcClock(ts: number): string {
  return fmtClock(ts, 0);
}

/** 本地时区 HH:mm:ss（数据截至时刻，ms） */
export function fmtLocalClockSecMs(ms: number): string {
  return fmtTimeSecMs(ms);
}

/** TCT（UTC）HH:mm:ss（数据截至时刻，ms） */
export function fmtUtcClockSecMs(ms: number): string {
  return fmtTimeSecMs(ms, 0);
}

/** 展示时区的「日历日序号」（YYYYMMDD）：按 Y/M/D 三元组比较，不用 +86400s 猜「次日」——
 *  夏令时回拨日的一天有 25 小时，now + 86400s 仍落在同一天，会把「明天」误标成「今天」。 */
function localDayIndex(tsSec: number): number {
  const p = zonedParts(tsSec);
  return p.year * 10000 + p.month * 100 + p.day;
}

/** 展示时区的「下一个日历日」序号（纯日历运算，正确处理跨月 / 跨年） */
function nextLocalDayIndex(tsSec: number): number {
  const p = zonedParts(tsSec);
  const d = new Date(Date.UTC(p.year, p.month - 1, p.day + 1));
  return d.getUTCFullYear() * 10000 + (d.getUTCMonth() + 1) * 100 + d.getUTCDate();
}

function slotLocal(ts: number, nowSec: number): Pick<RoutineSlot, 'localLabel' | 'localClock' | 'dayLabel'> {
  const clock = fmtLocalClock(ts);
  const dayIndex = localDayIndex(ts);
  const todayIndex = localDayIndex(nowSec);
  const tomorrowIndex = nextLocalDayIndex(nowSec);
  const dayLabel: RoutineSlot['dayLabel'] = dayIndex === todayIndex ? 'same' : dayIndex === tomorrowIndex ? 'next' : 'other';
  const time = fmtLocalTime(ts);
  const localLabel = dayLabel === 'same' ? time : dayLabel === 'next' ? `次日 ${time}` : clock;
  return { localLabel, localClock: clock, dayLabel };
}

/** 四个社区惯例场次的下一次出现（按展示时区换算；TCT = UTC；非官方排期，估算用） */
export function routineSlots(nowSec: number): RoutineSlot[] {
  const dayStart = Math.floor(nowSec / 86_400) * 86_400;
  return SCHEDULE_SLOT_DEFS.map((def) => {
    let ts = dayStart + def.minutesOfDayUtc * 60;
    if (ts <= nowSec) ts += 86_400;
    return { tct: def.tct, ts, approximate: def.approximate, ...slotLocal(ts, nowSec) };
  });
}

/** 下一场惯例场次估算（全部场次中 ts 最小者）；idle 态展示「还有多久」 */
export function nextRoutineSlot(nowSec: number): RoutineSlot & { remainSec: number } {
  let best: RoutineSlot | null = null;
  for (const s of routineSlots(nowSec)) {
    if (!best || s.ts < best.ts) best = s;
  }
  if (!best) throw new Error('SCHEDULE_SLOT_DEFS 为空');
  return { ...best, remainSec: Math.max(0, best.ts - nowSec) };
}
