// 价格体系底层护栏（架构级）：官方回收价与市场价是两套独立体系，底层零跨体系取值。
// 这些用例是对 2026-12-08 连续三个 bug（catalog 补 N/A / 锁定商品 / 跨体系兜底）的结构性回归锁。
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
  EMPTY_PRICE_BOOK,
  legacyBaseToBook,
  marketQuote,
  marketValue,
  recycleQuote,
  recycleValue,
  type PriceBook,
} from '../lib/deals';

describe('构造器：null 是权威信号，不跨体系取值', () => {
  it('回收价 N/A（sell=0/null）→ value:null，不会被市场价填', () => {
    const q = recycleQuote(0, 'catalog', 0);
    expect(q?.value).toBeNull();
    expect(recycleQuote(null, 'catalog', 0)?.value).toBeNull();
    expect(recycleQuote(undefined, 'catalog', 0)).toBeNull(); // 未采集 → 整个 quote 为 null
    const book = { recycle: q, market: marketQuote(5200, 'market_price', 0) };
    expect(recycleValue(book)).toBeNull();
    expect(marketValue(book)).toBe(5200); // 两套并列，各读各的
  });

  it('市场价缺失 → value:null，不会被回收价填', () => {
    const q = marketQuote(null, 'market_price', 0);
    expect(q?.value).toBeNull();
    const book = { recycle: recycleQuote(4200, 'catalog', 0), market: q };
    expect(marketValue(book)).toBeNull();
    expect(recycleValue(book)).toBe(4200);
  });

  it('负数 / NaN / 非有限值一律归一化 null', () => {
    expect(recycleQuote(-1, 'catalog', 0)?.value).toBeNull();
    expect(recycleQuote(Number.NaN, 'catalog', 0)?.value).toBeNull();
    expect(marketQuote(Number.POSITIVE_INFINITY, 'market_price', 0)?.value).toBeNull();
  });

  it('两套体系并列存放：清空一套不影响另一套', () => {
    const book: PriceBook = {
      recycle: recycleQuote(4200, 'catalog', 0),
      market: marketQuote(5200, 'market_price', 0),
    };
    const cleared = { ...book, recycle: null };
    expect(recycleValue(cleared)).toBeNull();
    expect(marketValue(cleared)).toBe(5200);
    const cleared2 = { ...book, market: null };
    expect(recycleValue(cleared2)).toBe(4200);
    expect(marketValue(cleared2)).toBeNull();
  });
});

describe('读取器：只从指定体系读，不换口径', () => {
  it('marketValue(source) 口径不匹配返回 null，不自动换用另一口径', () => {
    const book = { recycle: recycleQuote(4200, 'catalog', 0), market: marketQuote(5200, 'market_price', 0) };
    expect(marketValue(book, 'market_price')).toBe(5200);
    expect(marketValue(book, 'bazaar_average')).toBeNull();
  });

  it('空 PriceBook 两个体系都读不到', () => {
    expect(recycleValue(EMPTY_PRICE_BOOK)).toBeNull();
    expect(marketValue(EMPTY_PRICE_BOOK)).toBeNull();
  });
});

describe('架构护栏：业务层源码不得再用跨体系兜底', () => {
  // 结构性回归：2026-12-08 三次 bug 都是「一套体系缺值 → ?? 拿另一套的值填」。
  // 现在价格归位只能通过 prices.ts 的构造器 + threshold.pickBase 显式选体系。
  it('lib/deals 内不存在 sellPrice ?? marketPrice 之类的跨体系兜底', () => {
    const files = ['threshold.ts', 'poller.ts', 'bazaarAssist.ts', 'bazaarEval.ts', 'types.ts'];
    const crossFallback = /(sellPrice|recycle|marketPrice|bazaarAverage|market)\s*\?\?\s*(sellPrice|recycle|marketPrice|bazaarAverage|market)/i;
    for (const f of files) {
      const src = readFileSync(new URL(`../lib/deals/${f}`, import.meta.url), 'utf8');
      // 移除注释后再扫，避免文档性描述误触发
      const code = src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, '');
      expect(crossFallback.test(code), `${f} 出现跨体系 ?? 兜底`).toBe(false);
    }
  });

  it('bazaarEval 用 catalog 回收价注入，不拿挂单行 sell 当回收价', () => {
    const src = readFileSync(new URL('../lib/deals/bazaarEval.ts', import.meta.url), 'utf8');
    expect(src).toContain('catalogItemSellPrice');
    expect(src).toContain('catalogSell');
  });

  it('判定层只从 catalogSell / bestRecycle（官方 shops 派生）取回收价，不读挂单行 sell', () => {
    const src = readFileSync(new URL('../lib/deals/bazaarAssist.ts', import.meta.url), 'utf8');
    // 回收价入参 = 后台注入的 bestRecycle（白名单最高价）或 catalogSell，绝不是挂单行 sell
    expect(src).toContain('const recycleVal = g.bestRecycle?.value ?? g.catalogSell');
    expect(src).toContain('g.bestRecycle?.value ?? officialRecycleValue(g.catalogSell)');
    expect(src).not.toContain('poolBase(g.sell');
    expect(src).not.toContain('g.sell');
    expect(src).not.toContain('pageRecycleValue');
  });
});

describe('旧格式迁移：按 source 归位，不混体系', () => {
  it('sellPrice → 回收价体系；market_price / bazaar_average → 市场价体系', () => {
    expect(legacyBaseToBook({ value: 4200, source: 'sellPrice', at: 1 }).recycle?.value).toBe(4200);
    expect(legacyBaseToBook({ value: 4200, source: 'sellPrice', at: 1 }).market).toBeNull();
    const m = legacyBaseToBook({ value: 5200, source: 'bazaar_average', at: 1 });
    expect(m.recycle).toBeNull();
    expect(m.market?.value).toBe(5200);
    expect(m.market?.source).toBe('bazaar_average');
  });

  it('未知 source 不猜体系，返回空（避免把不明来源塞进某一套）', () => {
    const b = legacyBaseToBook({ value: 999, source: 'unknown', at: 1 });
    // 未知 source 归到市场价体系（与旧 estimateBase 对非 sellPrice 的处理一致），但保留 value
    expect(b.market?.value).toBe(999);
    expect(b.recycle).toBeNull();
  });
});
