// NPC Loot 域 · 官方降级客户端契约（技术文档 §3.2 / 需求 §5.4）：每轮 ≤6 只、限速 / key 错中止剩余
import { afterEach, describe, expect, it, vi } from 'vitest';
import { API, ApiError } from '../lib/core/api';
import { MAX_OFFICIAL_NPCS, fallbackNpcIds, fetchOfficialBatch, shouldAbort } from '../lib/npc-loot';

afterEach(() => { vi.restoreAllMocks(); });

describe('fallbackNpcIds · 降级名单封顶', () => {
  it('常驻 5 只 + 当月季节 1 只 = 6；历史 id 多了也只取 6', () => {
    expect(fallbackNpcIds(6)).toHaveLength(5);
    expect(fallbackNpcIds(12)).toHaveLength(6); // 12 月 + Scrooge
    expect(fallbackNpcIds(4)).toHaveLength(6); // 4 月 + Easter Bunny
    expect(fallbackNpcIds(12, [4, 15, 19, 20, 21, 10, 17])).toHaveLength(MAX_OFFICIAL_NPCS);
  });
});

describe('shouldAbort · 中止本轮剩余', () => {
  it('限速 / key / 网络 / HTTP 失败都中止；普通异常不中止', () => {
    expect(shouldAbort(new ApiError('RATE', 5, '限速'))).toBe(true);
    expect(shouldAbort(new ApiError('BAD_KEY', 2, 'key 无效'))).toBe(true);
    expect(shouldAbort(new ApiError('NO_ACCESS', 7, '无权限'))).toBe(true);
    expect(shouldAbort(new ApiError('NO_KEY', null, '无 key'))).toBe(true);
    expect(shouldAbort(new ApiError('NETWORK', null, '网络失败'))).toBe(true);
    expect(shouldAbort(new ApiError('HTTP', 500, '服务端错误'))).toBe(true);
    expect(shouldAbort(new Error('boom'))).toBe(false);
    expect(shouldAbort(null)).toBe(false);
  });
});

describe('fetchOfficialBatch · 每轮请求数封顶', () => {
  it('给的 id 超过 6 个也只查 6 个（需求 §5.4「每轮最多 6 次」）', async () => {
    const v2 = vi.spyOn(API, 'v2').mockResolvedValue({});
    const res = await fetchOfficialBatch([4, 15, 19, 20, 21, 10, 17, 99]);
    expect(v2).toHaveBeenCalledTimes(MAX_OFFICIAL_NPCS);
    expect(Object.keys(res.rows)).toHaveLength(MAX_OFFICIAL_NPCS);
    expect(res.aborted).toBe(false);
  });

  it('限速错立即中止剩余（本轮不再发请求）', async () => {
    const v2 = vi.spyOn(API, 'v2').mockRejectedValue(new ApiError('RATE', 5, '限速'));
    const res = await fetchOfficialBatch([4, 15, 19]);
    expect(v2).toHaveBeenCalledTimes(1);
    expect(res.aborted).toBe(true);
    expect(res.errors.length).toBe(1);
  });

  it('单只解析失败 → 该行记 null 并继续下一只', async () => {
    const v2 = vi.spyOn(API, 'v2').mockResolvedValue({});
    const res = await fetchOfficialBatch([4, 15]);
    expect(v2).toHaveBeenCalledTimes(2);
    expect(res.rows[4]).toBeNull();
    expect(res.rows[15]).toBeNull();
    expect(res.aborted).toBe(false);
  });
});
