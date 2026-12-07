// 异步工具 · 单测：debounce.cancel()（移动筛选重置须先撤 pending 调用，否则旧值回写）
import { afterEach, describe, expect, it, vi } from 'vitest';
import { debounce } from '../lib/utils/async';

afterEach(() => vi.useRealTimers());

describe('debounce · cancel()', () => {
  it('正常防抖：只落地最后一次调用', () => {
    vi.useFakeTimers();
    const fn = vi.fn();
    const d = debounce(fn, 300);
    d('a'); d('b');
    vi.advanceTimersByTime(299);
    expect(fn).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    expect(fn).toHaveBeenCalledTimes(1);
    expect(fn).toHaveBeenCalledWith('b');
  });

  it('cancel() 撤销尚未落地的调用（重置场景）', () => {
    vi.useFakeTimers();
    const fn = vi.fn();
    const d = debounce(fn, 300);
    d('stale');
    d.cancel();
    vi.advanceTimersByTime(500);
    expect(fn).not.toHaveBeenCalled();
  });

  it('cancel() 后仍可再次调用', () => {
    vi.useFakeTimers();
    const fn = vi.fn();
    const d = debounce(fn, 300);
    d('stale'); d.cancel();
    d('fresh');
    vi.advanceTimersByTime(300);
    expect(fn).toHaveBeenCalledTimes(1);
    expect(fn).toHaveBeenCalledWith('fresh');
  });

  it('已落地的调用 cancel() 无副作用', () => {
    vi.useFakeTimers();
    const fn = vi.fn();
    const d = debounce(fn, 100);
    d(1);
    vi.advanceTimersByTime(100);
    d.cancel();
    expect(fn).toHaveBeenCalledTimes(1);
  });
});
