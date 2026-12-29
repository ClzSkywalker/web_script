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
  /** 经济收益 · 逐物品估值（单价 = max(官方回收价, Value)；6h；无价不落盘） */
  'econ:quote': { ttl: 6 * HOUR, persist: true, maxStale: 7 * DAY, storeIf: (v: { unitPrice: number | null }) => v.unitPrice != null } satisfies CachePolicy<{ unitPrice: number | null }>,

  /** 物品价格池 · 全站回收价 + 官方估值（一次全量 /torn/items；6h；空池不落盘。
   *  逐物品的 econ:itemValue 已被本池子取代退役：全站 1 行缓存 + 1 次请求刷新，失效原子 */
  'items:pricePool': {
    ttl: 6 * HOUR, persist: true, maxStale: 7 * DAY,
    storeIf: (v: { rows?: Record<string, unknown> }) => !!v?.rows && Object.keys(v.rows).length > 0,
  } satisfies CachePolicy<{ rows?: Record<string, unknown> }>,

  /** 我的库存 · 本人库存快照（官方 /v2/user/inventory 分页；5min，持久化便于重开秒出；
   *  空/坏响应不落盘。服务端另有 ~15min 缓存，刷新太勤不会变，UI 注明数据时点） */
  'inventory:me': {
    ttl: 5 * MIN, persist: true, maxStale: HOUR,
    storeIf: (v: { items?: unknown[] }) => Array.isArray(v?.items),
  } satisfies CachePolicy<{ items?: unknown[] }>,

  /** 员工 / 公司数据（页面内 24h；保持既有行为：不跨会话持久化） */
  'employees:companyData': { ttl: CONFIG.TTL_COMPANY_MS } satisfies CachePolicy<unknown>,
  /** 挖人 · 行业实时名录（星级/员工数每小时刷一次；星级每周结算，1h 足够且省请求） */
  'headhunt:roster': { ttl: HOUR, persist: true, maxStale: DAY } satisfies CachePolicy<unknown>,

  /** 挖人 · 单人状态图标（v2 /user/{id}/icons；24h，婚姻/在职/旅行会变所以不设长 TTL） */
  'headhunt:icons': { ttl: DAY, persist: true, maxStale: 7 * DAY } satisfies CachePolicy<unknown>,

  /** 扫货 · bazaar 侧栏卖家档案（v1 profile+personalstats；60s 内存——在线/等级变化快，不落盘） */
  'bazaar:owner': { ttl: MIN } satisfies CachePolicy<unknown>,

  /** 挖人 · 他司员工名单（7d 持久化；人级事实走 headhunt_player 表，不进 cache） */
  'headhunt:employees': { ttl: 7 * DAY, persist: true, maxStale: 30 * DAY } satisfies CachePolicy<unknown>,

  /** 公司详情 · 单公司公开档案（需求 §6.2 / D3：6h 持久化；WS 与名单走 industry_company_staff 的 7 天缓存，不在这里）
   *  他司资料只在 cache 表，天然不进备份；我司命中时同一条策略照样能省掉冷启动的 1 次请求 */
  'company-detail': { ttl: 6 * HOUR, persist: true, maxStale: 7 * DAY } satisfies CachePolicy<unknown>,

  /** 飞花 · 国家表（航程分钟数几乎不变；6h 持久化，重开页面不再占一个闸门时隙） */
  'travel:countries': { ttl: 6 * HOUR, persist: true, maxStale: 7 * DAY } satisfies CachePolicy<unknown>,

  /** 飞花 · Oracle 账号（名字 / premium；10 分钟） */
  'travel:me': { ttl: 10 * MIN, persist: true, maxStale: DAY } satisfies CachePolicy<unknown>,

  /** 飞花 · Oracle 设置（用户默认参数；1h。本地覆盖仍以本地为准，这里只是省掉一次开门请求） */
  'travel:settings': { ttl: HOUR, persist: true, maxStale: 7 * DAY, storeIf: (v: unknown) => !!v } satisfies CachePolicy<unknown>,

  /** 飞花 · 出口排行（卡片独立；60s 新鲜，10 分钟内的旧值可直接上屏） */
  'travel:exports': { ttl: 60_000, persist: true, maxStale: 10 * MIN } satisfies CachePolicy<unknown>,

  /** 飞花 · 商店 + 预测快照（开门即画：15s 新鲜，10 分钟内旧值直接上屏，网络在后台补）
   *  ⚠ 有保质期是因为这是决策依据：超过 10 分钟宁可让用户看到"读取中"，也不拿旧库存冒充现价 */
  'travel:shelf': { ttl: 15_000, persist: true, maxStale: 10 * MIN, storeIf: (v: { shop: { items: unknown[] } }) => !!v?.shop?.items?.length } satisfies CachePolicy<{ shop: { items: unknown[] } }>,

  /** 飞花 · Oracle 请求级短缓存（纯内存，只为省一次请求；按服务端 Cache-Control 口径分三档，lib/travel/api.ts 按路径前缀选档）
   *  过期即不当命中——它不是降级数据源，降级快照是上面的 travel:shelf */
  'travel:shop': { ttl: 5_000 } satisfies CachePolicy<unknown>,
  'travel:forecasts': { ttl: 30_000 } satisfies CachePolicy<unknown>,
  'travel:request': { ttl: 60_000 } satisfies CachePolicy<unknown>,

  /** 训练规划 · perks 增益文案（24h 内存；帮派/教育/公司特技变化很慢）
   *  ⚠ 当前健身房 id 不进缓存：换馆当天就要跟着变（见 fetchGymPerkInfo，2026-12-03 修） */
  'training:perks': { ttl: DAY } satisfies CachePolicy<unknown>,

  /** 总仪表盘 · 实时状态条（bars,cooldowns,status,travel 合并 selection；60s 内存——60s 内重开页面 0 请求）
   *  纯内存不持久化：CD/状态条要的是「打开那一刻」的实时值，旧值没有上屏价值 */
  'overview:live': { ttl: 60_000 } satisfies CachePolicy<unknown>,

  /** 荣誉奖项 · 已解锁清单（id+timestamp，一次 getOrLoad 拉荣誉+奖章两请求；30min 持久化，
   *  保持「新解锁」检测灵敏度。口径见 docs/荣誉奖项/需求文档.md §3.2） */
  'awards:roster': { ttl: 30 * MIN, persist: true, maxStale: 7 * DAY } satisfies CachePolicy<unknown>,

  /** 荣誉奖项 · 逐类别进度合并结果（key = 'honor' | 'medal' 两行；24h 持久化，
   *  手动「刷新进度」走 force 绕过；逐类别失败的类别名单随 value 一并存放，重试只补失败档） */
  'awards:progress': { ttl: DAY, persist: true, maxStale: 7 * DAY } satisfies CachePolicy<unknown>,

  // ── 股票域（docs/股票/技术文档.md §7.1）：行情/六窗口/银行走缓存，个人数据只放内存，日线 24h ──
  /** 股票 · 全市场行情快照（/v2/torn/stocks，35 条；60s 新鲜，1h 内旧值可顶） */
  'stocks:market': { ttl: MIN, persist: true, maxStale: HOUR, storeIf: (v: unknown) => Array.isArray(v) && v.length > 0 } satisfies CachePolicy<unknown>,
  /** 股票 · 单股六窗口 + 1 小时分钟线（key = stockId；按需拉、60s 新鲜） */
  'stocks:stock': { ttl: MIN, persist: true, maxStale: HOUR, storeIf: (v: unknown) => !!v && typeof v === 'object' } satisfies CachePolicy<unknown>,
  /** 股票 · 银行利率（/v2/torn/bank；10 分钟，旧值 6h 兜底） */
  'stocks:bank': { ttl: 10 * MIN, persist: true, maxStale: 6 * HOUR, storeIf: (v: unknown) => Array.isArray(v) && v.length > 0 } satisfies CachePolicy<unknown>,
  /** 股票 · 我的持仓（/v2/user/stocks；只放内存，不入备份，60s 新鲜） */
  'stocks:userStocks': { ttl: MIN, storeIf: (v: unknown) => Array.isArray(v) } satisfies CachePolicy<unknown>,
  /** 股票 · 我的 merits（/v2/user/merits；只放内存，10 分钟） */
  'stocks:userMerits': { ttl: 10 * MIN, storeIf: (v: unknown) => v != null } satisfies CachePolicy<unknown>,
  /** 股票 · 我的钱包/定存（/v2/user/money；只放内存，5 分钟） */
  'stocks:userMoney': { ttl: 5 * MIN, storeIf: (v: unknown) => v != null } satisfies CachePolicy<unknown>,
  /** 股票 · Tornsy 日线（key = 代码；24h 新鲜，7 天内旧值兜底；<30 根不落盘；每天约 35 次请求）
   *  阈值 30 与 lib/stocks/tornsy.ts 的 MIN_DAILY_BARS 对齐：低于 30 根视为坏数据，两边必须同值，
   *  否则「30–99 根的新股」每次都要重拉（既浪费请求又永远存不进缓存）。 */
  'stocks:tornsyD1': { ttl: DAY, persist: true, maxStale: 7 * DAY, storeIf: (v: unknown) => Array.isArray(v) && v.length >= 30 } satisfies CachePolicy<unknown>,
} as const;
