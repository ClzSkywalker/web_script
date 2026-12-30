// 纯字符串/格式化工具（无 DOM，Node 可测）—— 与旧 js/core/utils.js 逐行为等价
import { displayOffsetMin } from './timezone';

const HTML_ESC: Record<string, string> = {
  '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
};

export const esc = (s: unknown): string => String(s ?? '').replace(/[&<>"']/g, (c) => HTML_ESC[c] ?? c);

export const fmtInt = (n: unknown): string => (n == null || Number.isNaN(Number(n))) ? '—'
  : Math.round(Number(n)).toLocaleString('en-US');

export const fmtMoney = (n: unknown): string => (n == null || Number.isNaN(Number(n))) ? '—'
  : '$' + Math.round(Number(n)).toLocaleString('en-US');

/** ≥1e6 → x.xm；≥1e5 → 整数k；≥1e3 → x.xk；否则整数（null → '0'、undefined/NaN → '—'，与旧版一致） */
export function kfmt(n: unknown): string {
  const v = Number(n);
  if (Number.isNaN(v)) return '—';
  if (Math.abs(v) >= 1e6) return (v / 1e6).toFixed(2) + 'm';
  if (Math.abs(v) >= 1e5) return Math.round(v / 1e3) + 'k';
  if (Math.abs(v) >= 1e3) return (v / 1e3).toFixed(1) + 'k';
  return fmtInt(v);
}

/** Torn 标准紧凑口径：≥1e9 → x.xxb；≥1e6 → x.xxm；≥1e3 → x.xk；否则整数 */
export function fmtShort(n: unknown): string {
  if (n == null) return '—';
  const v = Number(n);
  if (Number.isNaN(v)) return '—';
  const a = Math.abs(v);
  if (a >= 1e9) return (v / 1e9).toFixed(2) + 'b';
  if (a >= 1e6) return (v / 1e6).toFixed(2) + 'm';
  if (a >= 1e3) return (v / 1e3).toFixed(1) + 'k';
  return fmtInt(v);
}

/** 占比（0~1）→ 百分比文字：≥10% 取整、1~10% 一位小数、0.1~1% 两位小数，更小的非零值给 `<0.1%` */
export function fmtPct(v: unknown): string {
  const n = Number(v);
  if (!Number.isFinite(n) || n <= 0) return '0%';
  const pct = n * 100;
  if (pct >= 9.95) return Math.round(pct) + '%';
  if (pct >= 0.995) return (Math.round(pct * 10) / 10).toFixed(1) + '%';
  if (pct >= 0.095) return (Math.round(pct * 100) / 100).toFixed(2) + '%';
  return '<0.1%';
}

/** Unix 秒 → 相对时间（s/m/h/d） */
export function ago(ts: unknown): string {
  if (!ts) return '—';
  const s = Math.max(0, Date.now() / 1000 - Number(ts));
  if (s < 60) return Math.floor(s) + 's';
  if (s < 3600) return Math.floor(s / 60) + 'm';
  if (s < 86400) return Math.floor(s / 3600) + 'h';
  return Math.floor(s / 86400) + 'd';
}

/**
 * 展示时区：默认北京时间，可在设置页改成任意 IANA 时区（lib/utils/timezone.ts）。
 *
 * Torn 接口返回的时间戳（日志 ts、fulltime、until、travel.timestamp…）全是 Unix 秒，
 * 即 UTC 绝对时刻；界面显示时按「当前展示时区在该时刻的偏移」换算。**全项目时间显示只走
 * 本文件的 fmt* 函数，不要在各模块自己写 `getHours()` / `getUTCHours()` /
 * `toLocaleString('zh-CN')` / `getTimezoneOffset()`**——那样改时区时要满仓库找。
 *
 * ⚠ 展示时区只影响这里的时间文字，**不参与任何归属日 / 日窗口计算**。
 * 归属日（哪条日志算哪一天）由业务口径决定：Torn 日 = UTC 00:00 归次日（北京 08:00），见 lib/utils/date.ts。
 * UTC 18:00 是公司日 / 日报结算的调度时刻，不是日界。
 * 传 offsetMin 实参可显式指定偏移（确定性场景用）；不传就走设置里的 IANA 时区。
 */

/** 内部：Unix 秒 → 展示时区的 Date。调用方传秒；传毫秒会得到 5 万年后，务必注意 */
function displayDate(ts: unknown, offsetMin?: number): Date | null {
  if (ts === null || ts === undefined || Number.isNaN(Number(ts))) return null;
  const sec = Number(ts);
  const off = offsetMin ?? displayOffsetMin(sec);
  return new Date(sec * 1000 + off * 60_000);
}

/** Unix 秒 → 「MM-DD HH:mm」（按展示时区） */
export function fmtClock(ts: unknown, offsetMin?: number): string {
  const d = displayDate(ts, offsetMin);
  if (!d) return '—';
  const p2 = (n: number) => String(n).padStart(2, '0');
  return `${p2(d.getUTCMonth() + 1)}-${p2(d.getUTCDate())} ${p2(d.getUTCHours())}:${p2(d.getUTCMinutes())}`;
}

/**
 * 兼容「秒 / 毫秒」两种单位的 Unix 时间戳 → MM-DD HH:mm。
 *
 * 项目里同一个字段在不同模块时而传秒、时而传毫秒（`asOf` / `ts` 都踩过），调用方自己
 * 判断单位反复出错（总仪表盘就写出过 `fmtClock(ts * 1000)` 的双重乘法）。新代码优先用
 * 这个 Auto 版；`fmtClock` 保留严格按秒的语义供确定性场景使用。
 *
 * 阈值 1e12：2001-09-09 之后的毫秒时间戳都大于它，而秒时间戳要到公元 33658 年才达到。
 */
export function fmtClockAuto(ts: unknown, offsetMin?: number): string {
  const n = Number(ts);
  if (!Number.isFinite(n)) return '—';
  return fmtClock(n > 1e12 ? Math.floor(n / 1000) : n, offsetMin);
}

/** 秒/毫秒 → 「YYYY-MM-DD HH:mm」（按展示时区；备份/导入时间这类需要年份的展示用） */
export function fmtDateTimeAuto(ts: unknown): string {
  const n = Number(ts);
  if (!Number.isFinite(n)) return '—';
  const d = displayDate(Math.floor(n > 1e12 ? n / 1000 : n));
  if (!d) return '—';
  const p2 = (x: number) => String(x).padStart(2, '0');
  return `${d.getUTCFullYear()}-${p2(d.getUTCMonth() + 1)}-${p2(d.getUTCDate())} ${p2(d.getUTCHours())}:${p2(d.getUTCMinutes())}`;
}

/** Unix 秒 → 「HH:mm」（按展示时区；状态卡的落地/出院/满格时刻用） */
export function fmtTime(ts: unknown, offsetMin?: number): string {
  const d = displayDate(ts, offsetMin);
  if (!d) return '—';
  const p2 = (n: number) => String(n).padStart(2, '0');
  return `${p2(d.getUTCHours())}:${p2(d.getUTCMinutes())}`;
}

/** Unix 毫秒 → 「HH:mm」（按展示时区；已有 Date 对象/毫秒时间戳的场景用） */
export function fmtTimeMs(ms: unknown, offsetMin?: number): string {
  return fmtTime(ms == null || Number.isNaN(Number(ms)) ? null : Math.floor(Number(ms) / 1000), offsetMin);
}

/** Unix 毫秒 → 「HH:mm:ss」（按展示时区；顶栏「更新于」这类需要秒级的场景） */
export function fmtTimeSecMs(ms: unknown, offsetMin?: number): string {
  const sec = ms == null || Number.isNaN(Number(ms)) ? null : Math.floor(Number(ms) / 1000);
  const d = displayDate(sec, offsetMin);
  if (!d) return '—';
  const p2 = (n: number) => String(n).padStart(2, '0');
  return `${p2(d.getUTCHours())}:${p2(d.getUTCMinutes())}:${p2(d.getUTCSeconds())}`;
}

/** 明细时间：单笔 MM-DD HH:mm；折叠了多笔时给出时间跨度 */
export function fmtClockSpan(from: unknown, to: unknown, count?: number, offsetMin?: number): string {
  if (!count || count <= 1 || Number(from) === Number(to)) return fmtClock(to, offsetMin);
  return `${fmtClock(from, offsetMin)} – ${fmtClock(to, offsetMin)}`;
}

/** 秒数 → 倒计时文字：`1:02:03`（≥1h）或 `2:03`（<1h）；负数钳 0（CD / 飞行剩余共用，2026-12-30 从 StatusStrip 与 travelStatus 合并） */
export function fmtCountdown(sec: number): string {
  const s = Math.max(0, Math.floor(sec));
  const h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60), ss = s % 60;
  const p2 = (v: number) => (v < 10 ? '0' : '') + v;
  return h > 0 ? `${h}:${p2(m)}:${p2(ss)}` : `${m}:${p2(ss)}`;
}

/** 秒数 → `1h 27m` / `39m` / `2d 3h`（日志里的时长字段） */
export function fmtDuration(sec: unknown): string {
  const v = Math.max(0, Math.round(Number(sec)));
  if (!Number.isFinite(v)) return '—';
  if (v >= 86400) return `${Math.floor(v / 86400)}d ${Math.floor((v % 86400) / 3600)}h`;
  if (v >= 3600) return `${Math.floor(v / 3600)}h ${Math.floor((v % 3600) / 60)}m`;
  if (v >= 60) return `${Math.floor(v / 60)}m`;
  return `${v}s`;
}

/** 输入框数值解析：空 / "不限" → null；支持 50k / 1.2m 后缀；非法 → null */
export function parseNum(raw: unknown): number | null {
  const s = String(raw ?? '').trim().toLowerCase().replace(/,/g, '');
  if (!s || s === '不限') return null;
  const m = s.match(/^([\d.]+)\s*([km]?)$/);
  if (!m) return null;
  const n = parseFloat(m[1]);
  if (!Number.isFinite(n)) return null;
  return Math.round(n * (m[2] === 'm' ? 1e6 : m[2] === 'k' ? 1e3 : 1));
}
