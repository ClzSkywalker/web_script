// 统一日界（2026-12-07 用户拍板）：内部算日与「是否跨天」一律按 Torn 时间 = UTC，
// 日界 00:00 UTC / 北京 08:00；展示时间另按用户配置的 IANA 时区（lib/utils/timezone.ts）。
//
// 历史上 todayKey() 曾是 UTC 18:00 的「公司日」键；现已改为 UTC 00:00 的 Torn 日键。
// 调用方无需改名，但历史快照/缓存的日标签可能与新口径错位（18:00–24:00 UTC 那 6 小时），
// 未做数据迁移——切换前的数据按旧标签只读保留。

/** 通用 Torn 日键 = UTC 自然日（00:00 UTC 切，北京 08:00 切） */
export function tornDayKey(now: Date = new Date()): string {
  return now.toISOString().slice(0, 10);
}

/** Unix 秒 → 通用 Torn 日键 */
export function tornDayKeyOfTs(tsSec: number): string {
  return tornDayKey(new Date(tsSec * 1000));
}

/**
 * 旧公司日键（UTC 18:00 归次日）。仅用于解释历史数据标签，新业务禁止使用。
 * 官方公司日报确在 18:00 TCT 结算，但用户已定：内部算日统一按 Torn 日，不再并行两套口径。
 */
export function companyDayKey(now: Date = new Date()): string {
  const r = new Date(now);
  r.setUTCHours(18, 0, 0, 0);
  if (now >= r) r.setUTCDate(r.getUTCDate() + 1);
  return r.toISOString().slice(0, 10);
}

/** 内部算日的唯一入口。名字保留兼容，语义已统一为 Torn 日（UTC 00:00 切） */
export const todayKey = tornDayKey;
