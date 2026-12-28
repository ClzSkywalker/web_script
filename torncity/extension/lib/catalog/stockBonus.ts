// 固定信息查询模块 · 股票分红文案解析（纯函数，无 IO）
//
// 为什么放 catalog：`bonus.description` 本身就是官方目录（/v2/torn/stocks → catalog/stocks.json）的字段，
// 解析规则与目录同源。经济收益（lib/economy）与股票域（lib/stocks）共用这一份，避免两处各写一套正则漂移。
// 语义与 lib/stores/economy.ts 原实现逐字一致：cash / item / points / bonus（其余加成，含能量/神经/快乐与被动 perk）。
// 股票域需要把「能量 / 神经 / 快乐」再细分时，在 lib/stocks/effects.ts 的 classifyKind 里做（不改这里的取值）。

export type StockBonusKind = 'cash' | 'item' | 'points' | 'bonus';

export interface ParsedStockBonus {
  kind: StockBonusKind;
  /**
   * cash → 金额；points → 点数；item → 0（数量看 qty）；bonus → 0
   */
  amount: number;
  /** item 专用：物品名（如 `Drug Pack`） */
  itemName?: string;
  /** item 专用：数量（如 `1x Drug Pack` → 1） */
  qty?: number;
  /** 原始文案（trim 后），用于展示与兜底 */
  raw: string;
}

/** 官方股票分红的 `description` 分四类：`$12,000,000` / `1x Drug Pack` / `100 points` / 其它加成 */
export function parseStockBonus(desc: unknown): ParsedStockBonus {
  const raw = String(desc ?? '').trim();
  const cash = /^\$([\d,]+)$/.exec(raw);
  if (cash) return { kind: 'cash', amount: Number(cash[1].replace(/,/g, '')), raw };
  const item = /^(\d+)\s*x\s+(.+)$/i.exec(raw);
  if (item) return { kind: 'item', amount: 0, qty: Number(item[1]), itemName: item[2].trim(), raw };
  const pts = /^(\d+)\s+points?$/i.exec(raw);
  if (pts) return { kind: 'points', amount: Number(pts[1]), raw };
  return { kind: 'bonus', amount: 0, raw };
}
