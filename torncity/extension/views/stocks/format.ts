// 股票页 · 展示格式化（只做展示缩写，不做业务计算；口径计算全在 lib/stocks 纯函数）
import { fmtShort, fmtInt } from '../../lib/utils/format';

/** 金额缩写：$3.49b / $32.98m / $1,234（负值带 - 前缀） */
export function usd(n: unknown): string {
  if (n == null) return '—';
  const v = Number(n);
  if (!Number.isFinite(v)) return '—';
  return (v < 0 ? '-$' : '$') + fmtShort(Math.abs(v));
}
/** 带符号百分比：+2.3% / −1.0%（真正减号 U+2212 太挑字体，用 ASCII -） */
export function pctS(x: unknown, digits = 1): string {
  if (x == null) return '—';
  const v = Number(x);
  if (!Number.isFinite(v)) return '—';
  return (v >= 0 ? '+' : '-') + Math.abs(v).toFixed(digits) + '%';
}
export function pctN(x: unknown, digits = 1): string {
  if (x == null) return '—';
  const v = Number(x);
  if (!Number.isFinite(v)) return '—';
  return v.toFixed(digits) + '%';
}
export function num(n: unknown): string {
  return fmtInt(n);
}
export function gradeText(g: string): string {
  if (g === 'na') return '不适用';
  if (g === 'unvalued') return '需估值';
  return g;
}
export function gradeClass(g: string): string {
  if (g === 'A' || g === 'B') return 'b-green';
  if (g === 'C') return 'b-yellow';
  if (g === 'na') return 'b-purple';
  return 'b-gray';
}
export function kindClassOf(kind: string, passive: boolean): string {
  if (passive) return 'b-purple';
  if (kind === 'cash') return 'b-green';
  if (kind === 'item') return 'b-blue';
  if (kind === 'points') return 'b-yellow';
  return 'b-gray';
}
export function verdictClass(label: string): string {
  if (label === '高位' || label === '偏热') return 'b-red';
  if (label === '低位' || label === '偏冷') return 'b-green';
  return 'b-gray';
}
/** 外部链接（新标签打开；只跳转不请求） */
export function openExternal(url: string): void {
  window.open(url, '_blank', 'noopener,noreferrer');
}
export const STOCKS_GAME_URL = 'https://www.torn.com/page.php?sid=stocks';
export const WEAV3R_STOCKS_URL = 'https://weav3r.dev/stocks';
export const tornsyChartUrl = (sym: string): string => `https://tornsy.com/${encodeURIComponent(sym)}/d1`;
