// 扫货域 · 去重状态机（纯函数，Node 可测）—— 需求 F6 / D9/D10/D16/D17 / 技术文档 §7
// 去重键 = 物品 × 卖家；每个卖家把全部挂单聚合后判定（D21 全买口径），价格口径 = 该卖家最低单价。
// 状态与事件只由 deals_seen 记录驱动，不依赖轮询连续性（SW 休眠、跨天恢复后按现状继续判定）。
//
// 可见窗口偏差（v0.17.0 记录）：触发层完整查询用 limit=10（最便宜 10 条，官方限额 60/分 vs 默认页 15/分）。
// 已提示卖家跌出最便宜 10 名按 gone 处理（sold.out 只入流水不通知）——机会已被更便宜的挂单取代，口径成立。
// 聚合同样只在这 10 条内做：卖家被窗口截断时合计数量偏小，可能凑不够门槛（已知限制，技术文档 §11）。
import { evaluateGroup, groupBySeller, type ResolvedThresholds } from './threshold';
import type { DealsSeen } from './types';

export interface DedupRow {
  sellerId: number;
  sellerName: string;
  qty: number;
  price: number;
  /** listings.last_checked（Unix 秒） */
  checkedAt: number;
}

export interface DedupCtx {
  itemId: number;
  /** 本轮实时基准价（A = 内置表 sellPrice；B = weav3r 返回的 market_price / bazaar_average） */
  base: number | null;
  /** 特殊折价（discountVsBase）专用基准 = 全地点最高回收价（含 vendor）；其余为空 */
  specialBase?: number | null;
  thresholds: ResolvedThresholds;
  ignoredSellers: number[];
  flickerMs: number;
  staleMs: number;
  dropMs: number;
}

export type DedupDraftType = 'alert.new' | 'alert.drop' | 'sold.out';

export interface DedupDraft {
  type: DedupDraftType;
  sellerId?: number;
  sellerName?: string;
  /** 卖家最低单价 */
  price?: number;
  /** 卖家合计数量 */
  qty?: number;
  /** 全买总利润 */
  profit?: number;
  pct?: number;
  /** 特殊价值过滤命中（价格/折价规则，独立于利润门槛） */
  specialHit?: boolean;
  /** 触发行的数据时点（Unix 秒） */
  checkedAt?: number;
}

export interface DedupResult {
  events: DedupDraft[];
  /** 需要落库的记录（present 的刷新 + 状态变化 + 对账 gone） */
  writes: DealsSeen[];
  /** 冷启动基线轮（D17）：本轮只写基线不产事件 */
  baseline: boolean;
}

/** 状态机入口：rows = 本轮完整查询的挂单行，records = 该物品现有 deals_seen */
export function runDedup(ctx: DedupCtx, rows: DedupRow[], records: DealsSeen[], nowMs: number): DedupResult {
  const events: DedupDraft[] = [];
  const writes = new Map<number, DealsSeen>();
  const byId = new Map(records.map((r) => [r.sellerId, r]));
  const ignored = new Set(ctx.ignoredSellers);

  // ① 行预处理：过滤空卖家 / 屏蔽卖家 / 超时行（>30min 丢弃该行，对账按 gone）
  const kept = rows.filter((r) => {
    if (!Number.isFinite(r.sellerId) || r.sellerId <= 0 || ignored.has(r.sellerId)) return false;
    return nowMs - r.checkedAt * 1000 <= ctx.dropMs;
  });

  // ② 按卖家聚合（D21）：同卖家多行合计数量与成本，价格取最低单价；
  //    任一行超 staleMs → 整组只标灰不产事件（合计里含可能已不在的件，保守不提示）
  const present = groupBySeller(kept).sort(
    (a, b) => a.metrics.minPrice - b.metrics.minPrice || (a.sellerId as number) - (b.sellerId as number),
  );
  const presentIds = new Set(present.map((g) => g.sellerId as number));

  // 冷启动基线轮：物品完全没有去重记录时，本轮只写基线（D17）
  const baseline = records.length === 0;

  // ③ 逐卖家判定（按最低单价升序，事件顺序稳定）
  for (const g of present) {
    const sellerId = g.sellerId as number;
    const sellerName = g.sellerName ?? `#${sellerId}`;
    const price = g.metrics.minPrice;
    const checkedAt = g.checkedAt;
    const stale = nowMs - g.oldestCheckedAt * 1000 > ctx.staleMs;
    const seen = byId.get(sellerId);
    const ev = evaluateGroup(g.metrics, ctx.base, ctx.thresholds, ctx.specialBase ?? null);
    const draft = (type: DedupDraftType): DedupDraft => ({
      type, sellerId, sellerName, price, qty: ev.qty, profit: ev.profit, pct: ev.pct,
      specialHit: ev.specialHit, checkedAt,
    });
    const keep = (patch: Partial<DealsSeen>): DealsSeen => {
      const next: DealsSeen = {
        itemId: ctx.itemId, sellerId, sellerName,
        state: 'active', lastPrice: price,
        lastAlertedAt: seen?.lastAlertedAt ?? 0, lastSeenAt: nowMs,
        ...patch,
      };
      if (next.state === 'active') next.goneAt = undefined;
      writes.set(sellerId, next);
      return next;
    };

    if (baseline) { keep({}); continue; }                              // 基线轮：只记录，不产事件
    if (stale) {                                                       // 过期组：在场但不产事件
      if (seen) keep({ state: seen.state, lastPrice: seen.lastPrice, lastAlertedAt: seen.lastAlertedAt, goneAt: seen.goneAt });
      continue;
    }
    if (!seen) {                                                       // 新卖家（从未提示过）
      if (ev.notify) {
        keep({ lastPrice: price, lastAlertedAt: nowMs });
        events.push(draft('alert.new'));
      }
      continue;                                                        // 未达标的新卖家不写记录：将来首次达标 = alert.new（语义正确）
    }
    if (seen.state === 'active') {                                     // 老卖家：价格未变或上升 → 静默（F6 #3）
      if (price < seen.lastPrice && ev.notify) {                       // 降价且仍达标 → 重提示（D10；涨价后回落原价不重提）
        keep({ lastPrice: price, lastAlertedAt: nowMs });
        events.push(draft('alert.drop'));
      } else {
        keep({ lastPrice: seen.lastPrice, lastAlertedAt: seen.lastAlertedAt });   // 涨价不更新 lastPrice
      }
      continue;
    }
    // state=gone：再现
    const flickerOk = (nowMs - (seen.goneAt ?? 0)) <= ctx.flickerMs && price === seen.lastPrice;
    if (flickerOk) { keep({ lastPrice: seen.lastPrice, lastAlertedAt: seen.lastAlertedAt }); continue; }   // 防闪烁（D16）
    if (ev.notify) {                                                   // 超时再现或价格不同且仍达标 → 新机会
      keep({ lastPrice: price, lastAlertedAt: nowMs });
      events.push(draft('alert.new'));
      continue;
    }
    keep({ state: 'gone', goneAt: seen.goneAt, lastPrice: seen.lastPrice, lastAlertedAt: seen.lastAlertedAt });   // 再现但未达标：保持 gone
  }

  // ④ 对账：上轮 active 的卖家本轮不在场（fresh 行里找不到）→ gone + sold.out（只入流水，不通知）
  if (!baseline) {
    for (const seen of records) {
      if (seen.state !== 'active' || presentIds.has(seen.sellerId)) continue;
      writes.set(seen.sellerId, { ...seen, state: 'gone', goneAt: nowMs, lastSeenAt: nowMs });
      events.push({ type: 'sold.out', sellerId: seen.sellerId, sellerName: seen.sellerName, price: seen.lastPrice });
    }
  }

  return { events, writes: [...writes.values()], baseline };
}
