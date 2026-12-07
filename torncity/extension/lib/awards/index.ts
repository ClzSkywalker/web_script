// 荣誉奖项域 · 已发布接口（barrel）。域外只允许 import 这里（分层规则 A/B/C，eslint.config.mjs）。
export type {
  AwardDetail, AwardFilters, AwardKind, AwardState, AwardView, AwardsDict,
  CatalogEntry, CatalogFile, CategoryBlock, RawRosterEntry, ZhSource,
} from './types';
export { loadCatalog, type AwardsCatalog } from './catalog';
export { loadDict } from './dict';
export { applyTemplates, catZh, lookupDesc, lookupName, NO_PROGRESS_CARD, noProgressDetail, numWordsToNumber, rarityInfo, RAR_ZH, STATE_ZH } from './translate';
export {
  catsOf, fetchCategory, fetchRoster, fetchRosterAll, HONOR_CATS, loadProgress,
  loadProgressCached, MEDAL_CATS, peekProgress, progressToMap, ProgressCancelledError,
  retryFailed, type LoadProgressOpts, type LoadProgressResult, type ProgressData, type RosterData,
} from './api';
export { parseHonorsDetailed, parseMedalsDetailed, parseRoster } from './parse';
export {
  buildBlocks, buildViews, circPct, CIRC_BASE, displayCats, filterAwards, mergeAward,
  pctOf, sortByRarity, sortGroup, stateOf,
} from './model';
