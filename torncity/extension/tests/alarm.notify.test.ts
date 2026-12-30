// 提醒闹钟 · 通知 id 编解码（alarm:<业务id>:<fireAt>；业务 id 本身可含冒号）
import { describe, expect, it } from 'vitest';
import { alarmNotificationId, parseAlarmNotificationId } from '../lib/core/alarm/notify';

describe('alarm notify id 编解码', () => {
  it('id = alarm:<业务id>:<fireAt>；业务 id 可含冒号（取最后一个冒号切分）', () => {
    const id = alarmNotificationId({ id: 'travel:arrive', fireAt: 1_700_000_000_000 });
    expect(id).toBe('alarm:travel:arrive:1700000000000');
    expect(parseAlarmNotificationId(id)).toEqual({ businessId: 'travel:arrive', fireAt: 1_700_000_000_000 });
    const testId = alarmNotificationId({ id: 'test:preview', fireAt: 123 });
    expect(parseAlarmNotificationId(testId)).toEqual({ businessId: 'test:preview', fireAt: 123 });
  });

  it('非法 id → null（非 alarm 前缀 / 缺 fireAt / 空业务 id / 非数字）', () => {
    expect(parseAlarmNotificationId('other:x:1')).toBeNull();
    expect(parseAlarmNotificationId('alarm:')).toBeNull();
    expect(parseAlarmNotificationId('alarm:abc')).toBeNull();
    expect(parseAlarmNotificationId('alarm::123')).toBeNull();
    expect(parseAlarmNotificationId('alarm:travel:abc')).toBeNull();
  });
});
