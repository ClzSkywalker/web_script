// 训练规划 · 实际锻炼日志按天聚合（纯函数，Node 可测）。
// 数据源 = loghub 已落库的官方只读日志（econ_log 行经 readRange 映射后的结构）；本模块不碰 DB / API。
// 日期口径：统一走 Torn 日（UTC 00:00 切，见 lib/utils/date.ts），与 training_daily 快照逐日对齐。
// 仅统计四种产出属性的 Gym train 日志；Gym train addict 等不出属性的条目不计入。
import { tornDayKey, tornDayKeyOfTs } from '../utils/date';
import { STAT_KEYS, type StatKey } from './gyms';

/** 只需要这几列的结构，避免训练域反向依赖经济域（DDD 域隔离） */
export interface GymLogLike {
  timestamp: number;
  details?: { id?: number; title?: string; category?: string } | null;
  data?: Record<string, unknown> | null;
}

export interface GymDayRow {
  /** Torn 日键，如 2026-12-07 */
  date: string;
  /** 当日训练枪数（一条日志可含多枪，取 data.trains 之和） */
  trains: number;
  energy: number;
  happy: number;
  strength: number;
  defense: number;
  speed: number;
  dexterity: number;
  /** 当日 gym 日志条数（0 = 未练，也可能是日志未采集） */
  logCount: number;
  /** 当日出现过的健身房 id（通常是同一家） */
  gyms: number[];
}

export interface GymDayTotals {
  trains: number;
  energy: number;
  happy: number;
  strength: number;
  defense: number;
  speed: number;
  dexterity: number;
  logCount: number;
}

export interface GymDayView {
  /** 按日期升序，固定 days 行（无记录日补零行） */
  rows: GymDayRow[];
  /** 窗口内合计；日均由视图用 total ÷ days 得出 */
  total: GymDayTotals;
  /** 与窗口一致的 Torn 日键（升序） */
  keys: string[];
  from: number;
  to: number;
}

const TITLE_STAT: Record<string, StatKey> = {
  'Gym train strength': 'strength',
  'Gym train defense': 'defense',
  'Gym train speed': 'speed',
  'Gym train dexterity': 'dexterity',
};

/** 从日志标题取属性；非四种产出训练返回 null */
export function gymStatOf(title: unknown): StatKey | null {
  if (typeof title !== 'string') return null;
  return TITLE_STAT[title] ?? null;
}

/** Unix 秒 → Torn 日键（UTC 00:00 切），与 training_daily 快照一致 */
export function tornDayKeyOf(tsSec: number): string {
  if (!Number.isFinite(tsSec)) return '';
  return tornDayKeyOfTs(tsSec);
}

/** 最近 N 个 Torn 日的日期键（升序，含今天） */
export function dayKeysOf(days: number, now = Date.now()): string[] {
  const n = Math.max(1, Math.min(365, Math.floor(Number(days) || 7)));
  const today = tornDayKey(new Date(now));
  const base = Date.parse(`${today}T00:00:00Z`);
  const out: string[] = [];
  for (let i = n - 1; i >= 0; i--) {
    const d = new Date(base);
    d.setUTCDate(d.getUTCDate() - i);
    out.push(d.toISOString().slice(0, 10));
  }
  return out;
}

/** 本地日志读取窗口：最早 Torn 日的 00:00 UTC 起，到当前时刻（秒，闭区间） */
export function gymLogWindowOf(days: number, now = Date.now()): { from: number; to: number } {
  const keys = dayKeysOf(days, now);
  return {
    from: Math.floor(Date.parse(`${keys[0]}T00:00:00Z`) / 1000),
    to: Math.floor(now / 1000),
  };
}

function num(v: unknown): number {
  const n = Number(v);
  return Number.isFinite(n) ? n : 0;
}

function emptyRow(date: string): GymDayRow {
  return { date, trains: 0, energy: 0, happy: 0, strength: 0, defense: 0, speed: 0, dexterity: 0, logCount: 0, gyms: [] };
}

/** 聚合最近 N 天实际锻炼量；窗口外的日志与无法识别的标题直接忽略 */
export function aggregateGymDays(logs: readonly GymLogLike[], days = 7, now = Date.now()): GymDayView {
  const keys = dayKeysOf(days, now);
  const { from, to } = gymLogWindowOf(days, now);
  const byDate = new Map<string, GymDayRow>();
  for (const k of keys) byDate.set(k, emptyRow(k));

  for (const log of logs) {
    const ts = Number(log?.timestamp);
    if (!Number.isFinite(ts) || ts < from || ts > to) continue;
    const stat = gymStatOf(log?.details?.title);
    if (!stat) continue;
    const key = tornDayKeyOf(ts);
    const row = byDate.get(key);
    if (!row) continue;
    const data = log?.data ?? {};
    row.trains += num(data.trains);
    row.energy += num(data.energy_used);
    row.happy += num(data.happy_used);
    row[stat] += num(data[`${stat}_increased`]);
    row.logCount += 1;
    const gym = num(data.gym);
    if (gym > 0 && !row.gyms.includes(gym)) row.gyms.push(gym);
  }

  const rows = keys.map((k) => byDate.get(k) ?? emptyRow(k));
  const total: GymDayTotals = {
    trains: 0, energy: 0, happy: 0, strength: 0, defense: 0, speed: 0, dexterity: 0, logCount: 0,
  };
  for (const r of rows) {
    for (const s of STAT_KEYS) total[s] += r[s];
    total.trains += r.trains;
    total.energy += r.energy;
    total.happy += r.happy;
    total.logCount += r.logCount;
  }
  return { rows, total, keys, from, to };
}
