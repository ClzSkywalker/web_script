// 日志公共模块 · 触发策略常量（docs/common/日志公共模块-技术方案.md §4；决策 D1–D4 见 §0）
// 口径约定（写死，勿散落到调用方）：
//  · 「当日」= UTC 自然日 0 点（本地 08:00 起）——需求文档 §2 主口径，不因本模块改变（D3）
//  · 抓取 key = 主 key（须 Full Access 含 user→log；collect.ts 头注释「日志专用 key」过时已修正）
//  · 翻到底才记整段覆盖，截断只记翻过的段——沿用 fetchedSegment 语义
export const LOGHUB_POLICY = {
  /** poke 节流（D2=10min）：10 分钟内开页不重发（settings 键 loghub:pokeAt / loghub:pokePages） */
  POKE_THROTTLE_MS: 10 * 60_000,
  /** 后台闹钟周期（分钟，D1=5）：每轮缺口补采恰好 1–2 页 ≈288 条请求/天；只在浏览器运行时段发生，
   *  关浏览器零请求，下次启动 / 开页由缺口自愈补齐 */
  BG_ALARM_PERIOD_MIN: 5,
  /** poke 日累计页数软上限：覆盖表异常时防开页无限翻页，超限置 status.lastError 提示手动处理。
   *  后台闹钟天然有界（每轮 1–2 页、固定间隔），不共用该预算，避免两个语义互相污染 */
  POKE_MAX_PAGES_PER_DAY: 30,
  /** 新鲜度提示阈值（D4=10min）：now − coveredTo 超过即视为「账本可能断档」，UI 亮提示 */
  STALE_HINT_MS: 10 * 60_000,
} as const;
