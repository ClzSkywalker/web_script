// 飞行状态推导纯函数（views/overview/travelStatus.ts）：状态栏与飞花净利卡共用，补单测锁口径（2026-12-30 检视 🟠）
import { describe, expect, it } from 'vitest';
import { travelStatus } from '../views/overview/travelStatus';
import { fmtCountdown } from '../lib/utils/format';
import type { LiveState } from '../lib/stores/overview';

const DEP = 1_700_000_000;
const ARR = DEP + 600;   // 10 分钟航程

function live(over: Partial<LiveState> = {}): LiveState {
  return {
    at: DEP * 1000, state: 'Traveling', stateUntilSec: null, color: null, description: null,
    travel: { destination: 'Mexico', timeLeftSec: 600, arrivalSec: ARR, departedSec: DEP },
    cds: { medical: 0, drug: 0, booster: 0 },
    bars: { energy: { cur: 0, max: 100, fullSec: 0 }, nerve: { cur: 0, max: 10, fullSec: 0 }, happy: { cur: 0, max: 100, fullSec: 0 } },
    serverTimeSec: DEP,
    ...over,
  };
}

describe('travelStatus', () => {
  it('不在飞 / 无 live → null', () => {
    expect(travelStatus(null, DEP * 1000)).toBeNull();
    expect(travelStatus(live({ state: 'Abroad' }), DEP * 1000)).toBeNull();
    expect(travelStatus(live({ travel: null }), DEP * 1000)).toBeNull();
  });

  it('正常在飞：目的地、剩余倒计时与进度百分比', () => {
    const start = travelStatus(live(), DEP * 1000);
    expect(start?.destination).toBe('Mexico');
    expect(start?.remainText).toBe('10:00');
    expect(start?.pct).toBe(2);                         // 进度下限 2%（刚开始）
    const mid = travelStatus(live(), (DEP + 300) * 1000);
    expect(mid?.remainText).toBe('5:00');
    expect(mid?.pct).toBe(50);                          // 过半
    const end = travelStatus(live(), ARR * 1000);
    expect(end?.remainText).toBe('0:00');
    expect(end?.pct).toBe(100);
    expect(end?.arrivalClock).toMatch(/\d{1,2}:\d{2}/);
  });

  it('到达时刻缺失：用 timeLeftSec 兜底（无出发时刻 → 进度 null，只显倒计时）', () => {
    const l = live({ travel: { destination: 'Japan', timeLeftSec: 90, arrivalSec: null, departedSec: null } });
    const s = travelStatus(l, DEP * 1000);
    expect(s?.destination).toBe('Japan');
    expect(s?.remainText).toBe('1:30');
    expect(s?.pct).toBeNull();
  });

  it('只有 departure 没有到达时刻时退化为 null（不凭空造倒计时）', () => {
    const l = live({ travel: { destination: 'Japan', timeLeftSec: null, arrivalSec: null, departedSec: DEP } });
    expect(travelStatus(l, DEP * 1000)).toBeNull();
  });
});

describe('fmtCountdown（状态栏与飞行推导共用）', () => {
  it('≥1h → h:mm:ss；<1h → m:ss；负数钳 0', () => {
    expect(fmtCountdown(0)).toBe('0:00');
    expect(fmtCountdown(-5)).toBe('0:00');
    expect(fmtCountdown(59)).toBe('0:59');
    expect(fmtCountdown(90)).toBe('1:30');
    expect(fmtCountdown(600)).toBe('10:00');
    expect(fmtCountdown(3661)).toBe('1:01:01');
    expect(fmtCountdown(36000)).toBe('10:00:00');
  });
});
