// 经济收益模块 · 图标地址（纯查表，无网络）
// 物品图：上千张，按官方 id 规则热链（`images/items/{id}/medium.png`），不打包。
// 股票图：只有 35 张、URL 由官方目录直给（不是 id 规则），已经由 scripts/fetch-stock-logos.mjs
//         落到 `public/data/catalog/stock-logos/`，运行时读本地文件（离线可显示，也不依赖 torn.com 图片域）。
import { STOCK_ITEM_BASE, stockIdOfItem } from './types';
import { stockLogoUrl } from '../catalog/stockLogo';

/** 物品（正数 id）的官方图标：Torn 展示资源，非请求接口 */
export const itemIconUrl = (itemId: number): string => `https://www.torn.com/images/items/${itemId}/medium.png`;

/** 股票 id → 本地 logo 地址；没有 logo 返回 undefined（模板里退化回「股」字徽标） */
export const stockLogo = (stockId: unknown): string | undefined => stockLogoUrl(stockId) ?? undefined;

/** 物品 id → 本地股票 logo：只有股票负号段有本地图，点数（-1）/ 普通物品返回 undefined */
export const stockLogoOfItem = (itemId: unknown): string | undefined => {
  const n = Number(itemId);
  return Number.isFinite(n) && n <= STOCK_ITEM_BASE ? stockLogo(stockIdOfItem(n)) : undefined;
};
