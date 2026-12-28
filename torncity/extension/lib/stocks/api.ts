// 股票域 · 官方只读接口封装（I/O）。全部经 lib/core/api.ts（限速 + key 注入 + 错误分类）。
// 端点与实测字段：docs/股票/需求文档.md §2 / §10；技术文档 §3.1。
import { API } from '../core/api';
import { parseMarket, parseStockDetail } from './market';
import { parseUserMoney, parseUserStocks } from './holdings';
import { parseBankRates } from './bank';
import type { BankRate, StockDetail, StockRow, UserMoney, UserStock } from './types';

/** /v2/torn/stocks（Public）→ 35 条快照；空响应视为失败（不把空快照写进缓存） */
export async function fetchMarket(): Promise<StockRow[]> {
  const j = await API.v2('/torn/stocks');
  const rows = parseMarket(j);
  if (!rows.length) throw new Error('/torn/stocks 未返回有效股票');
  return rows;
}

/** /v2/torn/{id}/stocks（Public）→ 单股 + 六窗口 + 1 小时分钟线 */
export async function fetchStockDetail(id: number): Promise<StockDetail> {
  const j = await API.v2(`/torn/${encodeURIComponent(String(id))}/stocks`);
  const d = parseStockDetail(id, j);
  if (!d) throw new Error(`股票 #${id} 详情为空`);
  return d;
}

/** /v2/user/stocks（Limited user:stocks）→ 我的持仓（空数组是合法结果） */
export async function fetchUserStocks(): Promise<UserStock[]> {
  const j = await API.v2('/user/stocks');
  return parseUserStocks(j);
}

/** /v2/torn/bank（Public）→ 各期限基础 APR */
export async function fetchBankRates(): Promise<BankRate[]> {
  const j = await API.v2('/torn/bank');
  const rates = parseBankRates(j);
  if (!rates.length) throw new Error('/torn/bank 未返回有效利率');
  return rates;
}

/** /v2/user/merits（Minimal）→ 原始 JSON（交 bank.bankMeritLevel 取 id=7 等级） */
export async function fetchUserMerits(): Promise<unknown> {
  const j = await API.v2('/user/merits');
  if (!j || typeof j !== 'object' || !(j as { merits?: unknown }).merits) throw new Error('/user/merits 响应为空');
  return j;
}

/** /v2/user/money（Limited）→ 钱包 + 定存（本金 = amount − profit） */
export async function fetchUserMoney(): Promise<UserMoney> {
  const j = await API.v2('/user/money');
  const m = parseUserMoney(j);
  if (!m) throw new Error('/user/money 响应为空');
  return m;
}
