// faction-war 域已发布接口（DDD Published Language）
// 域外一律从 '<path>/lib/faction-war' 导入（eslint 禁域外深路径 import），域内文件怎么拆、怎么改名都不影响调用方；
// 新增对外能力只在这里补一行。

export { COLS, TIPS } from './columns';
export { resolveFFKey, storageGetFFKey, storageSetFFKey } from './ffKey';
export { FF_ORIGIN_PATTERN, ensureFfPermission } from './ffPermission';
export { buildStatsUrl, checkFFKey, chunkIds, parseCheckKey, parseStatsResponse, scanFactionStats, toMs } from './ffscouter';
export type { FfKeyInfo } from './ffscouter';
export { fetchFactionBoard, mergeStats, normalizeMember, normalizeMembers, parseBasic, statsFromSnapshot } from './members';
export { buildCsvRows, defaultOrder, filterMembers, hospRemainingSec, regionDistribution, regionGroups, regionSummaryText, sortMembers } from './rows';
export type { RegionGroup, RegionSummary } from './rows';
export { clearSnapshot, listSnapshots, loadSnapshot, saveSnapshot } from './storage';
export { DEFAULT_FILTERS, LOCATION_LABEL, LOCATION_OPTIONS, makeDefaultFilters } from './types';
export { REGIONS, REGION_LABEL, REGION_UNKNOWN, regionKey, regionName, regionOf, regionOfRow, statusText } from './region';
export type { Region, RegionFilter } from './region';
export type { FactionMemberRow, FactionSnapshot, Location, OnlineState, SortKey, TargetsFilters } from './types';
