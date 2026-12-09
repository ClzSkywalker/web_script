// 扫货 · 首次命中时点写进快照（独立文件，避免与其他测试共用 full 配额窗口）
import 'fake-indexeddb/auto';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { DB } from '../lib/core/db';
import { EMPTY_META, loadMeta, runDealsTick } from '../lib/deals';

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('runDealsTick · 首次命中时点写进快照', () => {
  it('同卖家重复扫描：firstSeenAt 不变，checkedAt 跟着 last_checked 前进', async () => {
    await DB.init();
    await DB.clearAll();
    const old = Date.now() - 60_000;
    await DB.put('deals_items', {
      itemId: 206, profileId: 'B', notify: 'inherit', ovOn: false,
      ignoredSellers: [], addedAt: old,
      lastKnownBase: { value: 1_000, source: 'market_price', at: old },  // 粗筛估算基准，保证每轮都能入队精查
    });
    await DB.put('deals_meta', { ...EMPTY_META, lastScannedAt: { 206: old } });
    let checked = Math.floor(Date.now() / 1000) - 60;
    vi.stubGlobal('fetch', vi.fn((input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes('filler=1')) {
        return new Response(JSON.stringify({ listings: [{ price: 1, quantity: 100000 }] }), { status: 200 });
      }
      return new Response(JSON.stringify({
        item_id: 206, item_name: 'Item 206', market_price: 40, bazaar_average: 45,
        total_count: 1,
        listings: [{
          id: 1, player_id: 123, player_name: 'Fake', quantity: 100000,
          price: 1, last_checked: checked, content_updated: checked,
        }],
      }), { status: 200 });
    }));

    await runDealsTick({ fromPage: true, targets: [206] });
    const first = (await loadMeta()).listings[206]?.listings[0];
    expect(first).toBeTruthy();
    const stamp = first?.firstSeenAt as number;
    expect(stamp).toBeGreaterThan(0);

    checked += 600;
    await runDealsTick({ fromPage: true, targets: [206] });
    const second = (await loadMeta()).listings[206]?.listings[0];
    expect(second?.firstSeenAt).toBe(stamp);
    expect(second?.checkedAt).toBe(checked);
  });
});
