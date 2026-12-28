// 扫货域 · 卖家点击置灰单测（D26）：点击后 1 分钟内必灰；满 1 分钟扫到新挂单才解除
import { describe, expect, it } from 'vitest';
import {
  SELLER_CLICK_GREY_MS, SELLER_CLICK_TTL_MS, isSellerGreyed, sellerBaseline, sellerNewStockAt, settleClickMarks,
} from '../lib/deals';
import type { ListingsSnapshot, SellerClickMark } from '../lib/deals';

const NOW = 1_700_000_000_000;

function snap(at: number, rows: Array<[number, number, number]>): ListingsSnapshot {
  return {
    at,
    base: 100,
    baseSource: 'market_price',
    listings: rows.map(([sellerId, price, qty]) => ({
      sellerId, sellerName: `s${sellerId}`, qty, price, checkedAt: Math.floor(at / 1000),
    })),
  };
}

describe('sellerBaseline / sellerNewStockAt', () => {
  const baseSnapshots = {
    206: snap(NOW, [[7, 100, 1], [8, 90, 2]]),
    207: snap(NOW, [[7, 50, 3]]),
  };

  it('基线只采集该卖家已有挂单的物品 ID', () => {
    expect(sellerBaseline(baseSnapshots, 7).sort()).toEqual([206, 207]);
    expect(sellerBaseline(baseSnapshots, 8)).toEqual([206]);
  });

  it('没有新物品 → null；出现基线之外的物品 → 返回对应快照时刻', () => {
    const baseline = sellerBaseline(baseSnapshots, 7);
    expect(sellerNewStockAt(baseSnapshots, 7, baseline)).toBeNull();
    const withNewItem = { ...baseSnapshots, 208: snap(NOW + 90_000, [[7, 20, 1]]) };
    expect(sellerNewStockAt(withNewItem, 7, baseline)).toBe(NOW + 90_000);
    // 已知物品的价格/数量变化不算新物品
    const sameItemChanged = { ...baseSnapshots, 207: snap(NOW + 70_000, [[7, 40, 9]]) };
    expect(sellerNewStockAt(sameItemChanged, 7, baseline)).toBeNull();
  });
});

describe('isSellerGreyed / settleClickMarks', () => {
  const mark: SellerClickMark = { clickedAt: NOW, baseline: [206] };
  const noNew = null;
  const newAt = NOW + 80_000;

  it('点击后 1 分钟内恒灰（即使已扫到新物品）', () => {
    expect(isSellerGreyed(mark, NOW + 1_000, noNew)).toBe(true);
    expect(isSellerGreyed(mark, NOW + SELLER_CLICK_GREY_MS - 1, newAt)).toBe(true);
  });

  it('满 1 分钟：有新物品解除，没有则继续灰', () => {
    expect(isSellerGreyed(mark, NOW + SELLER_CLICK_GREY_MS, noNew)).toBe(true);
    expect(isSellerGreyed(mark, NOW + SELLER_CLICK_GREY_MS, newAt)).toBe(false);
    expect(isSellerGreyed(undefined, NOW, newAt)).toBe(false);
  });

  it('settle 清理：已解除与超 TTL 的删除，仍置灰的保留', () => {
    const snapshots = {
      206: snap(NOW, [[7, 100, 1]]),
      208: snap(NOW + 90_000, [[7, 20, 1]]),   // 卖家 7 的新物品
    };
    const marks: Record<string, SellerClickMark> = {
      7: { clickedAt: NOW, baseline: [206] },                        // 满 1 分钟且有新物品 → 解除
      8: { clickedAt: NOW, baseline: [206] },                        // 仍在 1 分钟内 → 保留
      9: { clickedAt: NOW - SELLER_CLICK_TTL_MS - 1, baseline: [] }, // 超 TTL → 删除
    };
    const at = NOW + SELLER_CLICK_GREY_MS;
    expect(Object.keys(settleClickMarks(marks, snapshots, at)).sort()).toEqual(['8']);
    // 未到 1 分钟时 7 也保留
    expect(Object.keys(settleClickMarks(marks, snapshots, NOW + 30_000)).sort()).toEqual(['7', '8']);
  });
});
