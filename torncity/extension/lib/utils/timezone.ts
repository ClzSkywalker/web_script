// 展示时区内核：IANA 时区名 + 逐时刻偏移计算（Node 可测，无 DOM / 存储 / 网络）
//
// 两条时间语义必须分开，勿混：
//   1. 归属日（数据属于哪一天）：由业务口径决定，Torn 日 = UTC 00:00 归次日（北京 08:00，见 lib/utils/date.ts）。
//      UTC 18:00 是公司日 / 日报结算的调度时刻，不是日界。
//      本文件**不参与**归属日计算，改时区不得移动任何日键 / 日窗口。
//   2. 展示时间（界面看到几点）：Unix 秒是绝对时刻，按本文件当前的 IANA 时区换算后显示。
//
// 用 IANA 名（Asia/Shanghai）而不是固定偏移（480）：夏令时地区的偏移随时刻变化，
// 固定偏移会把伦敦/纽约的日志显示成错小时。偏移量按「每一个时刻」现算，不缓存成全局常量。

/** settings 表里的展示时区键（配置同步登记表见 lib/core/configSync/model.ts） */
export const DISPLAY_TZ_KEY = 'displayTimezone';
/** 默认展示时区：北京时间 */
export const DEFAULT_DISPLAY_TZ = 'Asia/Shanghai';

let currentZone = DEFAULT_DISPLAY_TZ;

/** 当前展示时区（IANA 名） */
export function getDisplayTimezone(): string {
  return currentZone;
}

/** 时区名是否可用。Intl 不认识的名字一律拒绝，避免把非法值写进 settings 后满屏 '—' */
export function isValidTimeZone(zone: unknown): zone is string {
  if (typeof zone !== 'string' || !zone.trim()) return false;
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: zone });
    return true;
  } catch {
    return false;
  }
}

/** 设置展示时区；非法值回退默认并返回 false。调用方负责持久化，本函数只改内存态 */
export function setDisplayTimezone(zone: unknown): boolean {
  if (!isValidTimeZone(zone)) {
    currentZone = DEFAULT_DISPLAY_TZ;
    return false;
  }
  currentZone = zone.trim();
  return true;
}

/** 重置为默认时区（清本地数据时用） */
export function resetDisplayTimezone(): void {
  currentZone = DEFAULT_DISPLAY_TZ;
}

interface ZoneParts {
  year: number;
  month: number;
  day: number;
  hour: number;
  minute: number;
  second: number;
}

const formatterCache = new Map<string, Intl.DateTimeFormat>();

function formatterOf(zone: string): Intl.DateTimeFormat {
  let f = formatterCache.get(zone);
  if (!f) {
    f = new Intl.DateTimeFormat('en-US', {
      timeZone: zone,
      year: 'numeric', month: '2-digit', day: '2-digit',
      hour: '2-digit', minute: '2-digit', second: '2-digit',
      hourCycle: 'h23',
    });
    formatterCache.set(zone, f);
  }
  return f;
}

/** Unix 秒 → 指定时区的墙上时间各字段（h23：午夜是 00，不是 24） */
export function zonedParts(tsSec: number, zone: string = currentZone): ZoneParts {
  const parts = formatterOf(zone).formatToParts(new Date(Number(tsSec) * 1000));
  const get = (type: Intl.DateTimeFormatPartTypes): number => Number(parts.find((p) => p.type === type)?.value ?? 0);
  return {
    year: get('year'), month: get('month'), day: get('day'),
    hour: get('hour') % 24, minute: get('minute'), second: get('second'),
  };
}

/** 某时刻在展示时区相对 UTC 的偏移（分钟），随时区与夏令时变化 */
export function displayOffsetMin(tsSec: number, zone: string = currentZone): number {
  const p = zonedParts(tsSec, zone);
  const wallMs = Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second);
  return Math.round((wallMs - Math.floor(Number(tsSec)) * 1000) / 60_000);
}

/** 毫秒时间戳 → datetime-local 输入值（`YYYY-MM-DDTHH:mm`，按展示时区） */
export function localInputOf(ms: number, zone: string = currentZone): string {
  const p = zonedParts(Math.floor(Number(ms) / 1000), zone);
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${p.year}-${pad(p.month)}-${pad(p.day)}T${pad(p.hour)}:${pad(p.minute)}`;
}

/**
 * datetime-local 输入值 → Unix 毫秒。输入框里的「HH:mm」按展示时区解释，不是浏览器本地时区。
 * DST 切换瞬间先用墙上时间试算偏移，再用得到的绝对时刻复算一次校正（最多两轮）。
 */
export function parseLocalInput(value: string, zone: string = currentZone): number | null {
  const m = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})/.exec(value || '');
  if (!m) return null;
  const naive = Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]), Number(m[4]), Number(m[5]));
  if (!Number.isFinite(naive)) return null;
  const first = displayOffsetMin(Math.floor(naive / 1000), zone) * 60_000;
  let ms = naive - first;
  const second = displayOffsetMin(Math.floor(ms / 1000), zone) * 60_000;
  if (second !== first) ms = naive - second;
  return ms;
}
