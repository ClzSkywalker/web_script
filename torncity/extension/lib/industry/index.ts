// 行业分析域 · 已发布接口（DDD Published Language）
// 域外一律从 '<path>/lib/industry' 导入（eslint 禁域外深路径）；域内文件怎么拆、怎么改名都不影响调用方。
export {
  fetchCompanySeats, fetchCompanyStaff, fetchStockPrices, fetchWorkTotal, normalizeCompany, normalizeSeats, normalizeStaff,
  normalizeWorkTotal,
} from './api';
export { industryCatalog, industryType, industryTypes, loadIndustryCatalog } from './catalog';
export type { IndustryCatalog } from './catalog';
export {
  EDU_GATED, FULL_RATIO, MIN_SAMPLE, SIZE_RATIO, SIZE_TIERS, STAFF_TIERS, STOCK_SHARES, WH_TIERS,
  aggregateWeek, analyzeIndustry, computeThresholds, costBreakdown, cumulativeTierCost, defaultCostConfig,
  diffSnapshots, fillRate, fullCost, medianOfEarning, paybackWeeks, sortByKey, starDistribution, starOf, tierCost,
  tierEmployees, weekKeyUTC,
} from './model';
export type { AggregateInput } from './model';
export {
  clearIndustryData, commitType, isStaffFresh, latestWeekPerType, loadAllMetas, loadCompanies, loadMeta,
  loadPrevCompanies, loadStaff, loadWeeks, refreshMetaCounts, saveStaff,
} from './store';
export type { CommitInput } from './store';
export { estimateRequests, isSyncing, isWeekSnapshotDue, lastSettlement, needsSync, syncAllTypes, syncType } from './sync';
export type { SyncAllResult, SyncOptions, SyncProgress, TypeSyncResult } from './sync';
export type {
  CompanyStaff, CostBreakdown, CostConfig, Credibility, IndustryAnalysis, IndustryCompany, IndustryListRow, IndustryMeta,
  IndustryType, IndustryWeekRow, PositionRow, SnapshotDiff, SpecialRow, StaffSeat, StarBucket, StatTriple, StockPrices,
  ThresholdRow,
} from './types';
