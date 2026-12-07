// training 域已发布接口（DDD Published Language）
// 域外一律从 '<path>/lib/training' 导入（eslint 禁域外深路径 import），域内文件怎么拆、怎么改名都不影响调用方；
// 新增对外能力只在这里补一行。

export { EDUCATION_COURSES, bonusMultiplier, bonusPctSum, buildBonusRows, perkSourceName } from './bonuses';
export type { BonusOverrides, BonusRow } from './bonuses';
export { gainPerTrain, listGymGainPerks, parseGymGainPerks, parsePerkLine, softCapS, spTerm, trainsPerDay } from './formula';
export { GYM_TABLE, STAT_CONSTANTS, STAT_KEYS, STAT_LABELS, evaluateGymReq, gymById, gymConditionText, gymDots, gymRequirementText } from './gyms';
export type { GymReqContext, GymReqEval, GymRequirement, StatKey } from './gyms';
export { aggregateGymDays, dayKeysOf, gymLogWindowOf, gymStatOf, tornDayKeyOf } from './gymLog';
export type { GymDayRow, GymDayTotals, GymDayView, GymLogLike } from './gymLog';
export { dailyGainStats, defaultTarget, economics, gainBand, modelDailyGain, projectIterative, projectModeA, projectModeB, snapshotDeltas, statPlanTable, statValue, xanBudget, xanBudgetWarn } from './model';
export type { PlanContext, PsCross, SnapshotDeltas, StatPlan, TrainingSnapshot } from './model';
export { ensureDailySnapshot, fetchGymPerkInfo, lastKnownGymId, loadSnapshots, parseGymInfoV2, snapshotFromApi, snapshotHasStats } from './snapshot';
export type { GymPerkInfo } from './snapshot';
export * from './viewModel';
