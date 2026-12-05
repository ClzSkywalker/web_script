// 飞花域 · 行程规划器（纯函数，Node 可单测）
//
// 口径来源：
//   · 候选池与单件利润 —— 参考脚本 Torn Oracle: Travel v2.6.17 的 prepare()
//     （候选 = 每国 /shop 在售物品；利润 = max(商店收价, 玩家价 × (1−haircut)) − 商店买价）
//   · 补货窗口与落地概率 —— 服务端 /forecasts 的 upcoming[].anchors（线性插值，不外推）
//   · 排程 —— 本模块自己写的时间轴 DP（D20），不是脚本的「逐趟贪心 + 3 层预演」：
//     旧实现看 3 趟、按 $/分 砍前 8，等待只是补货窗口开点的副产品；现在「等多久」
//     是一条普通转移，三种等待模式（立即出发 / 利润优先 / 平衡）只是它的参数。
// 需求见 docs/飞花/需求文档.md §5 B 档。
import { marginPerItem, type ForecastBatch, type SellCfg, type Shop, type ShopItem } from './model';

/** 药品冷却超时容差默认值：回城晚于冷却结束 30 分钟内仍算赶上吃药 */
export const DEFAULT_DOSE_GRACE_MS = 30 * 60_000;
export const MIN_HIT = 0.05;
export const MAX_SORTIES = 64;
/** 「单趟推荐」列几条：不按国家收敛，够买不起时往下挑就行 */
export const MAX_ONE_OPTIONS = 10;
/** 排序切换要真的换前十（不是把同一批 10 条换个顺序）：存一份更大的合格池，前端按当前排序再切 */
export const MAX_ONE_POOL = 96;
/** 每个（物品, 窗口）最多保留几个落地点：早落地把握低、晚落地时间短，利润不是单调的 */
export const MAX_LANDINGS_PER_WINDOW = 5;
/** 全日行程的 DP 每一步最多把多少条候选拿来比，防组合爆炸（按利润取前 N）；「单趟推荐」不截断，见 candidatesFrom */
export const MAX_CANDS_PER_STEP = 96;
/** 平衡档：等 1 分钟要能抵掉「当前最好 $/分」的这个比例，才值得等 */
export const BALANCED_IDLE_SHARE = 0.3;

/** 等待策略：立即出发 / 利润优先 / 平衡 */
export type WaitMode = 'now' | 'profit' | 'balanced';

export interface PlanWindow {
  start: number;
  end: number;
  wait: boolean;
  anchors: Array<{ at: number; hit: number; shelf: number | null }>;
}

export interface PlanPrep {
  country: string;
  itemId: number;
  name: string;
  type: string;
  cost: number;
  /** 官方回收：城市商店收价；该店不收这件时 null */
  cityPrice: number | null;
  /** 市场价（玩家挂单，滞后、不保证成交） */
  marketPrice: number;
  /** 每件利润（调用方按卖价口径算好） */
  margin: number;
  stockQty: number;
  inStockNow: boolean;
  flightMs: number;
  windows: PlanWindow[];
  selloutAt: number | null;
}

export interface PlanCfg {
  now: number;
  cash: number | null;
  capacity: number;
  extraSlots: number;
  extraType: string;
  endTime: number;
  /** 等待策略，默认 profit */
  waitMode?: WaitMode;
  /** 两次出发之间最多等多久（ms）；now 模式忽略。默认 30 分钟 */
  maxWaitMs?: number;
  /** 判决门槛：落地时还有货的概率，默认 MIN_HIT（调用方通常传 landing_target） */
  minHit?: number;
  /** 药品冷却结束时刻（ms）；null = 不按冷却排 */
  doseClearAt: number | null;
  /** 最多为冷却等多久再出发（ms） */
  maxDrugWaitMs: number;
  /** 回城比冷却结束晚多少还认（ms）：超时容差，省略时用 DEFAULT_DOSE_GRACE_MS */
  doseGraceMs?: number;
  /** 末趟允许只去不回 */
  endAbroad?: boolean;
}

export interface Leg {
  country: string;
  itemId: number;
  itemName: string;
  kind: 'in-stock' | 'restock';
  depart: number;
  land: number;
  homeAgain: number;
  units: number;
  /** 这一趟的本金 = 件数 × 商店买价（要带的现金） */
  cost: number;
  /** 单价三档：买入 / 官方回收 / 市场价 */
  buyPrice: number;
  cityPrice: number | null;
  marketPrice: number;
  profit: number;
  hit: number;
  /** 每分钟收益 = 利润 ÷ 这趟占用的分钟（不含等待） */
  ppm: number;
  /** 起飞前在家等了多久（ms）：DP 选这条就是为了等它 */
  idleMs: number;
  /** 落地后要等到的补货起点；无则 null */
  restockAt: number | null;
  wait: boolean;
  oneWay: boolean;
}

/** 已被前面几趟买走多少（country|itemId → 件数），用于避免同一批货被重复计算 */
export type Taken = Map<string, number>;

const EMPTY_TAKEN: Taken = new Map();

const keyOf = (country: string, itemId: number): string => country + '|' + itemId;

// 下面四个小工具只按口径自己实现（行李上限、三道上限取最小、锚点插值、窗口定位），
// 不照参考脚本的表达式写——参考脚本是 GPL-3.0-only，本模块只借它的数据契约与算法口径（需求 §13）。

/** 行李能装几件：容量，物品类型正好对口公司额外格时再加上额外格；负数与小数一律抹平 */
export function bagFor(prep: PlanPrep, cfg: PlanCfg): number {
  const sameType = (prep.type || '') === cfg.extraType;
  const slots = cfg.capacity + (sameType && cfg.extraSlots > 0 ? cfg.extraSlots : 0);
  return Math.max(0, Math.trunc(slots));
}

/** 能买几件 = 行李、货架现货、现金付得起的件数三者取最小（后两者未知就不设这道上限），至少 0 */
export function unitsFor(prep: PlanPrep, cfg: PlanCfg, cash: number | null, stockCap: number | null): number {
  const caps: number[] = [bagFor(prep, cfg)];
  if (stockCap != null && stockCap >= 0) caps.push(stockCap);
  const affordable = cash != null && prep.cost > 0 ? Math.floor(cash / prep.cost) : null;
  if (affordable != null) caps.push(affordable);
  return Math.max(0, Math.trunc(Math.min(...caps)));
}

/**
 * 某一刻的落地概率与剩余库存：夹在前后两个锚点之间，按时间比例线性插值。
 * 两端之外一律取端点（不外推，与服务端 at_landing 同口径）；任一端库存未知，结果也按未知算。
 */
export function sampleAt(win: PlanWindow, at: number): { hit: number; shelf: number | null } | null {
  const pts = win.anchors;
  if (!pts || pts.length === 0) return null;

  const first = pts[0];
  const last = pts[pts.length - 1];
  if (at <= first.at) return { hit: first.hit, shelf: first.shelf };
  if (at >= last.at) return { hit: last.hit, shelf: last.shelf };

  // 锚点按时间升序：找到第一个不早于 at 的锚点，它与前一个就是夹住 at 的一对
  let right = 1;
  while (right < pts.length - 1 && pts[right].at < at) right += 1;
  const before = pts[right - 1];
  const after = pts[right];
  const duration = after.at - before.at;
  if (duration <= 0) return { hit: before.hit, shelf: before.shelf };
  const progress = (at - before.at) / duration;
  const blend = (from: number, to: number): number => from + (to - from) * progress;
  return {
    hit: blend(before.hit, after.hit),
    shelf: before.shelf == null || after.shelf == null ? null : blend(before.shelf, after.shelf),
  };
}

/** 这一刻落在哪个补货窗口里（左闭右开）；哪个都不在就返回 null */
export function windowAt(prep: PlanPrep, at: number): PlanWindow | null {
  return prep.windows.find((w) => w.start <= at && at < w.end) ?? null;
}

interface Cand {
  prep: PlanPrep;
  win: PlanWindow;
  kind: Leg['kind'];
  depart: number;
  land: number;
  homeAgain: number;
  units: number;
  /** 这一趟的本金 = 件数 × 商店买价（要带的现金） */
  cost: number;
  /** 单价三档：买入 / 官方回收 / 市场价 */
  buyPrice: number;
  cityPrice: number | null;
  marketPrice: number;
  profit: number;
  hit: number;
  wait: boolean;
  restockAt: number | null;
  oneWay: boolean;
}

function idleCapMs(cfg: PlanCfg): number {
  return cfg.waitMode === 'now' ? 0 : Math.max(0, cfg.maxWaitMs ?? 30 * 60_000);
}

/** 某个落地点能不能成一趟；一切不合法的原因都在这里落成 null */
function candFromLanding(
  prep: PlanPrep, kind: Leg['kind'], win: PlanWindow, t: number, land: number,
  oneWay: boolean, cfg: PlanCfg, taken: Taken, floor: number,
): Cand | null {
  const depart = land - prep.flightMs;
  if (depart < t) return null;
  if (land < win.start || land >= win.end) return null;

  const homeAgain = oneWay ? land : (win.wait ? win.end : land) + prep.flightMs;
  if (homeAgain > cfg.endTime) return null;

  // 药品冷却：出发早于冷却结束、回城又晚于「冷却结束 + 容差」→ 这趟会误掉吃药；
  // 容差内（默认 30 分钟）的迟到认，否则冷却只剩十几分钟时所有趟都会被排掉
  if (cfg.doseClearAt !== null && depart < cfg.doseClearAt
      && homeAgain > cfg.doseClearAt + (cfg.doseGraceMs ?? DEFAULT_DOSE_GRACE_MS)) return null;

  const s = sampleAt(win, land);
  if (!s || s.hit < floor) return null;            // 判决门槛：落地时还有货的概率
  if (prep.selloutAt !== null && prep.selloutAt <= land) return null;

  let stock = s.shelf === null ? null : Math.max(1, Math.round(s.shelf));
  let hit = s.hit;
  const already = taken.get(keyOf(prep.country, prep.itemId)) || 0;
  if (already > 0 && stock !== null) {
    const remaining = stock - already;
    if (remaining < 1) return null;                // 这批货已经被前面的趟买走了
    hit *= remaining / stock;                      // 剩得越少，还赶上的概率越低（脚本同口径）
    stock = remaining;
  }

  const units = unitsFor(prep, cfg, cfg.cash, stock);
  if (units <= 0) return null;
  return {
    prep, win, kind, depart, land, homeAgain, units, hit,
    cost: units * prep.cost,
    buyPrice: prep.cost, cityPrice: prep.cityPrice, marketPrice: prep.marketPrice,
    profit: hit * units * prep.margin,
    wait: win.wait, restockAt: win.wait ? win.start : null, oneWay,
  };
}

/**
 * 从时刻 t 出发的所有合法趟。
 *
 * 补货窗口的**每个锚点**都是候选落地点：早落地把握低、晚落地占用时间短，
 * 「等它 30 分钟把把握熬上来」就是在这里变成一个真选项的（D20）。
 *
 * `keep`：按利润只留前 keep 条。DP 每一步都要过一遍候选，不截会组合爆炸，所以全日行程用默认值；
 * 「单趟推荐」是按 $/分 等口径排名的，必须传 Infinity——按利润预截断会把「利润垫底但 $/分 最高」
 * 的趟在排序之前就扔掉（D30）。
 */
function candidatesFrom(
  t: number, preps: PlanPrep[], cfg: PlanCfg, taken: Taken, floor: number,
  keep: number = MAX_CANDS_PER_STEP,
): Cand[] {
  const cap = idleCapMs(cfg);
  const out: Cand[] = [];
  const terminals = cfg.endAbroad ? [false, true] : [false];

  for (const prep of preps) {
    const earliest = t + prep.flightMs;
    for (const oneWay of terminals) {
      if (prep.inStockNow && prep.stockQty > 0) {
        const win: PlanWindow = {
          start: t, end: earliest + 1, wait: false,
          anchors: [{ at: t, hit: 1, shelf: prep.stockQty }],
        };
        const c = candFromLanding(prep, 'in-stock', win, t, earliest, oneWay, cfg, taken, floor);
        if (c) out.push(c);
      }

      for (const win of prep.windows) {
        if (win.end <= earliest) continue;
        const open = Math.max(win.start, earliest);
        const landings = new Set<number>([open]);
        for (const a of win.anchors) if (a.at >= open && a.at < win.end) landings.add(a.at);

        const here: Cand[] = [];
        for (const land of landings) {
          const c = candFromLanding(prep, 'restock', win, t, land, oneWay, cfg, taken, floor);
          if (c) here.push(c);
        }
        here.sort((a, b) => b.profit - a.profit);
        out.push(...here.slice(0, MAX_LANDINGS_PER_WINDOW));
      }

      // 药品冷却点起飞：冷却一结束就动身
      if (cfg.doseClearAt !== null && cfg.doseClearAt > t && cfg.doseClearAt - t <= cfg.maxDrugWaitMs) {
        const land = cfg.doseClearAt + prep.flightMs;
        if (prep.inStockNow && prep.stockQty > 0) {
          const win: PlanWindow = {
            start: cfg.doseClearAt, end: land + 1, wait: false,
            anchors: [{ at: cfg.doseClearAt, hit: 1, shelf: prep.stockQty }],
          };
          const c = candFromLanding(prep, 'in-stock', win, t, land, oneWay, cfg, taken, floor);
          if (c) out.push(c);
        }
        for (const win of prep.windows) {
          const c = candFromLanding(prep, 'restock', win, t, land, oneWay, cfg, taken, floor);
          if (c) out.push(c);
        }
      }
    }
  }

  const seen = new Set<string>();
  const kept: Cand[] = [];
  for (const c of out) {
    if (c.depart - t > cap + 1) continue;          // 「最多等 N 分钟」硬上限
    const key = keyOf(c.prep.country, c.prep.itemId) + '@' + c.land + (c.oneWay ? '!' : '');
    if (seen.has(key)) continue;
    seen.add(key);
    kept.push(c);
  }
  kept.sort((a, b) => b.profit - a.profit);
  return kept.slice(0, keep);
}

function ppmOf(c: Cand): number {
  return c.profit / Math.max(1, (c.homeAgain - c.depart) / 60_000);
}

function toLeg(c: Cand, t: number): Leg {
  return {
    country: c.prep.country, itemId: c.prep.itemId, itemName: c.prep.name, kind: c.kind,
    depart: c.depart, land: c.land, homeAgain: c.homeAgain, units: c.units,
    cost: c.cost, buyPrice: c.buyPrice, cityPrice: c.cityPrice, marketPrice: c.marketPrice,
    profit: c.profit, hit: c.hit, ppm: ppmOf(c),
    idleMs: Math.max(0, c.depart - t),
    restockAt: c.restockAt, wait: c.wait, oneWay: c.oneWay,
  };
}

/**
 * 排一天：时间轴上的加权区间调度 DP。
 *
 *   best(t) = max over 合法趟 c（depart ≥ t，depart − t ≤ 最多等）
 *               profit(c) + best(home(c)) − λ × 闲置分钟
 *           0（就此收手）
 *
 * 三种等待模式只改两个参数：λ（平衡档 = BALANCED_IDLE_SHARE × 当前最好 $/分）与
 * 「最多等」（now 档 = 0）。所以「现在 A 100/分 vs 等 30 分钟 B 300/分」和
 * 「回家后立刻 C 100/分 vs 等 20 分钟 D 400/分」都是同一个 max 里比总利润（D20）。
 */
export function planDay(preps: PlanPrep[], cfg: PlanCfg): Leg[] {
  const strict = runPlan(preps, cfg);
  if (strict.length) return strict;
  // 严格药品冷却排不出趟时放宽一次（脚本同款兜底）
  if (cfg.doseClearAt !== null) return runPlan(preps, { ...cfg, doseClearAt: null });
  return [];
}

/**
 * 「单趟推荐」的排序口径（D28）：默认按每分钟收益，用户可改。
 * 每种口径都用「利润 → 把握」兜底（下面的 tie）。
 */
export type OneSort = 'ppm' | 'profit' | 'hit' | 'soon' | 'short';

export const ONE_SORTS: { id: OneSort; label: string }[] = [
  { id: 'ppm', label: '每分钟收益' },
  { id: 'profit', label: '单趟利润' },
  { id: 'hit', label: '把握' },
  { id: 'soon', label: '最早起飞' },
  { id: 'short', label: '往返最短' },
];

/** 往返时长（ms）：从起飞到回城，含落地后的买货/等待（单程 = homeAgain 落在落地那一刻） */
export const roundTripMs = (c: { depart: number; homeAgain: number }): number =>
  Math.max(0, c.homeAgain - c.depart);

interface Rankable { profit: number; hit: number; depart: number; homeAgain: number; ppm: number }

/** 任一排序的兜底：同一把尺子先比利润、利润持平比把握 */
function tie(a: Rankable, b: Rankable): number {
  if (Math.abs(b.profit - a.profit) > 1e-9) return b.profit - a.profit;
  return b.hit - a.hit;
}

function compareRank(a: Rankable, b: Rankable, sort: OneSort): number {
  switch (sort) {
    case 'profit': return tie(a, b);
    case 'hit': return Math.abs(b.hit - a.hit) > 1e-9 ? b.hit - a.hit : tie(a, b);
    case 'soon': return a.depart !== b.depart ? a.depart - b.depart : tie(a, b);
    case 'short': {
      const d = roundTripMs(a) - roundTripMs(b);
      return d !== 0 ? d : tie(a, b);
    }
    default: {
      const d = b.ppm - a.ppm;
      return Math.abs(d) > 1e-9 ? d : tie(a, b);
    }
  }
}

/** 按当前排序口径排序（不改原数组）：列表与前端切换排序共用这一份 */
export function rankCandidates<T extends Rankable>(list: T[], sort: OneSort = 'ppm'): T[] {
  return [...list].sort((a, b) => compareRank(a, b, sort));
}

/**
 * 「单趟推荐」的**全部合格选项**，按上面那套口径降序（D25）。
 *
 * 只算这一趟：从 now 起、最多等 `maxWaitMs`，不看后续连锁——用户要的是"现在走这一趟去哪"，
 * 不是一天的连锁（D22）。页面上方的大卡片就是这份里排第 1 的那条，和下面的列表同源；
 * 这里**没有**第二个"挑出推荐趟"的算法，有就有了两把尺子（D30）。
 *
 * 和「候选对照」的区别：那个按国家收敛、一国一行，用来解释"为什么没选这个国家"；
 * 这里不按国家收敛，同一国的不同物品各算一条，因为买不起最贵那件时，用户要的是
 * 「下一件我买得起的」——所以每条都带要带现金。同一个（国家, 物品）只在
 * 落地时刻里留排最前的一次，免得同一批货在列表里重复出现。
 *
 * 药品冷却与全日行程同款：出发早于冷却结束且回城超容差的趟直接不要；严格口径一条都排不出时整轮放宽一次。
 */
export function oneOptions(
  preps: PlanPrep[], cfg: PlanCfg,
  opts: { limit?: number; sort?: OneSort } = {},
): Candidate[] {
  const sort = opts.sort ?? 'ppm';
  const limit = opts.limit ?? MAX_ONE_OPTIONS;
  const row = (c: Cand): Candidate => ({
    country: c.prep.country, itemId: c.prep.itemId, name: c.prep.name, type: c.prep.type, kind: c.kind,
    depart: c.depart, land: c.land, units: c.units, cost: c.cost,
    buyPrice: c.buyPrice, cityPrice: c.cityPrice, marketPrice: c.marketPrice,
    profit: c.profit, ppm: ppmOf(c), hit: c.hit, idleMs: Math.max(0, c.depart - cfg.now),
    homeAgain: c.homeAgain, oneWay: c.oneWay,
  });
  const rank = (withDose: boolean): Candidate[] => {
    const c = withDose ? cfg : { ...cfg, doseClearAt: null };
    const floor = c.minHit ?? MIN_HIT;
    // 同一（国家, 物品）只留一次落地：按当前排序口径挑最好的那一次
    const best = new Map<string, Candidate>();
    for (const x of candidatesFrom(c.now, preps, c, EMPTY_TAKEN, floor, Number.POSITIVE_INFINITY)) {
      const r = row(x);
      const k = keyOf(r.country, r.itemId);
      const cur = best.get(k);
      if (!cur || compareRank(r, cur, sort) < 0) best.set(k, r);
    }
    return rankCandidates([...best.values()], sort);
  };
  const strict = rank(true);
  const list = strict.length ? strict : (cfg.doseClearAt !== null ? rank(false) : []);
  return list.slice(0, Math.max(1, Math.trunc(limit)));
}

type Step = { v: number; pick: Cand | null };

function runPlan(preps: PlanPrep[], cfg: PlanCfg): Leg[] {
  const floor = cfg.minHit ?? MIN_HIT;
  const lambda = cfg.waitMode === 'balanced'
    ? BALANCED_IDLE_SHARE * Math.max(0, ...candidatesFrom(cfg.now, preps, cfg, EMPTY_TAKEN, floor).map(ppmOf), 0)
    : 0;

  const memo = new Map<number, Step>();
  const steps = (t: number): Step => {
    const cached = memo.get(t);
    if (cached) return cached;
    let best: Step = { v: 0, pick: null };
    for (const c of candidatesFrom(t, preps, cfg, EMPTY_TAKEN, floor)) {
      const idleMin = Math.max(0, c.depart - t) / 60_000;
      const v = c.profit - lambda * idleMin + (c.oneWay ? 0 : steps(c.homeAgain).v);
      if (v > best.v + 1e-9) best = { v, pick: c };
    }
    memo.set(t, best);
    return best;
  };

  const legs: Leg[] = [];
  const taken: Taken = new Map();
  let t = cfg.now;
  for (let i = 0; i < MAX_SORTIES; i += 1) {
    const step = steps(t);
    if (!step.pick) break;
    // 库存争用：DP 里不扣（扣了状态就爆炸），重建时按剩余库存重算——近似，见 D20
    const again = candFromLanding(
      step.pick.prep, step.pick.kind, step.pick.win, t, step.pick.land,
      step.pick.oneWay, cfg, taken, floor,
    );
    if (!again || again.units <= 0) break;

    legs.push(toLeg(again, t));
    const key = keyOf(again.prep.country, again.prep.itemId);
    taken.set(key, (taken.get(key) || 0) + again.units);
    t = again.homeAgain;
    if (again.oneWay) break;
  }
  return legs;
}

/** 每个国家的「此刻最优一趟」：给界面解释「为什么排的是这几国」，不参与排程、不扣库存 */
export interface Candidate {
  country: string;
  itemId: number;
  name: string;
  type: string;
  kind: 'in-stock' | 'restock';
  depart: number;
  land: number;
  units: number;
  /** 这一趟的本金 = 件数 × 商店买价 */
  cost: number;
  /** 单价三档：买入 / 官方回收 / 市场价 */
  buyPrice: number;
  cityPrice: number | null;
  marketPrice: number;
  profit: number;
  ppm: number;
  hit: number;
  /** 起飞前要等多久（ms） */
  idleMs: number;
  /** 回城时刻：往返时长 = homeAgain − depart（单程时 homeAgain 就是落地那一刻） */
  homeAgain: number;
  /** 这趟不再回城（停在海外） */
  oneWay: boolean;
}

export function candidatesAt(preps: PlanPrep[], cfg: PlanCfg): Candidate[] {
  const floor = cfg.minHit ?? MIN_HIT;
  // 按国家收敛：一国只留它自己最好的一趟（同一个国家有多件货在飞时不能重复出行）
  const best = new Map<string, Cand>();
  for (const prep of preps) {
    for (const c of candidatesFrom(cfg.now, [prep], cfg, EMPTY_TAKEN, floor)) {
      const cur = best.get(prep.country);
      if (!cur || c.profit > cur.profit) best.set(prep.country, c);
    }
  }
  const out: Candidate[] = [];
  for (const [country, c] of best) {
    out.push({
      country, itemId: c.prep.itemId, name: c.prep.name, type: c.prep.type, kind: c.kind,
      depart: c.depart, land: c.land, units: c.units, cost: c.cost,
      buyPrice: c.buyPrice, cityPrice: c.cityPrice, marketPrice: c.marketPrice, profit: c.profit,
      ppm: ppmOf(c), hit: c.hit, idleMs: Math.max(0, c.depart - cfg.now),
      homeAgain: c.homeAgain, oneWay: c.oneWay,
    });
  }
  return out.sort((a, b) => b.profit - a.profit);
}

/** 合计 */
export function totals(legs: Leg[]): { profit: number; trips: number; homeAt: number | null } {
  return {
    profit: legs.reduce((n, l) => n + l.profit, 0),
    trips: legs.length,
    homeAt: legs.length ? legs[legs.length - 1].homeAgain : null,
  };
}

/**
 * 这趟行程要带的现金。
 *
 * 每趟起飞前在商店付 `cost`，落地卖掉后手上多出 `profit`（卖价 = 买价 + 每件利润），
 * 所以上一趟的利润能垫下一趟的本金：
 *
 *   upFront = max over i（ cost(i) − 前 i−1 趟累计利润 ）
 *
 * `total` 是「一趟都不回款」的合计口径，只用来对照，不是真的要塞进箱子。
 */
export function cashFor(legs: Leg[]): { upFront: number; total: number } {
  let upFront = 0;
  let earned = 0;
  for (const l of legs) {
    upFront = Math.max(upFront, l.cost - earned);
    earned += l.profit;
  }
  return { upFront: Math.max(0, upFront), total: legs.reduce((n, l) => n + l.cost, 0) };
}

export interface PrepOpts extends SellCfg {
  itemTypes?: string[];
  minMargin?: number;
  maxCost?: number;
}

/**
 * 多国版输入：每国一份 `/shop`（在售全量物品）+ 对应 `/forecasts`。
 *
 * 口径与参考脚本 Torn Oracle: Travel v2.6.17 的 prepare() 一致：候选池 = 商店在售物品，
 * 每件利润 = marginPerItem（取高时 = max(商店收价, 玩家价 × (1−haircut)) − 商店买价），
 * 再由调用方用同一份 preps 排程。**不要**退回 `/exports`：那张表是出口合同（59 行、
 * 11 国分布不均），会整批漏掉市场价远高于商店价的货（如英国 Heather 每件 $28.5k），
 * 行程利润会被压低一个数量级（docs/飞花/需求文档.md §5 B0）。
 */
export function prepareFromShops(
  shops: Shop[], batches: ForecastBatch[], opts: PrepOpts,
): PlanPrep[] {
  const byCountry = new Map<string, Map<number, ShopItem>>();
  for (const shop of shops) {
    byCountry.set(shop.country, new Map(shop.items.map((it) => [it.item_id, it])));
  }

  const out: PlanPrep[] = [];
  for (const batch of batches) {
    const shelf = byCountry.get(batch.country);
    if (!shelf) continue;                        // 这国商店没读到
    for (const [key, f] of Object.entries(batch.forecasts || {})) {
      if (!f) continue;                          // 该国这件没有预测（服务端给 null）
      const itemId = Number(key);
      const row = shelf.get(itemId);
      if (!row) continue;                        // 商店不卖这件
      const margin = marginPerItem(opts, row);
      if (margin === null || margin <= 0) continue;
      if (opts.itemTypes && opts.itemTypes.length && !opts.itemTypes.includes(row.type)) continue;
      if (opts.minMargin && margin < opts.minMargin) continue;
      if (opts.maxCost && row.cost > opts.maxCost) continue;

      const windows: PlanWindow[] = [];
      for (const w of f.upcoming || []) {
        const start = Date.parse(w.land_at);
        const end = Date.parse(w.land_by);
        const anchors = (w.anchors || [])
          .map((a) => ({ at: Date.parse(a.at), hit: a.hit, shelf: a.shelf }))
          .filter((a) => Number.isFinite(a.at));
        if (!Number.isFinite(start) || !Number.isFinite(end) || !anchors.length) continue;
        windows.push({ start, end, wait: w.wait === true, anchors });
      }
      if (!windows.length) continue;

      out.push({
        country: batch.country,
        itemId,
        name: row.name,
        type: row.type,
        cost: row.cost,
        cityPrice: row.sell_price !== null && row.sell_price > 0 ? row.sell_price : null,
        marketPrice: row.market_value || 0,
        margin,
        stockQty: row.quantity || 0,
        inStockNow: (row.quantity || 0) > 0,
        flightMs: (f.flight_minutes || 0) * 60_000,
        windows,
        selloutAt: f.sellout_at ? Date.parse(f.sellout_at) : null,
      });
    }
  }
  return out;
}
