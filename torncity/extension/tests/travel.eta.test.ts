import { describe, expect, it } from 'vitest';
import { parseTravelEta } from '../lib/travel';

const NOW = 1_700_000_000_000;
const NOW_SEC = NOW / 1000;

describe('飞花 · 自查航班 ETA（parseTravelEta）', () => {
  it('在飞：优先用 timestamp 作落地时刻，time_left>0 且在未来 → flying', () => {
    const eta = parseTravelEta(
      { destination: 'Mexico', timestamp: NOW_SEC + 600, time_left: 600, departed: NOW_SEC - 600 },
      { now: NOW },
    );
    expect(eta.destination).toBe('Mexico');
    expect(eta.arrivalMs).toBe((NOW_SEC + 600) * 1000);
    expect(eta.timeLeftSec).toBe(600);
    expect(eta.flying).toBe(true);
  });

  it('没有 timestamp 时用 server_time + time_left 兜底', () => {
    const eta = parseTravelEta({ destination: 'Japan', time_left: 300 }, { serverTimeSec: NOW_SEC, now: NOW });
    expect(eta.arrivalMs).toBe((NOW_SEC + 300) * 1000);
    expect(eta.flying).toBe(true);
  });

  it('v2 arrival_at 字段也能用', () => {
    const eta = parseTravelEta({ destination: 'United Kingdom', arrival_at: NOW_SEC + 120, time_left: 120 }, { now: NOW });
    expect(eta.arrivalMs).toBe((NOW_SEC + 120) * 1000);
  });

  it('已落地海外（Abroad，time_left=0）不算在飞', () => {
    const eta = parseTravelEta({ destination: 'Mexico', time_left: 0, timestamp: NOW_SEC - 100 }, { now: NOW });
    expect(eta.flying).toBe(false);
  });

  it('目的地为 Torn（不在飞）不算在飞', () => {
    const eta = parseTravelEta({ destination: 'Torn', time_left: 0 }, { now: NOW });
    expect(eta.flying).toBe(false);
  });

  it('空数据安全返回', () => {
    const eta = parseTravelEta(null, { now: NOW });
    expect(eta).toEqual({ destination: null, arrivalMs: null, timeLeftSec: null, departedSec: null, flying: false });
  });
});
