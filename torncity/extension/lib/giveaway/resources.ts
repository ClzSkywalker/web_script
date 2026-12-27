// 普照助手 · 预检资源读取（只读官方 API；提示级，失败不阻断）
// 现金：GET /v2/user/money → money.wallet（钱包现金）；物品：GET /v2/user/inventory 分页聚合可发送件数
//（排除装备中 / 帮派物资）。统一走 lib/core/api.ts 共享限速闸门；最多 4 页（1000 行），不挤占其它模块额度。
// 结论由 model.resourcePrecheckHints 计算；这里只负责取数（无缓存：由 store 按任务 60s 缓存）。
import { API, ApiError } from '../core/api';
import { logger } from '../core/log';

const log = logger('giveaway');

const INV_PAGE = 250;
/** 提示级预检的库存分页硬上限：1000 行足够覆盖正常库存，防止异常响应无限翻页 */
const INV_MAX_PAGES = 4;

export type ResourceFetchResult<T> =
  | { ok: true; value: T }
  | { ok: false; noKey?: boolean };

function asObj(v: unknown): Record<string, unknown> | null {
  return v !== null && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : null;
}

function isNoKey(e: unknown): boolean {
  return e instanceof ApiError && e.kind === 'NO_KEY';
}

/** 读钱包现金（/user/money 的 money.wallet）；任何失败返回原因且不抛，界面静默不提示 */
export async function fetchWalletCash(): Promise<ResourceFetchResult<number>> {
  try {
    const json = await API.v2('/user/money');
    const money = asObj(json.money);
    const wallet = Number(money?.wallet);
    if (!Number.isFinite(wallet) || wallet < 0) return { ok: false };
    return { ok: true, value: wallet };
  } catch (e) {
    const noKey = isNoKey(e);
    log.info('预检现金读取失败（不阻断）', noKey ? '未配置 API key' : (e as Error)?.message ?? '');
    return noKey ? { ok: false, noKey: true } : { ok: false };
  }
}

interface InvRow { id: number; amount: number; equipped: boolean; factionOwned: boolean }

/** 库存响应行归一（兼容 { inventory: { items } } 与裸 { items }；只留 id>0 / amount>0） */
export function parseInventoryRows(raw: unknown): InvRow[] {
  const obj = asObj(raw);
  if (!obj) return [];
  const inv = asObj(obj.inventory) ?? obj;
  const list = Array.isArray(inv.items) ? inv.items : [];
  const out: InvRow[] = [];
  for (const it of list) {
    const o = asObj(it);
    if (!o) continue;
    const id = Number(o.id);
    const amount = Number(o.amount);
    if (!Number.isSafeInteger(id) || id <= 0) continue;
    if (!Number.isFinite(amount) || amount <= 0) continue;
    out.push({ id, amount: Math.floor(amount), equipped: o.equipped === true, factionOwned: o.faction_owned === true });
  }
  return out;
}

/** 读可发送库存：itemId → 件数（排除装备中 / 帮派物资）；失败 / 无 key / 空响应返回原因，不抛 */
export async function fetchSendableInventory(): Promise<ResourceFetchResult<Record<string, number>>> {
  try {
    const totals: Record<string, number> = {};
    for (let page = 0; page < INV_MAX_PAGES; page += 1) {
      const json = await API.v2(`/user/inventory?limit=${INV_PAGE}&offset=${page * INV_PAGE}`);
      const rows = parseInventoryRows(json);
      if (page === 0 && rows.length === 0) return { ok: false };   // 响应结构不符：宁可不提示，不误报库存 0
      for (const r of rows) {
        if (r.equipped || r.factionOwned) continue;
        const id = String(r.id);
        totals[id] = (totals[id] ?? 0) + r.amount;
      }
      if (rows.length < INV_PAGE) break;
    }
    return { ok: true, value: totals };
  } catch (e) {
    const noKey = isNoKey(e);
    log.info('预检库存读取失败（不阻断）', noKey ? '未配置 API key' : (e as Error)?.message ?? '');
    return noKey ? { ok: false, noKey: true } : { ok: false };
  }
}
