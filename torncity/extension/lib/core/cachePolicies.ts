// 缓存策略注册表 —— 全项目所有缓存的 TTL / 持久化 / 降级规则只在这里声明
// （唯一清单：新增缓存先加这里，再在业务模块 defineCache(ns, CACHE_POLICIES[ns])；
//  禁止在业务代码里散写 TTL，也禁止"按 key 名猜 TTL"——那是旧 AppCache 的坑）
// 规范：docs/common/公共缓存模块.md
import { CONFIG } from './config';
import type { CachePolicy } from './cache';

const MIN = 60 * 1000;
const HOUR = 60 * MIN;
const DAY = 24 * HOUR;

export const CACHE_POLICIES = {
  /** 市场最低挂单价（训练规划 / 经济收益共用；1h，持久化便于重开页面秒出） */
  'prices:item': { ttl: CONFIG.PRICES_TTL_MS, persist: true, maxStale: 7 * DAY } satisfies CachePolicy<number>,
  'prices:points': { ttl: CONFIG.PRICES_TTL_MS, persist: true, maxStale: 7 * DAY } satisfies CachePolicy<number>,

  /** 经济收益 · 点数单价（数量 ≥10 挂单的中位数；1h） */
  'econ:pointsPrice': { ttl: HOUR, persist: true, maxStale: 7 * DAY } satisfies CachePolicy<number>,
  /** 经济收益 · 物品官方估值 Value（会天天变；6h；取不到价不落盘） */
  'econ:itemValue': { ttl: 6 * HOUR, persist: true, maxStale: 7 * DAY, storeIf: (v: number) => Number.isFinite(v) && v > 0 } satisfies CachePolicy<number>,
  /** 经济收益 · 逐物品估值（单价 = max(官方回收价, Value)；6h；无价不落盘） */
  'econ:quote': { ttl: 6 * HOUR, persist: true, maxStale: 7 * DAY, storeIf: (v: { unitPrice: number | null }) => v.unitPrice != null } satisfies CachePolicy<{ unitPrice: number | null }>,

  /** 员工 / 公司数据（页面内 24h；保持既有行为：不跨会话持久化） */
  'employees:companyData': { ttl: CONFIG.TTL_COMPANY_MS } satisfies CachePolicy<unknown>,
  /** 挖人 · 行业实时名录（星级/员工数每小时刷一次；星级每周结算，1h 足够且省请求） */
  'headhunt:roster': { ttl: HOUR, persist: true, maxStale: DAY } satisfies CachePolicy<unknown>,

  /** 挖人 · 单人状态图标（v2 /user/{id}/icons；24h，婚姻/在职/旅行会变所以不设长 TTL） */
  'headhunt:icons': { ttl: DAY, persist: true, maxStale: 7 * DAY } satisfies CachePolicy<unknown>,

  /** 挖人 · 他司员工名单（7d 持久化；人级事实走 headhunt_player 表，不进 cache） */
  'headhunt:employees': { ttl: 7 * DAY, persist: true, maxStale: 30 * DAY } satisfies CachePolicy<unknown>,

  /** 训练规划 · perks 增益文案（24h 内存；帮派/教育/公司特技变化很慢）
   *  ⚠ 当前健身房 id 不进缓存：换馆当天就要跟着变（见 fetchGymPerkInfo，2026-12-03 修） */
  'training:perks': { ttl: DAY } satisfies CachePolicy<unknown>,
} as const;
