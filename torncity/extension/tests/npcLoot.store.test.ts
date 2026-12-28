// NPC Loot store 行为测试（技术文档 §5 / §9.3）：轮询调度 / 校时 / 可见性 / 失败退避 / 官方降级 / 手动刷新 / 停止
/* eslint-disable @typescript-eslint/require-await */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createPinia, setActivePinia } from 'pinia';
import { LzptError, parseLzptLoot, type LzptLoot, type OfficialNpc } from '../lib/npc-loot';
import { must } from './must';

const H = vi.hoisted(() => ({
  fetchLzpt: vi.fn(),
  fetchOfficial: vi.fn(),
  getKey: vi.fn(),
  toast: vi.fn(),
}));

vi.mock('../lib/npc-loot', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../lib/npc-loot')>();
  return {
    ...actual,
    fetchLzptLoot: () => H.fetchLzpt() as Promise<LzptLoot>,
    fetchOfficialBatch: (ids: number[], cancelled?: () => boolean) => H.fetchOfficial(ids, cancelled) as Promise<unknown>,
  };
});
vi.mock('../lib/core/api', () => ({ API: { getKey: () => H.getKey() as Promise<string | null> } }));
vi.mock('../components/toast', () => ({ toast: (...args: unknown[]) => H.toast(...args) }));

import { useNpcLootStore } from '../lib/stores/npcLoot';

// 2026-12-27 05:00:00 UTC（12 月 → 官方降级名单为常驻 5 + Scrooge 10）
const T0 = Date.UTC(2026, 11, 27, 5, 0, 0) / 1000;
const NAMES: Record<number, string> = { 4: 'Duke', 15: 'Leslie', 19: 'Jimmy', 20: 'Fernando', 21: 'Tiny', 10: 'Scrooge' };
const MAX: Record<number, number> = { 4: 5_500_000, 15: 4_000_000, 19: 2_000_000, 20: 2_500_000, 21: 4_500_000, 10: 9_500_000 };

interface ScNpc { id: number; outAt: number; next?: boolean; cur?: number; max?: number }
interface Scenario { clear?: number; attack?: boolean; reason?: string; npcs?: ScNpc[] }

function lootFrom(sc: Scenario, nowSec: number): LzptLoot {
  const list: ScNpc[] = sc.npcs ?? [{ id: 4, outAt: T0 - 10 * 60 }];
  const npcs: Record<number, unknown> = {};
  for (const n of list) {
    const max = n.max ?? MAX[n.id] ?? 1_000_000;
    npcs[n.id] = { name: NAMES[n.id] ?? `NPC ${n.id}`, hosp_out: n.outAt, next: n.next !== false, life: { current: n.cur ?? max, max } };
  }
  return parseLzptLoot({
    time: { clear: sc.clear ?? 0, current: nowSec, attack: sc.attack === true, ...(sc.reason ? { reason: sc.reason } : {}) },
    npcs,
    order: list.map((n) => n.id),
  });
}

const flush = async (): Promise<void> => { await vi.advanceTimersByTimeAsync(0); };

// 最小假 document（只提供 visibilitychange 需要的接口）
const docListeners = new Set<() => void>();
const fakeDoc = {
  visibilityState: 'visible' as 'visible' | 'hidden',
  addEventListener: (_t: string, fn: () => void) => { docListeners.add(fn); },
  removeEventListener: (_t: string, fn: () => void) => { docListeners.delete(fn); },
};
function setVisibility(v: 'visible' | 'hidden'): void {
  fakeDoc.visibilityState = v;
  for (const fn of [...docListeners]) fn();
}

const originalDoc = (globalThis as { document?: unknown }).document;
function setDoc(): void {
  (globalThis as { document?: unknown }).document = fakeDoc;
  fakeDoc.visibilityState = 'visible';
  docListeners.clear();
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(T0 * 1000);
  setActivePinia(createPinia());
  H.fetchLzpt.mockReset();
  H.fetchOfficial.mockReset();
  H.getKey.mockReset();
  H.toast.mockReset();
  H.getKey.mockResolvedValue(null);
  setDoc();
});

afterEach(() => {
  vi.useRealTimers();
  if (originalDoc === undefined) delete (globalThis as { document?: unknown }).document;
  else (globalThis as { document?: unknown }).document = originalDoc;
  docListeners.clear();
});

describe('初始加载 / 校时 / 常规刷新', () => {
  it('start 立即拉 LZPT：写入快照、校时偏移、不调官方；默认 30 s 轮询', async () => {
    H.fetchLzpt.mockImplementation(async () => lootFrom({ clear: T0 + 1000, npcs: [{ id: 4, outAt: T0 - 10 * 60 }] }, Math.floor(Date.now() / 1000)));
    const store = useNpcLootStore();
    store.start();
    expect(store.loading).toBe(true);
    await flush();
    expect(store.loading).toBe(false);
    expect(store.source).toBe('lzpt');
    expect(store.error).toBeNull();
    expect(store.offsetMs).toBe(0);
    expect(store.dataAt).toBe(T0 * 1000);
    expect(store.view?.phase).toBe('scheduled');
    expect(store.view?.clearRemainSec).toBe(1000);
    expect(store.view?.rows).toHaveLength(1);
    expect(store.currentDelayMs).toBe(30_000);
    expect(store.stale).toBe(false);
    expect(H.fetchLzpt).toHaveBeenCalledTimes(1);
    expect(H.fetchOfficial).not.toHaveBeenCalled(); // 正常路径 0 次官方请求
    store.stop();
  });

  it('时钟校准：本机快 5 秒仍按 time.current 计算 serverNowSec', async () => {
    vi.setSystemTime(T0 * 1000 + 5000);
    H.fetchLzpt.mockImplementation(async () => lootFrom({ clear: T0 + 1000 }, T0));
    const store = useNpcLootStore();
    store.start();
    await flush();
    expect(store.offsetMs).toBe(-5000);
    expect(store.serverNowSec).toBe(T0);
    expect(store.view?.clearRemainSec).toBe(1000);
    store.stop();
  });

  it('轮询节奏：常态 30 s → 距 clear ≤10 分钟 10 s → 到点自动切 attack（5 s）', async () => {
    const clear = T0 + 1000;
    H.fetchLzpt.mockImplementation(async () => lootFrom({ clear, npcs: [{ id: 4, outAt: T0 - 10 * 60 }] }, Math.floor(Date.now() / 1000)));
    const store = useNpcLootStore();
    store.start();
    await flush();
    expect(store.currentDelayMs).toBe(30_000);
    await vi.advanceTimersByTimeAsync(400_000); // 剩余 600 s → 临近窗口
    expect(store.view?.phase).toBe('scheduled');
    expect(store.view?.clearRemainSec).toBe(600);
    expect(store.currentDelayMs).toBe(10_000);
    await vi.advanceTimersByTimeAsync(600_000); // 到点 → 本地切 attack，等下轮确认
    expect(store.view?.phase).toBe('attack');
    expect(store.currentDelayMs).toBe(5_000);
    store.stop();
  });

  it('页面隐藏暂停轮询与时钟；重新可见且数据过期时立即补拉', async () => {
    H.fetchLzpt.mockImplementation(async () => lootFrom({ clear: T0 + 5000 }, Math.floor(Date.now() / 1000)));
    const store = useNpcLootStore();
    store.start();
    await flush();
    expect(H.fetchLzpt).toHaveBeenCalledTimes(1);
    const frozenNow = store.nowMs;

    setVisibility('hidden');
    await vi.advanceTimersByTimeAsync(120_000);
    expect(H.fetchLzpt).toHaveBeenCalledTimes(1);
    expect(store.nowMs).toBe(frozenNow);

    setVisibility('visible');
    expect(store.nowMs).toBe(T0 * 1000 + 120_000);
    await flush();
    expect(H.fetchLzpt).toHaveBeenCalledTimes(2);
    store.stop();
  });
});

describe('失败退避与旧快照', () => {
  it('无数据失败：退避 15 → 30 → 60 s（之后仍 60 s），loading 结束、error 有值', async () => {
    H.fetchLzpt.mockRejectedValue(new LzptError('network', 'down'));
    const store = useNpcLootStore();
    store.start();
    await flush();
    expect(store.loading).toBe(false);
    expect(store.view).toBeNull();
    expect(store.error).toBe('LZPT 网络错误');
    expect(store.failCount).toBe(1);
    expect(store.currentDelayMs).toBe(15_000);
    await vi.advanceTimersByTimeAsync(15_000);
    expect(store.failCount).toBe(2);
    expect(store.currentDelayMs).toBe(30_000);
    await vi.advanceTimersByTimeAsync(30_000);
    expect(store.failCount).toBe(3);
    expect(store.currentDelayMs).toBe(60_000);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(store.failCount).toBe(4);
    expect(store.currentDelayMs).toBe(60_000);
    expect(H.fetchLzpt).toHaveBeenCalledTimes(4);
    expect(H.fetchOfficial).not.toHaveBeenCalled();
    store.stop();
  });

  it('有旧快照时失败：保留旧 view、标 stale、不丢数据；恢复后清零失败计数', async () => {
    H.fetchLzpt.mockImplementationOnce(async () => lootFrom({ clear: T0 + 5000 }, T0));
    const store = useNpcLootStore();
    store.start();
    await flush();
    expect(store.view?.clearRemainSec).toBe(5000);
    H.fetchLzpt.mockRejectedValue(new LzptError('timeout', 'slow'));
    await vi.advanceTimersByTimeAsync(30_000);
    expect(store.failCount).toBe(1);
    expect(store.view).not.toBeNull();
    expect(store.error).toBe('LZPT 请求超时');
    expect(store.source).toBe('lzpt');
    await vi.advanceTimersByTimeAsync(120_000);
    expect(store.stale).toBe(true);
    H.fetchLzpt.mockImplementation(async () => lootFrom({ clear: Math.floor(Date.now() / 1000) + 9000 }, Math.floor(Date.now() / 1000)));
    await vi.advanceTimersByTimeAsync(store.currentDelayMs);
    expect(store.failCount).toBe(0);
    expect(store.error).toBeNull();
    expect(store.stale).toBe(false);
    expect(store.view?.clearRemainSec ?? 0).toBeGreaterThan(8900);
    store.stop();
  });

  it('无 key 不调用官方降级；错误卡状态（view=null）', async () => {
    H.fetchLzpt.mockRejectedValue(new LzptError('http', 'LZPT HTTP 503', 503));
    H.getKey.mockResolvedValue(null);
    const store = useNpcLootStore();
    store.start();
    await flush();
    expect(H.fetchOfficial).not.toHaveBeenCalled();
    expect(store.source).toBe('lzpt');
    expect(store.view).toBeNull();
    expect(store.error).toBe('LZPT HTTP 503');
    store.stop();
  });
});

describe('官方降级切换与恢复', () => {
  const officialRows = (): Record<number, OfficialNpc | null> => ({
    4: { id: 4, name: 'Duke', state: 'Hospital', details: 'Defeated by Vaeliahel', description: '', until: T0 + 79 * 60 },
    15: { id: 15, name: 'Leslie', state: 'Okay', details: 'Loot level I', description: 'Okay', until: null },
    19: null, 20: null, 21: null, 10: null,
  });

  it('LZPT 失败 + Public key → 自动降级官方（6 只串行批次）→ 30 s 后重试 LZPT 成功自动切回', async () => {
    H.fetchLzpt.mockRejectedValue(new LzptError('http', 'LZPT HTTP 503', 503));
    H.getKey.mockResolvedValue('TESTKEY');
    H.fetchOfficial.mockResolvedValue({ rows: officialRows(), errors: [], aborted: false });
    const store = useNpcLootStore();
    store.start();
    await flush();
    expect(store.source).toBe('official');
    expect(store.view?.phase).toBe('fallback');
    expect(store.view?.officialRows).toHaveLength(6);
    expect(must(store.view?.officialRows?.[0])).toMatchObject({ name: 'Duke', inHospital: true, remainSec: 79 * 60 });
    expect(must(store.view?.officialRows?.[2])).toMatchObject({ name: 'Jimmy', available: false });
    expect(store.officialErr).toBeNull();
    expect(H.fetchOfficial).toHaveBeenCalledTimes(1);
    expect(H.fetchOfficial.mock.calls[0]?.[0]).toEqual([4, 15, 19, 20, 21, 10]); // 12 月名单 = 常驻 5 + Scrooge
    expect(store.currentDelayMs).toBe(30_000);
    expect(must(store.view?.hint).label).toBe('降级态');

    // 30 s 后：官方刷新（间隔恰好 30 s）+ 探测 LZPT（仍失败）
    await vi.advanceTimersByTimeAsync(30_000);
    expect(H.fetchOfficial).toHaveBeenCalledTimes(2);
    expect(H.fetchLzpt).toHaveBeenCalledTimes(2);
    expect(store.source).toBe('official');

    // 再 30 s：LZPT 恢复 → 切回完整视图，官方数据清空
    H.fetchLzpt.mockImplementation(async () => lootFrom({ clear: T0 + 5000 }, Math.floor(Date.now() / 1000)));
    await vi.advanceTimersByTimeAsync(30_000);
    expect(store.source).toBe('lzpt');
    expect(store.view?.phase).toBe('scheduled');
    expect(store.view?.officialRows).toBeNull();
    expect(store.official).toBeNull();
    expect(store.officialErr).toBeNull();
    expect(store.currentDelayMs).toBe(30_000);
    store.stop();
  });

  it('官方批次全空（如限速）且有旧快照：保留旧 LZPT 视图 + officialErr，不切降级态', async () => {
    H.fetchLzpt.mockImplementationOnce(async () => lootFrom({ clear: T0 + 5000 }, T0));
    H.getKey.mockResolvedValue('TESTKEY');
    H.fetchOfficial.mockResolvedValue({ rows: { 4: null }, errors: ['API 限速：重试次数用尽'], aborted: true });
    const store = useNpcLootStore();
    store.start();
    await flush();
    expect(store.view?.clearRemainSec).toBe(5000);
    H.fetchLzpt.mockRejectedValue(new LzptError('network', 'down'));
    await vi.advanceTimersByTimeAsync(30_000);
    expect(store.source).toBe('lzpt');
    expect(store.view?.phase).toBe('scheduled');
    expect(store.view?.clearRemainSec).toBe(4970); // 过了 30 s 轮询
    expect(store.officialErr).toContain('API 限速');
    expect(store.error).toBe('LZPT 网络错误');
    store.stop();
  });
});

describe('手动刷新 / 单飞 / 停止', () => {
  it('refreshManual：成功 toast「已刷新」；3 s 内二次点击被忽略；超时后再允许', async () => {
    H.fetchLzpt.mockImplementation(async () => lootFrom({ clear: T0 + 5000 }, Math.floor(Date.now() / 1000)));
    const store = useNpcLootStore();
    store.start();
    await flush();
    await store.refreshManual();
    expect(store.refreshing).toBe(false);
    expect(H.toast).toHaveBeenLastCalledWith('已刷新', 'success', 2000);
    expect(H.fetchLzpt).toHaveBeenCalledTimes(2);

    await store.refreshManual(); // 冷却内
    expect(H.fetchLzpt).toHaveBeenCalledTimes(2);

    await vi.advanceTimersByTimeAsync(3_000);
    await store.refreshManual();
    expect(H.fetchLzpt).toHaveBeenCalledTimes(3);
    store.stop();
  });

  it('refreshManual 失败：无 key → 错误 toast；有 key 时后台降级成功并自动切官方态', async () => {
    H.fetchLzpt.mockRejectedValue(new LzptError('network', 'down'));
    const store = useNpcLootStore();
    store.start();
    await flush();
    vi.advanceTimersByTime(3_000);
    await store.refreshManual();
    expect(H.toast).toHaveBeenLastCalledWith('刷新失败：LZPT 网络错误', 'error', 4000);

    H.getKey.mockResolvedValue('TESTKEY');
    H.fetchOfficial.mockResolvedValue({ rows: { 4: { id: 4, name: 'Duke', state: 'Okay', details: 'Loot level I', description: '', until: null } }, errors: [], aborted: false });
    vi.advanceTimersByTime(3_000);
    await store.refreshManual();
    // 手动刷新只等 LZPT（不再被官方逐只批次拖住）；官方降级在后台完成并自动切源
    expect(store.refreshing).toBe(false);
    expect(H.toast).toHaveBeenLastCalledWith('刷新失败：LZPT 网络错误', 'error', 4000);
    await flush();
    expect(store.source).toBe('official');
    store.stop();
  });

  it('官方降级批次挂起时：手动刷新 promptly 结束（不卡死「同步中…」），官方完成后自动切降级', async () => {
    H.fetchLzpt.mockRejectedValue(new LzptError('timeout', 'slow'));
    H.getKey.mockResolvedValue('TESTKEY');
    let releaseOfficial!: (v: unknown) => void;
    H.fetchOfficial.mockImplementation(() => new Promise((resolve) => { releaseOfficial = resolve; }));
    const store = useNpcLootStore();
    store.start();
    await flush();
    await store.refreshManual();
    expect(store.refreshing).toBe(false);
    expect(store.source).toBe('lzpt');
    expect(store.view).toBeNull();
    expect(H.toast).toHaveBeenLastCalledWith('刷新失败：LZPT 请求超时', 'error', 4000);
    releaseOfficial({ rows: { 4: { id: 4, name: 'Duke', state: 'Okay', details: 'Loot level I', description: '', until: null } }, errors: [], aborted: false });
    await flush();
    expect(store.source).toBe('official');
    expect(store.view?.phase).toBe('fallback');
    store.stop();
  });

  it('手动与自动并发单飞：仅 1 次 LZPT 请求；stop() 清空全部定时器并丢弃迟到响应', async () => {
    let release!: (v: LzptLoot) => void;
    H.fetchLzpt.mockImplementationOnce(() => new Promise<LzptLoot>((resolve) => { release = resolve; }));
    const store = useNpcLootStore();
    store.start();
    expect(store.loading).toBe(true);
    expect(H.fetchLzpt).toHaveBeenCalledTimes(1);
    const manual = store.refreshManual();
    expect(H.fetchLzpt).toHaveBeenCalledTimes(1);
    store.stop();
    expect(vi.getTimerCount()).toBe(0);
    release(lootFrom({ clear: T0 + 60 }, T0));
    await manual;
    await flush();
    expect(store.view).toBeNull();
    expect(store.loading).toBe(false);
    expect(store.refreshing).toBe(false);
    await vi.advanceTimersByTimeAsync(120_000);
    expect(H.fetchLzpt).toHaveBeenCalledTimes(1);
  });

  it('定时器数量：start 后只有 tick + poll 两个定时器；stop 后为 0', async () => {
    H.fetchLzpt.mockImplementation(async () => lootFrom({ clear: T0 + 5000 }, Math.floor(Date.now() / 1000)));
    const store = useNpcLootStore();
    store.start();
    await flush();
    expect(vi.getTimerCount()).toBe(2);
    store.stop();
    expect(vi.getTimerCount()).toBe(0);
  });
});
