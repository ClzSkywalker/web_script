// employees 域已发布接口（DDD Published Language）
// 域外一律从 '<path>/lib/employees' 导入（eslint 禁域外深路径 import），域内文件怎么拆、怎么改名都不影响调用方；
// 新增对外能力只在这里补一行。

// 公司类型适配器（矿业默认数据）：外部以 mining 引用
export { default as mining } from './company/38-mining';

// hungarian/calibratedPred/resolveStaffing 为算法原语，发布给单测逐条断言
export { baseTotalOf, calibrateRow, calibratedPred, hungarian, hungarianMax, LOCK_LABEL, lockedSummary, managerClosure, managerSlotNames, numOrNull, planAllocation, positionPredictions, resolveStaffing } from './allocation';
// 需求 §12：同行岗位基准（纯函数）；§13.3：队列按星级（同星 → 放宽相邻 1 星 → 不限）
export {
  BENCH_COVERAGE_WARN, BENCH_MIN_SAMPLE, BENCH_SAMPLE, BENCH_TTL_MS, aggregateStaff, benchConfidence, buildTargets,
  cohortScopeLabel, countUnfilled, countZeroIncome, coverageOf, diffTargets, qualifiedPool, resolveCohortScope, round1,
  selectCohort, starPoolCounts,
} from './benchmark';
export type { BenchConfidence, BenchDiff, BenchSample, BenchStat, CohortCandidate, CohortFilter, CohortScope, StarPool } from './benchmark';
// 需求 §13：同行排班基准（纯函数）—— 属性总量 / 司内强弱档 / 逐岗强人率 / 优先岗排序
export {
  SEATING_LEVELS, SEATING_MIN_COMPANIES, SEATING_MIN_SEATS, SEATING_STRENGTH_CUT, aggregateSeating, buildSeats, isQualifiedFit,
  mySeatStats, pooledBaseRate, priorityCut, priorityPositions, reqSumOf, sampleMedianTotal, seatedCompanyCount, strengthTiers,
  strongSeatsOf, workTotalOf,
} from './peerSeating';
export type { MySeatStat, PriorityRow, SeatStat, SeatingLevel, SeatingSample, SeatStrength, Strength } from './peerSeating';
export type { ManagerBoon, PlanLocked, PlanPriorityIn, PlanPriorityRow, PlanResult, PlanUnmatched } from './allocation';
export { COLS, COL_TIPS, DELTA_KEYS, PAGE_SIZE, RED_FLAG_TIP, renderDelta, statCell, renderXanCell } from './columns';
export type { CompanyAdapter, PositionDef } from './company/adapter';
export { Registry, matchSpecial, mergePositions, normalizePositions } from './company/registry';
// 需求 §12.9：通用适配器（39 类由 catalog 生成）
export { SIZE_COST_STEP, SIZE_RATIOS, adapterPositionNames, capacityLadderOf, genericAdapter, toPositionDef } from './company/generic';
export type { CatalogPositionLike, CatalogTypeLike } from './company/generic';
export { cachedCompanyData, companyIdOf, getPositionsData, loadStaffing, mergeSnapshotRow, saveSnapshot } from './companyData';
export type { SnapshotRecord } from './companyData';
export { DEBUFF_THRESHOLD, MAX_DAILY_TRAINS, buildInfo, buildKpis, buildStats, debuffEmployees, resolveStorageSpace, trainsWarning } from './companyMetrics';
export type { DashInfo, DashKpis, DashStats, DebuffEmp, TrainsWarn } from './companyMetrics';
export { buildCsvRows } from './csv';
export { STAT_TITLES, buildRows, filterSortRows, parseNewsTrains } from './rows';
export { COMPONENTS, compsOf, diffEmployees, pickYesterday, settleEndOf, settlePair, settlementsBetween } from './snapshot';
export type { CompDelta, CompKey, CompValues, EmployeeDiff, SettlePair, SettledCapture, SnapshotEmployee, SnapshotLike } from './snapshot';
export type { CellCtx, CompanyData, EmpColumn, EmpRow, PosBundle, RawEmployee, StaffingInfo, YesterdayDiff } from './types';
export { Xan, calcPerDay, parseXanRecord } from './xan';
export { checkTotal, compositeFit, effStat, fitRatio, grade, predict, trainGain } from './effectiveness';
export type { Stats } from './effectiveness';
export type { XanRec } from './xan';
// 未在域内找到（需人工确认）: mining
