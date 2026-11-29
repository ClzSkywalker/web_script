// 纯字符串/格式化工具（无 DOM，Node 可测）—— 与旧 js/core/utils.js 逐行为等价

export const esc = (s: unknown): string => String(s ?? '').replace(/[&<>"']/g, (c) => (
  { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]!
));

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

/** Unix 秒 → 相对时间（s/m/h/d） */
export function ago(ts: unknown): string {
  if (!ts) return '—';
  const s = Math.max(0, Date.now() / 1000 - Number(ts));
  if (s < 60) return Math.floor(s) + 's';
  if (s < 3600) return Math.floor(s / 60) + 'm';
  if (s < 86400) return Math.floor(s / 3600) + 'h';
  return Math.floor(s / 86400) + 'd';
}
