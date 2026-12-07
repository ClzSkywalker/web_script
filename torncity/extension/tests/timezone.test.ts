import { afterEach, describe, expect, it } from 'vitest';
import {
  DEFAULT_DISPLAY_TZ, displayOffsetMin, getDisplayTimezone, isValidTimeZone,
  localInputOf, parseLocalInput, setDisplayTimezone,
} from '../lib/utils/timezone';
import { fmtClock, fmtDateTimeAuto, fmtTime } from '../lib/utils/format';
import { companyDayKey, todayKey, tornDayKey, tornDayKeyOfTs } from '../lib/utils/date';
import { tornDayKeyOf } from '../lib/training';

afterEach(() => setDisplayTimezone(DEFAULT_DISPLAY_TZ));

const TS = Date.UTC(2026, 11, 4, 6, 15) / 1000; // 2026-12-04 06:15 UTC

describe('展示时区配置', () => {
  it('默认值是北京时间，非法时区回退默认', () => {
    expect(getDisplayTimezone()).toBe(DEFAULT_DISPLAY_TZ);
    expect(setDisplayTimezone('Not/AZone')).toBe(false);
    expect(getDisplayTimezone()).toBe(DEFAULT_DISPLAY_TZ);
    expect(isValidTimeZone('Asia/Shanghai')).toBe(true);
    expect(isValidTimeZone(null)).toBe(false);
  });

  it('换时区只改时间文字，不改时间戳本身', () => {
    setDisplayTimezone('Asia/Shanghai');
    expect(fmtClock(TS)).toBe('12-04 14:15');
    setDisplayTimezone('UTC');
    expect(fmtClock(TS)).toBe('12-04 06:15');
    setDisplayTimezone('America/New_York');
    expect(fmtClock(TS)).toBe('12-04 01:15');
    expect(fmtTime(TS)).toBe('01:15');
    expect(fmtDateTimeAuto(TS * 1000)).toBe('2026-12-04 01:15');
  });

  it('夏令时按时刻算偏移，不是写死一个数字', () => {
    setDisplayTimezone('America/New_York');
    const winter = Date.UTC(2026, 0, 15, 12, 0) / 1000;
    const summer = Date.UTC(2026, 6, 15, 12, 0) / 1000;
    expect(displayOffsetMin(winter)).toBe(-300);
    expect(displayOffsetMin(summer)).toBe(-240);
    expect(fmtClock(winter)).toBe('01-15 07:00');
    expect(fmtClock(summer)).toBe('07-15 08:00');
  });

  it('datetime-local 按展示时区读写，不用浏览器本地时区', () => {
    setDisplayTimezone('Asia/Shanghai');
    const ms = Date.UTC(2026, 11, 4, 6, 15);
    expect(localInputOf(ms)).toBe('2026-12-04T14:15');
    expect(parseLocalInput('2026-12-04T14:15')).toBe(ms);
    setDisplayTimezone('UTC');
    expect(localInputOf(ms)).toBe('2026-12-04T06:15');
    expect(parseLocalInput('2026-12-04T06:15')).toBe(ms);
    expect(parseLocalInput('乱写')).toBeNull();
  });
});

describe('两套日界与展示时区互不干涉', () => {
  it('通用 Torn 日 = UTC 自然日，00:00 UTC 切，不随展示时区变化', () => {
    const before = Date.UTC(2026, 11, 4, 23, 59);
    const after = Date.UTC(2026, 11, 5, 0, 1);
    setDisplayTimezone('Asia/Shanghai');
    expect(tornDayKey(new Date(before))).toBe('2026-12-04');
    expect(tornDayKey(new Date(after))).toBe('2026-12-05');
    setDisplayTimezone('America/Los_Angeles');
    expect(tornDayKey(new Date(before))).toBe('2026-12-04');
    expect(tornDayKey(new Date(after))).toBe('2026-12-05');
    expect(tornDayKeyOfTs(after / 1000)).toBe('2026-12-05');
  });

  it('todayKey 已统一为 Torn 日；companyDayKey 只保留解释历史标签', () => {
    const before = Date.UTC(2026, 11, 4, 17, 30);
    const after = Date.UTC(2026, 11, 4, 18, 30);
    expect(todayKey(new Date(before))).toBe('2026-12-04');
    expect(todayKey(new Date(after))).toBe('2026-12-04');   // 18:00 UTC 不再切日
    expect(companyDayKey(new Date(after))).toBe('2026-12-05'); // 旧公司日标签
    expect(tornDayKeyOf(after / 1000)).toBe('2026-12-04'); // gymLog 也跟 Torn 日
  });

  it('18:00–24:00 UTC 的日志：通用 Torn 日与公司日归属不同，展示时区不影响两者', () => {
    const tsSec = Date.UTC(2026, 11, 4, 19, 0) / 1000;
    setDisplayTimezone('Asia/Shanghai');
    expect(fmtClock(tsSec)).toBe('12-05 03:00');
    setDisplayTimezone('UTC');
    expect(fmtClock(tsSec)).toBe('12-04 19:00');
    expect(tornDayKeyOfTs(tsSec)).toBe('2026-12-04');   // 通用 Torn 日仍是 12-04
    expect(companyDayKey(new Date(tsSec * 1000))).toBe('2026-12-05'); // 公司日已归 12-05
  });
});
