// 纯字符串/格式化工具（无 DOM，Node 可测）—— 与旧 js/core/utils.js 逐行为等价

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
 * Unix 秒 → 「MM-DD HH:mm」。
 *
 * `offsetMin` 是相对 UTC 的分钟偏移，默认 0（UTC，与 Torn 日志口径一致）；
 * 飞花页传东八区 480，因为看的是"我几点飞"，得按自己的表算。
 */
export function fmtClock(ts: unknown, offsetMin = 0): string {
  if (ts === null || ts === undefined || Number.isNaN(Number(ts))) return '—';
  const d = new Date(Number(ts) * 1000 + offsetMin * 60_000);
  const p2 = (n: number) => String(n).padStart(2, '0');
  return `${p2(d.getUTCMonth() + 1)}-${p2(d.getUTCDate())} ${p2(d.getUTCHours())}:${p2(d.getUTCMinutes())}`;
}

/** 明细时间：单笔 MM-DD HH:mm；折叠了多笔时给出时间跨度 */
export function fmtClockSpan(from: unknown, to: unknown, count?: number, offsetMin = 0): string {
  if (!count || count <= 1 || Number(from) === Number(to)) return fmtClock(to, offsetMin);
  return `${fmtClock(from, offsetMin)} – ${fmtClock(to, offsetMin)}`;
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
