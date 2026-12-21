// 地区解析 —— 实现在公共层 lib/utils/regions.ts（悬赏看板与帮派战看板共用，域间禁止互相 import）。
// 本文件只做「域内对外入口」的再导出，保持既有导入路径与语义不变。
export {
  REGIONS, REGION_LABEL, REGION_UNKNOWN, regionKey, regionName, regionOf, statusText, travelOrigin,
} from '../utils/regions';
export type { Region, RegionFilter } from '../utils/regions';

import { regionOf, statusText } from '../utils/regions';
import type { Region } from '../utils/regions';

/** 看板行的地区（statusDesc / details 名册里本来就有，不落盘，过滤与悬停时现算） */
export function regionOfRow(r: { state: string; statusDesc: string; details: string }): Region | null {
  return regionOf(r.state, statusText(r.statusDesc, r.details));
}
