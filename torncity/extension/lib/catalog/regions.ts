// 固定信息查询模块 · Torn 国家/地区表（单一真相源，纯函数层：仅常量与查询，零 IO）
//
// 口径：官方 /v2/torn/items value.shops[].country 用的是英文名（如 'Hawaii' / 'United Kingdom'），
// 本表把它映射到展示元数据（中文名 / 国旗 / 标准单程分钟）。主城 Torn 也在表内（flightMinutes = 0）。
//
// 与 lib/recycle/model.ts 的 RECYCLE_COUNTRIES 保持一致：recycle 是「海外」视角（等于本表去掉 Torn）。
// 两表不许漂——tests/deals.country-filter.test.ts 有一条漂移护栏逐项对账（2026-12-19）。
export interface TornRegion {
  /** 内部短码（稳定标识，不随官方名变化） */
  code: string;
  /** 官方 shops[].country / vendor.country 原文 */
  name: string;
  /** 中文展示名 */
  zh: string;
  flag: string;
  /** 标准航班单程分钟；主城 0（无需飞行） */
  flightMinutes: number;
}

/** 全部 12 个回收地（主城 Torn + 11 个海外目的地），顺序按单程分钟升序、主城居首 */
export const TORN_REGIONS: readonly TornRegion[] = [
  { code: 'tor', name: 'Torn', zh: '主城', flag: '🏠', flightMinutes: 0 },
  { code: 'mex', name: 'Mexico', zh: '墨西哥', flag: '🇲🇽', flightMinutes: 24 },
  { code: 'cay', name: 'Cayman Islands', zh: '开曼群岛', flag: '🇰🇾', flightMinutes: 33 },
  { code: 'can', name: 'Canada', zh: '加拿大', flag: '🇨🇦', flightMinutes: 39 },
  { code: 'haw', name: 'Hawaii', zh: '夏威夷', flag: '🌺', flightMinutes: 127 },
  { code: 'uni', name: 'United Kingdom', zh: '英国', flag: '🇬🇧', flightMinutes: 151 },
  { code: 'arg', name: 'Argentina', zh: '阿根廷', flag: '🇦🇷', flightMinutes: 158 },
  { code: 'swi', name: 'Switzerland', zh: '瑞士', flag: '🇨🇭', flightMinutes: 166 },
  { code: 'jap', name: 'Japan', zh: '日本', flag: '🇯🇵', flightMinutes: 213 },
  { code: 'chi', name: 'China', zh: '中国', flag: '🇨🇳', flightMinutes: 229 },
  { code: 'uae', name: 'UAE', zh: '阿联酋', flag: '🇦🇪', flightMinutes: 257 },
  { code: 'sou', name: 'South Africa', zh: '南非', flag: '🇿🇦', flightMinutes: 282 },
];

/** 官方国名 → 地区元数据；UAE 官方有时写全称 United Arab Emirates，别名一并认 */
const REGION_BY_NAME = new Map<string, TornRegion>(
  TORN_REGIONS.flatMap((r) => {
    const aliases = r.name === 'UAE' ? [r.name, 'United Arab Emirates'] : [r.name];
    return aliases.map((n) => [n, r] as const);
  }),
);

/** 主城名（配置 A 未启用国家筛选时的默认基准来源） */
export const HOME_COUNTRY = 'Torn';

export function regionOf(name: string | null | undefined): TornRegion | null {
  if (!name) return null;
  return REGION_BY_NAME.get(name) ?? null;
}

export function isKnownCountry(name: string | null | undefined): boolean {
  return regionOf(name) != null;
}

/** 中文名；未知国家保留原名（不静默丢弃，上游新增国家时仍可见） */
export function regionZh(name: string | null | undefined): string {
  return regionOf(name)?.zh ?? (name || '未知');
}

/** 国旗；未知国家用白旗 */
export function regionFlag(name: string | null | undefined): string {
  return regionOf(name)?.flag ?? '🏳️';
}

/** 单程分钟；未知国家 null（航程折算不可算，不猜） */
export function regionFlightMinutes(name: string | null | undefined): number | null {
  const r = regionOf(name);
  return r ? r.flightMinutes : null;
}
