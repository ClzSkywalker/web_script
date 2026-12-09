// 扫货 · 首次命中时点回归
// 用户实测问题：同一卖家同一挂单重复被扫到时，列表「时点」每轮都刷新成最新值，
// 导致老机会每扫一次就被顶到第一位。修复后：时点钉在首次扫到那一刻，后续重复扫描不再改。
import { describe, expect, it } from 'vitest';
import { createPinia, setActivePinia } from 'pinia';
import { groupFirstSeen, stampFirstSeen } from '../lib/deals/firstSeen';
import { useDealsStore } from '../lib/stores/deals';

describe('stampFirstSeen · 快照写入时点', () => {
  it('首次扫到用本轮扫描时刻，不用上游 last_checked', () => {
    const next = [{ sellerId: 123, checkedAt: 1_700_000_000 }];
    const out = stampFirstSeen([], next, 1_700_000_060);
    expect(out[0].firstSeenAt).toBe(1_700_000_060);
    expect(out[0].checkedAt).toBe(1_700_000_000);        // 本轮核实时刻不被改写
  });

  it('同卖家重复扫描沿用首扫时点，checkedAt 仍逐轮刷新', () => {
    const first = stampFirstSeen([], [{ sellerId: 123, checkedAt: 1_700_000_000 }], 1_700_000_060);
    const second = stampFirstSeen(first, [{ sellerId: 123, checkedAt: 1_700_000_120 }], 1_700_000_180);
    const third = stampFirstSeen(second, [{ sellerId: 123, checkedAt: 1_700_000_240 }], 1_700_000_300);
    expect(second[0].firstSeenAt).toBe(1_700_000_060);
    expect(third[0].firstSeenAt).toBe(1_700_000_060);
    expect(third[0].checkedAt).toBe(1_700_000_240);
  });

  it('卖家消失一轮后重现 = 新机会，时点重置为本轮扫描时刻', () => {
    const first = stampFirstSeen([], [{ sellerId: 123, checkedAt: 1_700_000_000 }], 1_700_000_060);
    const gone = stampFirstSeen(first, [{ sellerId: 999, checkedAt: 1_700_000_120 }], 1_700_000_180);
    const back = stampFirstSeen(gone, [{ sellerId: 123, checkedAt: 1_700_000_240 }], 1_700_000_300);
    expect(back[0].firstSeenAt).toBe(1_700_000_300);
  });

  it('旧快照没有 firstSeenAt 时退回旧 checkedAt，不把老机会当成刚扫到', () => {
    const legacy = [{ sellerId: 123, checkedAt: 1_699_000_000 }];
    const out = stampFirstSeen(legacy, [{ sellerId: 123, checkedAt: 1_700_000_120 }], 1_700_000_180);
    expect(out[0].firstSeenAt).toBe(1_699_000_000);
  });

  it('卖家 id 为空的行按本轮时刻各自计', () => {
    const out = stampFirstSeen([], [{ sellerId: null, checkedAt: 1 }], 1_700_000_060);
    expect(out[0].firstSeenAt).toBe(1_700_000_060);
  });

  it('组内首扫时点取最早的那条挂单', () => {
    expect(groupFirstSeen([
      { checkedAt: 300, firstSeenAt: 300 },
      { checkedAt: 200, firstSeenAt: 100 },
      { checkedAt: 150, firstSeenAt: 250 },
    ], 999)).toBe(100);
    expect(groupFirstSeen([], 999)).toBe(999);
  });
});

describe('listRows · 新买点排序', () => {
  it('按首扫时点降序，不被本轮刷新的 checkedAt 顶乱', () => {
    setActivePinia(createPinia());
    const store = useDealsStore();
    store.items = [{
      itemId: 1, profileId: 'A', notify: 'inherit', ovOn: false,
      ignoredSellers: [], addedAt: 1,
    }];
    store.snapshots = {
      1: {
        at: Date.now(), base: 1_000, baseSource: 'sellPrice', totalCount: 2,
        listings: [
          { sellerId: 11, sellerName: '老机会', qty: 1_000, price: 1, checkedAt: 3_000, firstSeenAt: 1_000 },
          { sellerId: 22, sellerName: '新机会', qty: 1_000, price: 1, checkedAt: 2_000, firstSeenAt: 2_000 },
        ],
      },
    };
    expect(store.listRows.map((r) => r.sellerId)).toEqual([22, 11]);
    expect(store.listRows[0].firstSeenAt).toBe(2_000);
    expect(store.listRows[0].checkedAt).toBe(2_000);
    expect(store.listRows[1].firstSeenAt).toBe(1_000);
    expect(store.listRows[1].checkedAt).toBe(3_000);       // 本轮核实更新鲜，仍排在后面
  });
});
