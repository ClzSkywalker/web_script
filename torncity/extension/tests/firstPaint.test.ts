// 首屏快照 · 单测（方案 docs/总仪表盘/首屏快照-技术方案.md §8）
// 重点不是「能存能读」，而是**所有失败路径都必须降级成 null 而不是抛**——
// 快照是纯优化，任何异常都不能影响页面启动。
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  clearSnapshot, isLivePrefillable, LIVE_MAX_AGE_MS, readSnapshot, reconcilePrefillLive, writeSnapshot,
} from '../lib/app/firstPaint';
import type { OverviewLocal } from '../lib/app/overview';
import type { LiveState } from '../lib/stores/overview';

const NOW = 1_770_000_000_000;
const DAY = 24 * 3600 * 1000;

/** 最小 localStorage 实现（node 环境没有真货） */
function memStorage(): Storage {
  const m = new Map<string, string>();
  return {
    get length() { return m.size; },
    clear: () => m.clear(),
    getItem: (k: string) => m.get(k) ?? null,
    key: (i: number) => [...m.keys()][i] ?? null,
    removeItem: (k: string) => { m.delete(k); },
    setItem: (k: string, v: string) => { m.set(k, String(v)); },
  };
}

const localSample = {
  flyProfit: 1234, trips: 3, busts: 7,
  drugs: { xan: 2, ext: 1, total: 3 },
  income: { net: 500, cashIn: 900, cashOut: 400, coveredAt: 1_769_999_000 },
  // 必须带齐视图解引用的嵌套对象：readSnapshot 的结构探测会拒绝缺字段的快照
  //（防 v0.16.10 的 refills 结构漂移渲染 NaN，夹具也要反映真实结构）
  refills: { energy: { count: 1, points: 30 }, nerve: { count: 2, points: 20 } },
  crime: { cashNet: 100, itemValue: 0, total: 100, nerve: 4 },
  nerve: { crime: 4, bust: 0, total: 4 },
} as unknown as OverviewLocal;

const liveSample = {
  at: NOW - 60_000,
  state: 'Okay', stateUntilSec: null, color: 'green', description: 'In a good condition',
  travel: null,
  cds: { medical: 0, drug: 300, booster: 600 },
  bars: {
    energy: { cur: 100, max: 180, fullSec: 6000 },
    nerve: { cur: 5, max: 5, fullSec: 0 },
    happy: { cur: 500, max: 1000, fullSec: 7200 },
  },
  serverTimeSec: 1_769_999_940,
} as LiveState;

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('首屏快照 · 正常路径', () => {
  it('写入后能原样读回', () => {
    vi.stubGlobal('localStorage', memStorage());
    writeSnapshot({ live: liveSample, local: localSample }, NOW);
    const got = readSnapshot(NOW);
    expect(got).not.toBeNull();
    expect(got?.v).toBe(1);
    expect(got?.at).toBe(NOW);
    expect(got?.local?.flyProfit).toBe(1234);
    expect(got?.live?.bars.energy.cur).toBe(100);
    expect(got?.live?.cds.drug).toBe(300);
  });

  it('没有快照时返回 null', () => {
    vi.stubGlobal('localStorage', memStorage());
    expect(readSnapshot(NOW)).toBeNull();
  });

  it('结构漂移的旧快照直接丢弃（防 refills {energy:1} 渲染 NaN）', () => {
    vi.stubGlobal('localStorage', memStorage());
    // 模拟 v0.16.10 事故里的旧结构：refills.energy 被拍平成数字，缺 count/points
    const drifted = { ...localSample, refills: { energy: 1, nerve: 2 } } as unknown as OverviewLocal;
    writeSnapshot({ live: liveSample, local: drifted }, NOW);
    expect(readSnapshot(NOW)).toBeNull();
  });

  it('缺失关键嵌套对象的快照直接丢弃', () => {
    vi.stubGlobal('localStorage', memStorage());
    const trimmed = { ...localSample, crime: undefined } as unknown as OverviewLocal;
    writeSnapshot({ live: liveSample, local: trimmed }, NOW);
    expect(readSnapshot(NOW)).toBeNull();
  });

  it('clearSnapshot 之后读不到', () => {
    vi.stubGlobal('localStorage', memStorage());
    writeSnapshot({ live: liveSample, local: localSample }, NOW);
    clearSnapshot();
    expect(readSnapshot(NOW)).toBeNull();
  });
});

describe('首屏快照 · 失败降级（都必须返回 null，不能抛）', () => {
  it('版本号不匹配直接丢弃', () => {
    const store = memStorage();
    store.setItem('tcm.firstPaint.overview', JSON.stringify({ v: 0, at: NOW, live: liveSample, local: localSample }));
    vi.stubGlobal('localStorage', store);
    expect(readSnapshot(NOW)).toBeNull();
  });

  it('超过 7 天丢弃', () => {
    vi.stubGlobal('localStorage', memStorage());
    writeSnapshot({ live: liveSample, local: localSample }, NOW - 8 * DAY);
    expect(readSnapshot(NOW)).toBeNull();
  });

  it('JSON 损坏时丢弃且不抛', () => {
    const store = memStorage();
    store.setItem('tcm.firstPaint.overview', '{不是 json');
    vi.stubGlobal('localStorage', store);
    expect(() => readSnapshot(NOW)).not.toThrow();
    expect(readSnapshot(NOW)).toBeNull();
  });

  it('体积超限时不写入', () => {
    const store = memStorage();
    vi.stubGlobal('localStorage', store);
    const huge = { ...localSample, blob: 'x'.repeat(200 * 1024) } as unknown as OverviewLocal;
    writeSnapshot({ live: null, local: huge }, NOW);
    expect(store.getItem('tcm.firstPaint.overview')).toBeNull();
  });

  it('setItem 抛异常（配额满 / 隐私模式）时静默吞掉', () => {
    const store = memStorage();
    store.setItem = () => { throw new Error('QuotaExceededError'); };
    vi.stubGlobal('localStorage', store);
    expect(() => writeSnapshot({ live: liveSample, local: localSample }, NOW)).not.toThrow();
  });

  it('没有 localStorage（node / 受限环境）时读写都不抛', () => {
    vi.stubGlobal('localStorage', undefined);
    expect(readSnapshot(NOW)).toBeNull();
    expect(() => writeSnapshot({ live: liveSample, local: localSample }, NOW)).not.toThrow();
  });

  it('访问 localStorage 本身抛异常时也不抛', () => {
    // node 环境没有 localStorage 属性，spyOn 挂不上，用 defineProperty 造一个「读就抛」的 getter
    Object.defineProperty(globalThis, 'localStorage', {
      configurable: true,
      get() { throw new Error('SecurityError'); },
    });
    try {
      expect(readSnapshot(NOW)).toBeNull();
      expect(() => writeSnapshot({ live: liveSample, local: localSample }, NOW)).not.toThrow();
    } finally {
      delete (globalThis as { localStorage?: unknown }).localStorage;
    }
  });
});

describe('首屏快照 · live 预填时限', () => {
  it('12 小时内可预填，超过则只预填 local', () => {
    expect(isLivePrefillable(NOW - 11 * 3600 * 1000, NOW)).toBe(true);
    expect(isLivePrefillable(NOW - LIVE_MAX_AGE_MS, NOW)).toBe(true);
    expect(isLivePrefillable(NOW - 13 * 3600 * 1000, NOW)).toBe(false);
  });
});

// 预填清洗：核心不是算得准，是**不显示已经过期的事实**
describe('首屏快照 · 预填清洗（方案 §4.4）', () => {
  const base = (over: Partial<LiveState> = {}): LiveState => ({ ...liveSample, ...over });

  it('住院且出院时刻已过 → 按 Okay 渲染', () => {
    const s = base({ state: 'Hospital', stateUntilSec: Math.floor(NOW / 1000) - 60, description: 'In hospital' });
    const r = reconcilePrefillLive(s, NOW);
    expect(r.state).toBe('Okay');
    expect(r.stateUntilSec).toBeNull();
    expect(r.description).toBeNull();
  });

  it('住院但还没到出院时刻 → 保持住院', () => {
    const s = base({ state: 'Hospital', stateUntilSec: Math.floor(NOW / 1000) + 3600 });
    const r = reconcilePrefillLive(s, NOW);
    expect(r.state).toBe('Hospital');
    expect(r.stateUntilSec).toBe(Math.floor(NOW / 1000) + 3600);
  });

  it('飞行已落地 → 不显示「飞行中」，travel 清空', () => {
    const s = base({
      state: 'Traveling',
      travel: { destination: 'Mexico', timeLeftSec: 600, arrivalSec: Math.floor(NOW / 1000) - 30, departedSec: Math.floor(NOW / 1000) - 3000 },
    });
    const r = reconcilePrefillLive(s, NOW);
    expect(r.state).toBe('Okay');
    expect(r.travel).toBeNull();
  });

  it('能量按恢复速率推演，且 serverTimeSec 与 fullSec 同步推进', () => {
    // 10 分钟前：能量 100/180，还剩 4800 秒满 → 速率 = 80/4800 ≈ 0.01667/秒 → 600 秒回 10 点
    const s = base({
      at: NOW - 600_000,
      serverTimeSec: 1_769_999_940,
      bars: {
        energy: { cur: 100, max: 180, fullSec: 4800 },
        nerve: { cur: 5, max: 5, fullSec: 0 },
        happy: { cur: 500, max: 1000, fullSec: 7200 },
      },
    });
    const r = reconcilePrefillLive(s, NOW);
    expect(r.bars.energy.cur).toBe(110);
    expect(r.bars.energy.fullSec).toBe(4200);
    expect(r.bars.energy.max).toBe(180);
    // 满格时刻 = serverTimeSec + fullSec 必须保持不变，否则「X:XX 满」会偏
    expect(r.serverTimeSec + r.bars.energy.fullSec).toBe(1_769_999_940 + 4800);
    // 已满的条不动
    expect(r.bars.nerve.cur).toBe(5);
  });

  it('CD 不在这里推演（StatusStrip 按 live.at 算，重复扣减会算错）', () => {
    const s = base({ at: NOW - 600_000, cds: { medical: 0, drug: 300, booster: 600 } });
    const r = reconcilePrefillLive(s, NOW);
    expect(r.cds).toEqual({ medical: 0, drug: 300, booster: 600 });
  });

  it('一分钟内的快照不做数值推演（避开浮点噪声）', () => {
    const s = base({ at: NOW - 10_000, bars: { energy: { cur: 100, max: 180, fullSec: 4800 }, nerve: { cur: 5, max: 5, fullSec: 0 }, happy: { cur: 500, max: 1000, fullSec: 7200 } } });
    expect(reconcilePrefillLive(s, NOW).bars.energy.cur).toBe(100);
  });
});
