// finance 域已发布接口（DDD Published Language）
// 域外一律从 '<path>/lib/finance' 导入（eslint 禁域外深路径 import），域内文件怎么拆、怎么改名都不影响调用方；
// 新增对外能力只在这里补一行。

export { importBingwa, parseBingwa } from './bingwa';
export type { BingwaImportResult } from './bingwa';
export { buildRaw, collectFinance, newsItems } from './collect';
export type { CollectResult } from './collect';
export { allocateBySales, resolveStockItems, stockWarnings, weekProfit, weekSparkline } from './insights';
export type { SparkPoint, StockSnapshot, StockWarnInput, StockWarnResult, WeekProfit } from './insights';
export { buildRows, collectGate, dateKeyOfTs, deriveCols, filterRows, isReportText, prevDateKey, summarize } from './model';
export type { FinanceRaw, FinanceRecord, FinanceRow, FinanceSummary, RangeKey } from './model';
