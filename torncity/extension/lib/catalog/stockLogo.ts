// 固定信息查询模块 · 股票 logo 的本地路径（纯查表，不请求）
// 官方 `/v2/torn/stocks` 每条股票都带 `images.logo`（`…/stock-market/logos/TSB.svg`），
// 由 `scripts/fetch-stock-logos.mjs` 逐只下到 `public/data/catalog/stock-logos/`，文件名取 URL 的 basename。
// 落盘而不是热链的理由：股票 logo 不是 id 规则、只有 35 张，落盘后离线（本地预览 / 断网）也能显示；
// 物品图上千张，继续走 `images/items/{id}/medium.png` 的 id 规则热链，不打包。
// 查不到（目录没生成 / 这只股没 logo）返回 null，调用方退化为「股」字徽标，不显示破图。
import { catalogStock } from './store';

const DIR = 'data/catalog/stock-logos';

// Windows 把 CON / PRN / AUX / NUL / COM1-9 / LPT1-9 当设备名，带任何扩展名都不认——
// 官方目录里有只股就叫 PRN，`PRN.svg` 在 Windows 上连 git 都 index 不了（open 到的是打印机）。
// 落盘时统一加下划线（`PRN_.svg`），这里按同一规则拼路径，见 scripts/fetch-stock-logos.mjs。
const RESERVED = /^(con|prn|aux|nul|com[1-9]|lpt[1-9])$/i;
const safeName = (name: string): string => {
  const dot = name.indexOf('.');
  const stem = dot === -1 ? name : name.slice(0, dot);
  if (!RESERVED.test(stem)) return name;
  return dot === -1 ? `${name}_` : `${stem}_${name.slice(dot)}`;
};

/** 扩展包内的 logo 相对路径；查不到返回 null */
export function stockLogoPath(stockId: unknown): string | null {
  const url = catalogStock(stockId)?.logo;
  if (!url) return null;
  const name = String(url).split('?')[0].split('/').pop();
  return name ? `${DIR}/${safeName(name)}` : null;
}

/**
 * 可直接放进 `<img src>` 的地址：扩展环境走 `chrome.runtime.getURL`（扩展根），
 * localhost 预览 / 测试走相对路径——与 lib/catalog/loader.ts 同一套判断。
 */
export function stockLogoUrl(stockId: unknown): string | null {
  const path = stockLogoPath(stockId);
  if (!path) return null;
  const runtime = (globalThis as { chrome?: { runtime?: { getURL(p: string): string } } }).chrome?.runtime;
  return runtime?.getURL ? runtime.getURL(path) : `/${path}`;
}
