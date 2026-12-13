// 锁定物品 · DOM / tt-xhr 载荷解析回归（真实探针样本见 tests/fixtures/locked/item-rows.html）
// 改版时先补夹具再改解析器：class 哈希不进断言，只认 data-* 语义锚点。
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import {
  extractSnapshot, instanceKey, isRowLocked, isSellSurface, isToggleInput, lockKeyOf, lockedSetsOf,
  parseDetailPayload, parseRows, parseTtPayload, typeKey,
} from '../lib/locked';
import { must } from './must';

const FIXTURE = join(dirname(fileURLToPath(import.meta.url)), 'fixtures/locked/item-rows.html');
const html = readFileSync(FIXTURE, 'utf8');

describe('parseRows · 行定位（方案 §3.4）', () => {
  const rows = parseRows(html);

  it('只收 [data-rowkey] 物品行：动作子行 Sell / Trash 不算行', () => {
    expect(rows).toHaveLength(3);
    expect(rows.map((r) => r.itemId)).toEqual([487, 26, 732]);
  });

  it('实例号取 data-armoryid；大小写混用的 data-rowKey 也能读', () => {
    expect(rows[0]?.instanceId).toBe(15710021271);
    expect(rows[0]?.rowKey).toBe('u15710021271');
    expect(rows[2]?.instanceId).toBeNull();      // 可堆叠物品只有组键
    expect(rows[2]?.rowKey).toBe('g732f9356');
    expect(rows[2]?.qty).toBe(77);
  });

  it('名字从 img alt 兜底；被截断的 HTML 仍能收下最后一行', () => {
    expect(rows.map((r) => r.name)).toEqual(['Thompson', 'AK-47', 'Blood Bag']);
    const truncated = parseRows('<li data-item="26" data-armoryid="5" data-rowkey="u5" data-sort="0 AK-47">');
    expect(truncated[0]?.itemId).toBe(26);
  });
});

describe('extractSnapshot · 锁定即快照（方案 §4.4）', () => {
  const rows = parseRows(html);
  const thompson = must(rows[0]);
  const ak = must(rows[1]);
  const snap = extractSnapshot(thompson, 1_700_000_000_000);

  it('行内数值走通用类名前缀，保留两位小数', () => {
    expect(snap.stats).toEqual({ damage: 47.15, accuracy: 48.89 });
    expect(extractSnapshot(ak, 1).stats).toEqual({ damage: 59.25, accuracy: 54.78 });
  });

  it('加成从 title 拆名字与描述；blank-bonus 与数值图标不混进来', () => {
    expect(snap.bonuses).toEqual([{ name: 'Warlord', desc: '15% increased respect upon final hit' }]);
  });

  it('稀有度 / 物品价值 / 图片 / 来源都来自行内，不需要打开详情', () => {
    expect(snap.rarity).toBe('yellow');
    expect(snap.value).toBe(506);
    expect(snap.image).toContain('/images/items/487/');
    expect(snap.source).toBe('row');
    expect(snap.capturedAt).toBe(1_700_000_000_000);
  });

  it('详情缓存富化描述但保留行内数值；没有数值时标 detail', () => {
    const detail = must(parseDetailPayload({
      itemID: 732, itemName: 'Blood Bag', itemType: 'Medical',
      itemInfo: 'Restores 1 life', itemValue: '$12,345', itemSell: '$10 (Pharmacy)',
    }));
    const enriched = extractSnapshot(must(rows[2]), 2, detail);
    expect(enriched.source).toBe('detail');
    expect(enriched.attrs?.some((a) => a.k === 'Effect' && a.v === 'Restores 1 life')).toBe(true);
    expect(enriched.value).toBe(12345);
  });

  it('什么都没有 = identity，不伪造属性；rawText 截断到 300 字', () => {
    const bare = extractSnapshot({
      itemId: 999, instanceId: null, rowKey: 'g1', name: 'X', qty: null, equipped: false, raw: `<li>${'很长的文字 '.repeat(100)}</li>`,
    }, 3);
    expect(bare.source).toBe('identity');
    expect((bare.rawText ?? '').length).toBeLessThanOrEqual(300);
  });
});

describe('tt-xhr 载荷（方案 §3.4：载荷优先，DOM 兜底）', () => {
  it('分类 HTML 载荷：整类行一次拿到', () => {
    const p = parseTtPayload({ page: 'item', json: { html }, xhr: { responseURL: 'https://www.torn.com/item.php' } });
    expect(p.kind).toBe('category');
    expect(parseRows(p.html ?? '').map((r) => r.itemId)).toEqual([487, 26, 732]);
    expect(p.length).toBe(html.length);
  });

  it('详情 JSON 载荷：只读页面自己发的响应，不产生新请求', () => {
    const p = parseTtPayload({ page: 'page', json: {
      itemID: 487, armouryID: 15710021271, itemName: 'Thompson', itemType: 'Weapon',
      itemInfo: 'An American blowback SMG', itemSell: '$500 (Big Al\'s Gun Shop)',
      itemValue: '$506', itemRareIcon: 'yellow-rarity',
    } });
    expect(p.kind).toBe('detail');
    expect(p.detail?.instanceId).toBe(15710021271);
    expect(p.detail?.rarity).toBe('yellow');
  });

  it('无关事件与脏载荷一律 none，不抛异常', () => {
    expect(parseTtPayload(null).kind).toBe('none');
    expect(parseTtPayload({ page: 'item', json: {} }).kind).toBe('none');
  });
});

describe('卖货页行（探针实测 bigalgunshop.php，无 data-rowkey）', () => {
  const sellHtml = readFileSync(join(dirname(fileURLToPath(import.meta.url)), 'fixtures/locked/sell-row.html'), 'utf8');
  const sellRows = parseRows(sellHtml);

  it('只把外层 li[data-id][data-item] 当行；内层 img-wrap / desc / amount 不重复计', () => {
    expect(sellRows).toHaveLength(1);
    expect(sellRows[0]?.itemId).toBe(34);
  });

  it('实例号从 data-id / armoryID 取，能与库存页 u:<armoryid> 的锁对上', () => {
    expect(sellRows[0]?.instanceId).toBe(22249718997);
    const sets = lockedSetsOf([{ key: instanceKey(22249718997), scope: 'instance', itemId: 34, instanceId: 22249718997 }]);
    expect(isRowLocked(sets, { itemId: 34, instanceId: sellRows[0]?.instanceId ?? null })).toBe(true);
    expect(isRowLocked(lockedSetsOf([{ key: typeKey(34), scope: 'type', itemId: 34, instanceId: null }]),
      { itemId: 34, instanceId: sellRows[0]?.instanceId ?? null })).toBe(true);
  });

  it('名字从 span.name 取；防具 defence 数值归一到 armor', () => {
    expect(sellRows[0]?.name).toBe('Bulletproof Vest');
    const snap = extractSnapshot(must(sellRows[0]), 1);
    expect(snap.stats).toEqual({ armor: 34 });
    expect(snap.source).toBe('row');
  });
});

describe('分页面剔除（用户实机：库存可见、卖货页剔除）', () => {
  it('库存 item.php 不算写操作页：只显示标签，不隐藏行', () => {
    expect(isSellSurface('/item.php', '')).toBe(false);
    expect(isSellSurface('/item.php', '?step=getCategoryList')).toBe(false);
  });

  it('商店 / 交易 / 市场算写操作页：锁定行要剔除', () => {
    for (const [path, query] of [
      ['/trade.php', ''], ['/shops.php', ''], ['/bigalgunshop.php', ''],
      ['/page.php', '?sid=ItemMarket'],
    ]) expect(isSellSurface(path, query), `${path}${query}`).toBe(true);
  });

  it('bazaar / 帮派页整页退出（用户 2026-12-10 裁定）：不剔除、不注入', () => {
    expect(isSellSurface('/bazaar.php', '?userID=4218227')).toBe(false);
    expect(isSellSurface('/factions.php', '?sid=armoury')).toBe(false);
    expect(isSellSurface('/factions.php', '')).toBe(false);
  });

  it('大小写混写与无关页面都稳', () => {
    expect(isSellSurface('/Page.php', '?sid=itemmarket')).toBe(true);
    expect(isSellSurface('/profiles.php', '?XID=1')).toBe(false);
  });
});

describe('消息守卫', () => {
  it('主键口径：实例用 armoryid，整类用 itemId', () => {
    expect(lockKeyOf({ scope: 'instance', itemId: 487, instanceId: 15710021271 })).toBe('u:15710021271');
    expect(lockKeyOf({ scope: 'type', itemId: 732, instanceId: null })).toBe('t:732');
  });

  it('脏消息进不了业务层', () => {
    expect(isToggleInput({ scope: 'instance', itemId: 487, name: 'Thompson' })).toBe(true);
    expect(isToggleInput({ scope: 'instance', itemId: 0, name: 'x' })).toBe(false);
    expect(isToggleInput({ scope: 'other', itemId: 1, name: 'x' })).toBe(false);
    expect(isToggleInput(null)).toBe(false);
  });
});
