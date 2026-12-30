import { describe, expect, it } from 'vitest';
import {
  DEFAULT_LEAD_SECONDS, DEFAULT_VOLUME, MERGE_MAX_ALARMS, MIN_SCHEDULE_DELAY_MS, READY_DRIFT_TOLERANCE_MS, TEST_ALARM_ID,
  buildLiveSnapshot, clampAutoStopSec, clampLeadSeconds, clampVolume, computedTriggerAt, isSameFlight, mergeAlarmText, readyAction, scheduleWhen, shouldSkipReschedule, testAlarmRecord,
  type AlarmRecord, type AlarmSpec,
} from '../lib/core/alarm/model';

const FIRE = 1_700_000_000_000;

function spec(over: Partial<AlarmSpec> = {}): AlarmSpec {
  return { id: 'travel:arrive', fireAt: FIRE, title: 't', message: 'm', ...over };
}
function record(over: Partial<AlarmRecord> = {}): AlarmRecord {
  return { ...spec(), triggerAt: FIRE - DEFAULT_LEAD_SECONDS * 1000, createdAt: 0, ...over };
}

describe('提醒闹钟 · 纯函数 model', () => {
  it('默认提前 30s 计算 triggerAt', () => {
    expect(computedTriggerAt(FIRE)).toBe(FIRE - 30_000);
    expect(computedTriggerAt(FIRE, 60)).toBe(FIRE - 60_000);
  });

  it('clampLeadSeconds：负数/非数字回落默认，上限 3600', () => {
    expect(clampLeadSeconds(-5)).toBe(DEFAULT_LEAD_SECONDS);
    expect(clampLeadSeconds('abc')).toBe(DEFAULT_LEAD_SECONDS);
    expect(clampLeadSeconds(0)).toBe(0);
    expect(clampLeadSeconds(99999)).toBe(3600);
  });

  it('clampAutoStopSec：负数/非数字回落默认，允许 0（只手动停）', () => {
    expect(clampAutoStopSec(-1)).toBe(60);
    expect(clampAutoStopSec('x')).toBe(60);
    expect(clampAutoStopSec(0)).toBe(0);
  });

  it('scheduleWhen：正常按 triggerAt；已进入提醒窗口则夹到 now+最小间隔', () => {
    const now = FIRE - 3_600_000;
    expect(scheduleWhen(FIRE, 30, now)).toBe(FIRE - 30_000);
    const lateNow = FIRE - 10_000;
    expect(scheduleWhen(FIRE, 30, lateNow)).toBe(lateNow + MIN_SCHEDULE_DELAY_MS);
  });

  it('isSameFlight / shouldSkipReschedule：同航班已提醒才跳过重排', () => {
    expect(isSameFlight(record(), spec())).toBe(true);
    expect(isSameFlight(record({ fireAt: FIRE + 1 }), spec())).toBe(false);
    expect(shouldSkipReschedule(record({ firedAt: 123 }), spec())).toBe(true);
    expect(shouldSkipReschedule(record(), spec())).toBe(false);
    expect(shouldSkipReschedule(record({ fireAt: FIRE + 1, firedAt: 123 }), spec())).toBe(false);
    expect(shouldSkipReschedule(null, spec())).toBe(false);
  });

  it('testAlarmRecord：文案标「测试」+ 自动停秒数，id/onClick/按钮固定，声音透传设置', () => {
    const r = testAlarmRecord({ soundEnabled: true, autoStopSec: 60, now: 1_000 });
    expect(r.id).toBe(TEST_ALARM_ID);
    expect(r.title).toContain('测试');
    expect(r.message).toContain('60 秒后自动停');
    expect(r.sound).toEqual({ enabled: true, loop: true, autoStopSec: 60, volume: 0.9, file: undefined });
    expect(r.onClick).toBe('none');           // 测试通知点卡片不跳页
    expect(r.showStopButton).toBe(true);      // 带「停止闹钟」按钮
    expect(r.fireAt).toBe(1_000);
    expect(r.leadSeconds).toBe(0);            // 立即触发，无提前量
  });

  it('testAlarmRecord：自动停 0（只手动停）→ 文案变化；关响铃 → sound.enabled false 透传（fireAlarm 不响）', () => {
    const manual = testAlarmRecord({ soundEnabled: true, autoStopSec: 0, now: 2_000 });
    expect(manual.message).toContain('需手动停止');
    expect(manual.message).not.toContain('自动停');
    const muted = testAlarmRecord({ soundEnabled: false, autoStopSec: 60, now: 3_000 });
    expect(muted.sound?.enabled).toBe(false);
    expect(muted.message).toContain('测试');  // 关铃仍是完整通知预演
  });

  it('readyAction：未就绪同轮 skip（保 firedAt），漂移大或新轮 reschedule', () => {
    const T = 1_796_350_000_000;
    const existing = record({ fireAt: T, triggerAt: T });
    // 同轮：fireAt 漂移几秒（官方值随扫描递减的常规漂移）→ 不动，保 firedAt 防重复响
    expect(readyAction(existing, T + 5_000, false)).toBe('skip');
    expect(readyAction(record({ fireAt: T, triggerAt: T, firedAt: 123 }), T + 30_000, false)).toBe('skip');
    // 漂移超容忍（速率变化）→ 重排
    expect(readyAction(existing, T + READY_DRIFT_TOLERANCE_MS + 1, false)).toBe('reschedule');
    // 无记录（首次开启）→ 排程
    expect(readyAction(null, T, false)).toBe('reschedule');
  });

  it('readyAction：就绪未响 fire-now（含排了闹钟没到点但已就绪的提前响），首次观测 seed 不响，本轮已响 skip', () => {
    const T = 1_796_350_000_000;
    // 已排闹钟（firedAt 无）但状态已就绪 → 立即响
    expect(readyAction(record({ fireAt: T + 60_000, triggerAt: T }), T, true)).toBe('fire-now');
    // 无记录就绪（首次观测，如刚开启提醒时 CD 已好）→ 只写基线不响（seed），避免全员立刻 fire
    expect(readyAction(null, T, true)).toBe('seed');
    // 本轮已响过 → skip（防一分钟一响）
    expect(readyAction(record({ fireAt: T, triggerAt: T, firedAt: 1 }), T, true)).toBe('skip');
  });

  it('clampVolume：非法回落默认，范围 0–1，一位小数', () => {
    expect(clampVolume('x')).toBe(DEFAULT_VOLUME);
    expect(clampVolume(-0.5)).toBe(0);
    expect(clampVolume(1.7)).toBe(1);
    expect(clampVolume(0.333)).toBe(0.3);
  });

  it('mergeAlarmText：首条改列表项 + 新条追加 + 标题计数', () => {
    const m1 = mergeAlarmText('💊 药品冷却已好', '药品 CD 结束', 1, '⚡ 能量已回满', '能量满了');
    expect(m1.title).toContain('2 个提醒');
    expect(m1.message).toBe('· 药品 CD 结束\n· ⚡ 能量已回满 能量满了');
    const m2 = mergeAlarmText(m1.title, m1.message, 2, '🧠 神经已回满', '神经满了');
    expect(m2.title).toContain('3 个提醒');
    expect(m2.message.split('\n')).toHaveLength(3);
  });

  it('mergeAlarmText：达到合并上限后不再追加正文行，标题计数封顶', () => {
    const full = Array.from({ length: MERGE_MAX_ALARMS }, (_, i) => `· item ${i}`).join('\n');
    const m = mergeAlarmText('t', full, MERGE_MAX_ALARMS, 'x', 'y');
    expect(m.title).toContain(`${MERGE_MAX_ALARMS} 个提醒`);
    expect(m.message.split('\n')).toHaveLength(MERGE_MAX_ALARMS);
  });

  it('buildLiveSnapshot：本轮扫到的域覆盖、没扫的域保留上一份', () => {
    const prev = buildLiveSnapshot({
      prev: null, now: 1_000, serverTimeSec: 1,
      travel: { destination: 'mex', method: 'Airstrip', arrivalAt: 60_000, timeLeft: 59 },
      cds: { medical: 0, drug: 300, booster: 0 },
      bars: { energy: { cur: 50, max: 100, fullSec: 120 }, nerve: { cur: 0, max: 10, fullSec: 0 }, happy: { cur: 0, max: 0, fullSec: 0 } },
    });
    // 下一轮只扫了 cooldowns：travel / bars 保留，cds 更新，fetchedAt 前移
    const next = buildLiveSnapshot({ prev, now: 61_000, serverTimeSec: 61, cds: { medical: 0, drug: 240, booster: 0 } });
    expect(next.travel?.destination).toBe('mex');
    expect(next.bars?.energy.cur).toBe(50);
    expect(next.cds?.drug).toBe(240);
    expect(next.fetchedAt).toBe(61_000);
    // 扫到「不在飞」→ travel 显式清空（不能拿上一次的飞行冒充现在）
    const landed = buildLiveSnapshot({ prev: next, now: 62_000, serverTimeSec: 62, travel: null });
    expect(landed.travel).toBeNull();
    // 空表起点：没扫任何域也不炸，缺域保持 null（不写零值冒充——0 会被显示成「就绪 / 已满」）
    const empty = buildLiveSnapshot({ prev: null, now: 63_000, serverTimeSec: 63 });
    expect(empty.travel).toBeNull();
    expect(empty.cds).toBeNull();
    expect(empty.bars).toBeNull();
    // 只扫 travel 后再扫 cooldowns：cds 从 null 变有值，bars 仍 null（没扫过的域不写零值）
    const onlyTravel = buildLiveSnapshot({ prev: null, now: 64_000, serverTimeSec: 64, travel: null });
    expect(onlyTravel.cds).toBeNull();
    expect(onlyTravel.bars).toBeNull();
    const withCds = buildLiveSnapshot({ prev: onlyTravel, now: 65_000, serverTimeSec: 65, cds: { medical: 0, drug: 10, booster: 0 } });
    expect(withCds.cds?.drug).toBe(10);
    expect(withCds.bars).toBeNull();
  });
});
