// NPC Loot 域 · 格式化单测（倒计时 / 已过时长 / 血量 / 本地时区 vs TCT）
import { afterEach, describe, expect, it } from 'vitest';
import {
  fmtLocalClock, fmtLocalClockSecMs, fmtLocalTime, fmtStartTime, fmtStartTimeTct, fmtUtcClock, fmtUtcClockSecMs, fmtUtcTime,
  formatBlockCountdown, formatCountdown, formatElapsed, formatLife, lifePct, lifeTone, routineSlots,
} from '../lib/npc-loot';
import { DEFAULT_DISPLAY_TZ, setDisplayTimezone } from '../lib/utils/timezone';

afterEach(() => { setDisplayTimezone(DEFAULT_DISPLAY_TZ); });

describe('formatCountdown', () => {
  it('Xh MMm SSs / MMm SSs / SSs 与归零钳制', () => {
    expect(formatCountdown(0)).toBe('0s');
    expect(formatCountdown(59)).toBe('59s');
    expect(formatCountdown(60)).toBe('1m 00s');
    expect(formatCountdown(61)).toBe('1m 01s');
    expect(formatCountdown(599)).toBe('9m 59s');
    expect(formatCountdown(600)).toBe('10m 00s');
    expect(formatCountdown(3599)).toBe('59m 59s');
    expect(formatCountdown(3600)).toBe('1h 00m 00s');
    expect(formatCountdown(3661)).toBe('1h 01m 01s');
    expect(formatCountdown(-5)).toBe('0s');
    expect(formatCountdown(Number.NaN)).toBe('0s');
    expect(formatCountdown(1.4)).toBe('1s');
  });
});

describe('formatBlockCountdown', () => {
  it('MM:SS（<1h）/ H:MM:SS', () => {
    expect(formatBlockCountdown(0)).toBe('00:00');
    expect(formatBlockCountdown(59)).toBe('00:59');
    expect(formatBlockCountdown(60)).toBe('01:00');
    expect(formatBlockCountdown(252)).toBe('04:12');
    expect(formatBlockCountdown(3599)).toBe('59:59');
    expect(formatBlockCountdown(3600)).toBe('1:00:00');
    expect(formatBlockCountdown(3725)).toBe('1:02:05');
    expect(formatBlockCountdown(-1)).toBe('00:00');
  });
});

describe('formatElapsed', () => {
  it('Xh MMm / MMm', () => {
    expect(formatElapsed(0)).toBe('0m');
    expect(formatElapsed(60)).toBe('1m');
    expect(formatElapsed(3599)).toBe('59m');
    expect(formatElapsed(3600)).toBe('1h 00m');
    expect(formatElapsed(3660)).toBe('1h 01m');
    expect(formatElapsed(-10)).toBe('0m');
  });
});

describe('formatLife / lifePct / lifeTone', () => {
  it('formatLife：≥1e6 用 m 至多两位去尾零；否则千分位；空值 —', () => {
    expect(formatLife(9_500_000)).toBe('9.5m');
    expect(formatLife(2_000_000)).toBe('2m');
    expect(formatLife(1_300_000)).toBe('1.3m');
    expect(formatLife(1_375_001)).toBe('1.38m');
    expect(formatLife(999_999)).toBe('999,999');
    expect(formatLife(0)).toBe('0');
    expect(formatLife(-5)).toBe('0');
    expect(formatLife(null)).toBe('—');
    expect(formatLife(undefined)).toBe('—');
    expect(formatLife(Number.NaN)).toBe('—');
  });

  it('lifePct 取整与 clamp；max<=0 / 空 → null', () => {
    expect(lifePct(1, 2)).toBe(50);
    expect(lifePct(0, 10)).toBe(0);
    expect(lifePct(10, 10)).toBe(100);
    expect(lifePct(12, 10)).toBe(100);
    expect(lifePct(1_300_000, 2_500_000)).toBe(52);
    expect(lifePct(5, 0)).toBeNull();
    expect(lifePct(null, 10)).toBeNull();
    expect(lifePct(5, null)).toBeNull();
    expect(lifePct(Number.NaN, 10)).toBeNull();
  });

  it('lifeTone 档位边界', () => {
    expect(lifeTone(null)).toBe('zero');
    expect(lifeTone(0)).toBe('zero');
    expect(lifeTone(1)).toBe('low');
    expect(lifeTone(49)).toBe('low');
    expect(lifeTone(50)).toBe('mid');
    expect(lifeTone(89)).toBe('mid');
    expect(lifeTone(90)).toBe('ok');
    expect(lifeTone(100)).toBe('ok');
  });
});

describe('时间展示：本地展示时区 vs TCT（UTC）', () => {
  // 2026-12-27 05:00:00 UTC → 东八区 13:00，跨到 12-28 的例子另测
  const ts = Date.UTC(2026, 11, 27, 5, 0, 0) / 1000;

  it('默认展示时区 Asia/Shanghai：本地带月日、TCT 为 UTC', () => {
    setDisplayTimezone(DEFAULT_DISPLAY_TZ);
    expect(fmtStartTime(ts)).toBe('12-27 13:00');
    expect(fmtStartTimeTct(ts)).toBe('12-27 05:00');
    expect(fmtLocalTime(ts)).toBe('13:00');
    expect(fmtUtcTime(ts)).toBe('05:00');
    expect(fmtLocalClock(ts)).toBe('12-27 13:00');
    expect(fmtUtcClock(ts)).toBe('12-27 05:00');
    expect(fmtLocalClockSecMs(ts * 1000)).toBe('13:00:00');
    expect(fmtUtcClockSecMs(ts * 1000)).toBe('05:00:00');
  });

  it('换展示时区：本地时间文字变，TCT 不变；跨天时开始时间仍带正确日期', () => {
    const late = Date.UTC(2026, 11, 27, 20, 30, 0) / 1000; // 东八区 12-28 04:30；UTC 12-27 20:30
    setDisplayTimezone('Asia/Shanghai');
    expect(fmtStartTime(late)).toBe('12-28 04:30');
    expect(fmtStartTimeTct(late)).toBe('12-27 20:30');
    setDisplayTimezone('America/New_York'); // 12 月 UTC-5
    expect(fmtStartTime(late)).toBe('12-27 15:30');
    expect(fmtLocalTime(late)).toBe('15:30');
    expect(fmtStartTimeTct(late)).toBe('12-27 20:30');
    expect(fmtUtcTime(late)).toBe('20:30');
    setDisplayTimezone('UTC');
    expect(fmtStartTime(late)).toBe('12-27 20:30');
    expect(fmtLocalTime(late)).toBe('20:30');
  });
});

describe('惯例场次的「今天 / 次日」判定（夏令时安全）', () => {
  /** 某时刻在指定时区的本地日历日（YYYY-MM-DD） */
  const ymd = (tsSec: number, zone: string): string =>
    new Intl.DateTimeFormat('en-CA', { timeZone: zone, year: 'numeric', month: '2-digit', day: '2-digit' })
      .format(new Date(tsSec * 1000));

  /** 本地日历的「下一天」 */
  const nextYmd = (tsSec: number, zone: string): string => {
    const p = new Intl.DateTimeFormat('en-CA', { timeZone: zone, year: 'numeric', month: '2-digit', day: '2-digit' })
      .formatToParts(new Date(tsSec * 1000));
    const g = (t: string): number => Number(p.find((x) => x.type === t)?.value ?? 0);
    const d = new Date(Date.UTC(g('year'), g('month') - 1, g('day') + 1));
    return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}-${String(d.getUTCDate()).padStart(2, '0')}`;
  };

  it('标签与真实日历日一致（纽约回拨日 / 上海 / UTC）', () => {
    const moments = [
      Date.UTC(2026, 10, 1, 4, 30) / 1000,  // 纽约回拨日（25 小时）的凌晨
      Date.UTC(2026, 10, 1, 20, 0) / 1000,
      Date.UTC(2026, 2, 8, 6, 30) / 1000,   // 纽约春季跳时（23 小时）
      Date.UTC(2026, 11, 31, 23, 30) / 1000, // 跨年
    ];
    for (const zone of ['America/New_York', 'Asia/Shanghai', 'UTC']) {
      setDisplayTimezone(zone);
      for (const now of moments) {
        const today = ymd(now, zone);
        const tomorrow = nextYmd(now, zone);
        for (const slot of routineSlots(now)) {
          const key = ymd(slot.ts, zone);
          if (slot.dayLabel === 'same') expect(key).toBe(today);
          else if (slot.dayLabel === 'next') expect(key).toBe(tomorrow);
          else expect([today, tomorrow]).not.toContain(key);
        }
      }
    }
  });
});
