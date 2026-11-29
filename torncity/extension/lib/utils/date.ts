/** Torn 公司日归属的日期键：UTC 18:00 结算，之后算下一天（快照/xan 缓存共用） */
export function todayKey(now: Date = new Date()): string {
  const r = new Date(now);
  r.setUTCHours(18, 0, 0, 0);
  if (now >= r) r.setUTCDate(r.getUTCDate() + 1);
  return r.toISOString().slice(0, 10);
}
