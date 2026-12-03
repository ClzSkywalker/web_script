// employees 域已发布接口（DDD Published Language）
// 域外一律从 '<path>/lib/employees' 导入（eslint 禁域外深路径 import），域内文件怎么拆、怎么改名都不影响调用方；
// 新增对外能力只在这里补一行。

// 公司类型适配器（矿业默认数据）：外部以 mining 引用
export { default as mining } from './company/38-mining';

// hungarian/calibratedPred/resolveStaffing 为算法原语，发布给单测逐条断言
export { calibrateRow, calibratedPred, hungarian, hungarianMax, planAllocation, positionPredictions, resolveStaffing } from './allocation';
// 需求 §12：同行岗位基准（纯函数）
export {
  BENCH_COVERAGE_WARN, BENCH_MIN_SAMPLE, BENCH_SAMPLE, BENCH_TTL_MS, aggregateStaff, benchConfidence, buildTargets,
  countUnfilled, countZeroIncome, coverageOf, diffTargets, qualifiedPool, round1, selectCohort,
} from './benchmark';
export type { BenchConfidence, BenchDiff, BenchSample, BenchStat, CohortCandidate } from './benchmark';
export type { PlanResult } from './allocation';
export { COLS, COL_TIPS, DELTA_KEYS, PAGE_SIZE, RED_FLAG_TIP, renderDelta, statCell, renderXanCell } from './columns';
export type { CompanyAdapter, PositionDef } from './company/adapter';
export { Registry, matchSpecial, mergePositions, normalizePositions } from './company/registry';
// 需求 §12.9：通用适配器（39 类由 catalog 生成）
export { SIZE_COST_STEP, SIZE_RATIOS, adapterPositionNames, capacityLadderOf, genericAdapter, toPositionDef } from './company/generic';
export type { CatalogPositionLike, CatalogTypeLike } from './company/generic';
export { cachedCompanyData, getPositionsData, loadStaffing, saveSnapshot } from './companyData';
export { DEBUFF_THRESHOLD, MAX_DAILY_TRAINS, buildInfo, buildKpis, buildStats, debuffEmployees, resolveStorageSpace, trainsWarning } from './companyMetrics';
export type { DashInfo, DashKpis, DashStats, DebuffEmp, TrainsWarn } from './companyMetrics';
export { buildCsvRows } from './csv';
export { STAT_TITLES, buildRows, filterSortRows, parseNewsTrains } from './rows';
export { diffEmployees, pickYesterday } from './snapshot';
export type { EmployeeDiff, SnapshotEmployee } from './snapshot';
export type { CellCtx, CompanyData, EmpColumn, EmpRow, PosBundle, RawEmployee, StaffingInfo, YesterdayDiff } from './types';
export { Xan, calcPerDay, parseXanRecord } from './xan';
export { checkTotal, compositeFit, effStat, fitRatio, grade, predict, trainGain } from './effectiveness';
export type { Stats } from './effectiveness';
export type { XanRec } from './xan';
// 未在域内找到（需人工确认）: mining
