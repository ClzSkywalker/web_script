// 扫货域 · 429/窗口满后的下一拍恢复对齐（v0.20：闸门放行时刻就是调度源）
// v0.19 曾用 max(周期等待, 恢复点+1s)，导致恢复点早于周期末尾时仍按周期排——
// 倒计时结束后多等数秒的根因。v0.20 改为：阻塞时直接替换周期等待，不再加缓冲。
import { describe, expect, it } from 'vitest';
import { nextKickWaitMs } from '../lib/deals';

describe('nextKickWaitMs（v0.20 闸门驱动）', () => {
  it('无阻塞（resumeWait=0）：按固定周期排，防忙等下限生效', () => {
    expect(nextKickWaitMs(30_000, 0)).toBe(30_000);
    expect(nextKickWaitMs(-5_000, 0)).toBe(0);
    expect(nextKickWaitMs(200, 0, 1_000)).toBe(1_000);     // 防忙等下限只作用在这条分支
  });

  it('阻塞时替换周期等待：恢复点比周期短就提前，比周期长就延后', () => {
    expect(nextKickWaitMs(5_000, 23_000)).toBe(23_000);    // 替换，不是 max(5s,23s+1s)
    expect(nextKickWaitMs(30_000, 3_000)).toBe(3_000);     // 提前：旧实现会错误地等满 30s
    expect(nextKickWaitMs(0, 60_000)).toBe(60_000);
  });

  it('阻塞时不受防忙等下限影响（放行即刻跑）', () => {
    expect(nextKickWaitMs(5_000, 200, 1_000)).toBe(200);
    expect(nextKickWaitMs(-5_000, 50, 1_000)).toBe(50);
  });

  it('恢复点归零边界：按无阻塞分支走', () => {
    expect(nextKickWaitMs(30_000, 0, 1_000)).toBe(30_000);
    expect(nextKickWaitMs(-1_000, 0, 1_000)).toBe(1_000);
  });
});

describe('windowDrainAt（窗口超额排空点）', () => {
  it('超额并发在途请求：等计数降到 cap 以下，而非只等最老一条滑出', async () => {
    const { windowDrainAt } = await import('../lib/deals');
    const now = 1_000_000;
    // t.length=5, cap=3：需滑出 3 条（索引 2）计数才降到 2 < 3
    expect(windowDrainAt([now - 4_000, now - 3_000, now - 2_000, now - 1_000, now], 3, now))
      .toBe((now - 2_000) + 60_000 + 50);
    // 恰好满：等最老一条
    expect(windowDrainAt([now - 2_000, now - 1_000, now], 3, now))
      .toBe((now - 2_000) + 60_000 + 50);
  });

  it('乱序时间戳按升序取第 N 条', async () => {
    const { windowDrainAt } = await import('../lib/deals');
    const now = 1_000_000;
    expect(windowDrainAt([now, now - 3_000, now - 1_000, now - 2_000, now - 4_000], 3, now))
      .toBe((now - 2_000) + 60_000 + 50);
  });
});
