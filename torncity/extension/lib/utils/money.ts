// 金额输入框的纯函数（从 views/deals/MoneyInput.vue 抽出，便于 Node 单测；2026-12-30 检视 🟠）。
// 宽松解析与特殊过滤既有口径一致：40000 / 40,000 / 40k / 4万 / 4w / 0.5m / $40,000。

/** 金额 → 输入框展示文本（0 显示空，便于直接键入；否则千分位） */
export function fmtMoneyInput(n: number): string {
  return n && n > 0 ? n.toLocaleString('en-US') : '';
}

/** 宽松解析：非法 / 空 / 负值 / 0 → 0 */
export function parseMoneyInput(raw: string): number {
  let s = (raw ?? '').trim().replace(/[$,\s]/g, '').toLowerCase();
  if (!s) return 0;
  let mult = 1;
  if (s.endsWith('k')) { mult = 1e3; s = s.slice(0, -1); }
  else if (s.endsWith('w') || s.endsWith('万')) { mult = 1e4; s = s.replace(/[w万]$/, ''); }
  else if (s.endsWith('m')) { mult = 1e6; s = s.slice(0, -1); }
  const v = Number(s);
  return Number.isFinite(v) && v > 0 ? Math.round(v * mult) : 0;
}
