// 日志 data 里的金额求和（纯函数，Node 可测）
//
// 历史：parse.ts（明细摘要）与 classify.ts（官方索引兜底）各写了一份 deepSum，语义还不一样——
// 前者把负数也累加（明细里要看到输注），后者只累加正数（提取「这笔值多少钱」）。同一笔赌场账单
// （`winnings` / `losses` 是 `[{dontPass_13: 20000}]` 这种数组）走两条路径会算出不同金额。
// 另外两份都只认 `typeof === 'number'`，官方字段偶尔给字符串（`"50000"`）时会被当成 0。
//
// 现在统一到这里，用 allowNegative 区分两种口径。

const MAX_DEPTH = 3;

export interface SumNumericOptions {
  /** true = 负数也计入（明细展示用）；默认 false = 只累加正数（金额提取用） */
  allowNegative?: boolean;
  /** 递归层数（内部用，调用方不要传） */
  depth?: number;
}

/** 把数字 / 数字字符串 / 数组 / 对象里的金额逐层求和 */
export function sumNumeric(v: unknown, opts: SumNumericOptions = {}): number {
  const depth = opts.depth ?? 0;
  if (v == null || depth > MAX_DEPTH) return 0;
  const keep = (n: number): number => (Number.isFinite(n) ? (opts.allowNegative || n > 0 ? n : 0) : 0);
  if (typeof v === 'number') return keep(v);
  if (typeof v === 'string') {
    const t = v.trim();
    if (!t) return 0;
    return keep(Number(t));
  }
  if (Array.isArray(v)) return v.reduce((s: number, x) => s + sumNumeric(x, { ...opts, depth: depth + 1 }), 0);
  if (typeof v === 'object') {
    return Object.values(v as Record<string, unknown>)
      .reduce((s: number, x) => s + sumNumeric(x, { ...opts, depth: depth + 1 }), 0);
  }
  return 0;
}
