// 股票 logo（lib/economy/icons.ts + lib/catalog/stockLogo.ts）的回归测试。
// 口径：官方 /v2/torn/stocks 每条带 images.logo（SVG），由 scripts/fetch-stock-logos.mjs 下到
// public/data/catalog/stock-logos/；运行时走本地文件，不请求 torn.com 图片域（与物品图的 id 规则热链分开）。
import { describe, expect, it } from 'vitest';
import { existsSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { getCatalog } from '../lib/catalog';
import { stockLogo, stockLogoOfItem } from '../lib/economy/icons';
import { itemName } from '../lib/economy/names';
import { isStockItem, stockIdOfItem, stockItemId, POINTS_ITEM_ID } from '../lib/economy/types';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');

/**
 * 本地路径（测试环境没有 chrome.runtime，stockLogo 退化回扩展根相对的 `/data/catalog/…`）→ 磁盘绝对路径。
 * 扩展根在仓库里是 `public/`（wxt 把 public 原样拷进包根），所以中间要补一层。
 */
const onDisk = (path: string) => join(ROOT, 'public', path.replace(/^\//, ''));

const stocks = () => {
  const c = getCatalog();
  if (!c) throw new Error('固定信息表未装载：检查 tests/setup.catalog.ts');
  return c.allStocks();
};

describe('股票 logo · 本地文件', () => {
  it('35 只股票的 logo 全部在包里，且正文是 SVG（不是 404 页 / HTML）', () => {
    const missing: string[] = [];
    for (const s of stocks()) {
      // 用运行时的同一套解析（stockLogo → 文件名规则），而不是从 URL 再拼一遍：
      // 官方目录里有只 PRN，落到 Windows 上会撞设备名，实际请求的是 `PRN_.svg`。
      const path = stockLogo(s.id);
      if (!path) { missing.push(`${s.acronym ?? s.id}：官方目录没给 logo`); continue; }
      const file = onDisk(path);
      if (!existsSync(file)) { missing.push(`${s.acronym ?? s.id}：缺 ${path}`); continue; }
      const text = readFileSync(file, 'utf8');
      if (!/^\s*(<\?xml|<svg)/i.test(text)) missing.push(`${s.acronym ?? s.id}：${path} 不是 SVG`);
    }
    expect(missing, missing.join('\n')).toEqual([]);
    expect(stocks().length).toBe(35);
  });
});

describe('股票 logo · 路径解析', () => {
  it('股票 id → 本地 logo 路径（文件名取官方 logo URL 的 basename）', () => {
    expect(stockLogo(1)).toBe('/data/catalog/stock-logos/TSB.svg');
    expect(stockLogo(16)).toBe('/data/catalog/stock-logos/SYM.svg');
    for (const s of stocks()) {
      const url = stockLogo(s.id);
      if (url == null) throw new Error(`股票 ${s.id} 没有本地 logo`);
      expect(existsSync(onDisk(url)), `${s.acronym} 的本地文件不存在：${url}`).toBe(true);
    }
  });

  it('物品 id（股票负号段）→ 同一个本地 logo；点数 / 普通物品 / 未知股票返回 undefined', () => {
    expect(stockLogoOfItem(stockItemId(1))).toBe('/data/catalog/stock-logos/TSB.svg');
    expect(isStockItem(stockItemId(1))).toBe(true);
    expect(stockIdOfItem(stockItemId(1))).toBe(1);
    expect(stockLogoOfItem(POINTS_ITEM_ID)).toBeUndefined();
    expect(stockLogoOfItem(206)).toBeUndefined();
    expect(stockLogo(9999)).toBeUndefined();
  });

  it('股票行名字与 logo 同时可用：`股` 字徽标只在查不到时兜底', () => {
    // 物品账里股票行的名字走 itemName(负号 id)，logo 走 stockLogoOfItem(同一个 id)
    const itemId = stockItemId(5);
    expect(itemName(itemId)).toBe('Insured On Us');   // 物品账显示官方全名，缩写（IOU）只在分红明细里
    expect(stockLogoOfItem(itemId)).toBe('/data/catalog/stock-logos/IOU.svg');
  });
});
