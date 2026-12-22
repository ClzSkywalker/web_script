// 飞花 · 应用层取数（候选池）：逐国拉 /shop + /forecasts，组装成「单趟推荐」的输入
//
// 为什么在 app 层而不是 store（v0.20.0 重构）：这段是 IO 编排——串行 2N 次请求、进度文案、
// 每国一份快照、失败只跳过不中断；store 该留的是展示态。同仓库先例：lib/app/recycle.ts。
//
// 口径：
//   · 只拉「参与推荐的国家」（planCountries；空 = 全部），命中 60 s 内的快照就复用（force 才重拉）
//   · 取数门槛压到 25%（FETCH_TARGET），判决仍用 landing_target——见 D19，服务端对够不上
//     target 的物品会整行返回 null，用 75% 去要数据等于让服务器替我们删掉「等一会儿就够格」的货
//   · 单国 /forecasts 约 56 KB / 2.6 s，Oracle 闸门 250 ms/次、40 次/分（D27）
// 红线：只读 Torn Oracle 公开接口（用户自己的 token），零游戏内操作。
import {
  Oracle, OracleError, friendlyOracle, poolFromShops,
  type ForecastBatch, type PoolItem, type PoolOpts, type Shop,
} from '../travel';
import { logger } from '../core/log';

const log = logger('travel');

/** 快照复用窗口：商店与预测同一节奏，避免库存/预测错位 */
export const POOL_SHOP_MS = 60_000;
export const POOL_BATCH_MS = 60_000;

/** 取数据的把握门槛：故意压低（25%），判决仍用 landing_target（D19） */
export const FETCH_TARGET = 0.25;

export interface ShopSnap { shop: Shop; at: number }
/** 预测快照带参数签名：/forecasts 的结果随这些参数变化，签名对不上就当过期 */
export interface BatchSnap { batch: ForecastBatch; at: number; sig: string }

/** 影响 /forecasts 结果的参数签名（与 store 的 shelfCache key 同口径） */
export function poolSig(req: Pick<PoolRequest, 'travelType' | 'floor' | 'target' | 'aim'>): string {
  return [req.travelType, req.floor, Math.min(req.target, FETCH_TARGET), req.aim ?? ''].join('|');
}

/** 调用方持有的快照（store 里就是这两个 ref） */
export interface PoolState {
  shops: Record<string, ShopSnap>;
  batches: Record<string, BatchSnap>;
}

export interface PoolRequest {
  /** 参与推荐的国家代码（已按「空 = 全部」展开） */
  codes: string[];
  /** 旅行方式：/forecasts 按它算单程分钟 */
  travelType: string;
  /** 落地下限（0–1）与置信度目标（0–1）：原样转给服务端 */
  floor: number;
  target: number;
  /** `restock` = 按补货窗口对齐（Oracle /settings 的 landing_aim） */
  aim?: string;
  force?: boolean;
  /** 进度回调：`读取商店 3/11（墨西哥）…`；空串表示结束 */
  onStage?: (text: string) => void;
  /** 国家名解析（失败时写日志用） */
  countryName?: (code: string) => string;
}

/**
 * 补齐快照：只拉缺的/过期的，串行（Oracle 闸门 250 ms + 40 次/分）。
 *
 * 单国失败只跳过该国（返回的 `failed` 里点名），不中断整轮——
 * 11 国里挂一国不该让「算单趟」整个失败。
 */
export interface PoolOutcome {
  shops: PoolState['shops'];
  batches: PoolState['batches'];
  /** 这次没读到的国家（商店或预测任一失败） */
  failed: string[];
  /** 最近一次失败的原因（中文，界面在整轮失败时显示） */
  error: string | null;
}

/**
 * 补齐快照：只拉缺的/过期的，串行（Oracle 闸门 250 ms + 40 次/分）。
 *
 * 单国失败只跳过该国（返回的 `failed` 里点名），不中断整轮——
 * 11 国里挂一国不该让「算单趟」整个失败。
 * 预测快照按 `poolSig()` 校验：旅行方式 / 落地下限 / 把握门槛 / 对齐模式一变，
 * 60 秒内的旧预测也作废（飞行分钟与概率都是按这些参数算的）。
 */
export async function ensurePool(state: PoolState, req: PoolRequest): Promise<PoolOutcome> {
  const force = req.force === true;
  const name = req.countryName ?? ((c: string) => c);
  const now = Date.now();
  const sig = poolSig(req);
  const staleShop = req.codes.filter((c) => force || !state.shops[c] || now - state.shops[c].at > POOL_SHOP_MS);
  const missing = req.codes.filter((c) => (
    force || !state.batches[c] || state.batches[c].sig !== sig || now - state.batches[c].at > POOL_BATCH_MS
  ));

  const shops = { ...state.shops };
  const batches = { ...state.batches };
  const failed: string[] = [];
  let error: string | null = null;
  const note = (e: unknown): void => {
    error = e instanceof OracleError ? friendlyOracle(e.code) : (e as Error).message;
  };
  if (!missing.length && !staleShop.length) return { shops, batches, failed, error };

  const fetchTarget = Math.min(req.target, FETCH_TARGET);

  // 先把缺的商店快照补齐：候选池来自 /shop，不补就算不出这批货
  for (let i = 0; i < staleShop.length; i += 1) {
    const code = staleShop[i];
    req.onStage?.(`读取商店 ${i + 1}/${staleShop.length}（${name(code)}）…`);
    try {
      shops[code] = { shop: await Oracle.shop(code), at: Date.now() };
    } catch (e) {
      failed.push(code);
      note(e);
      log.warn('商店读取失败 ' + code, (e as Error).message);
    }
  }

  for (let i = 0; i < missing.length; i += 1) {
    const code = missing[i];
    // 连商店快照都没有（首次就失败）：预测拉回来也组不成候选池，省一次请求
    if (!shops[code]) continue;
    req.onStage?.(`读取预测 ${i + 1}/${missing.length}（${name(code)}）…`);
    try {
      const batch = await Oracle.forecasts(code, {
        travel: req.travelType, floor: req.floor, target: fetchTarget, aim: req.aim,
      });
      batches[code] = { batch, at: Date.now(), sig };
    } catch (e) {
      failed.push(code);
      note(e);
      log.warn('预测读取失败 ' + code, (e as Error).message);
    }
  }
  req.onStage?.('');
  return { shops, batches, failed, error };
}

export interface PoolResult {
  items: PoolItem[];
  /** 该口径下一件货都没有的国家（界面点名用） */
  missing: string[];
}

/**
 * 从快照组装候选池。缺商店或缺预测的国家自动跳过并进 `missing`——
 * 与「有货但没利润」是两回事，界面上都写「该口径下一件都没有」。
 */
export function buildPool(
  state: PoolState, codes: string[], opts: PoolOpts,
): PoolResult {
  const shops: Shop[] = [];
  const batches: ForecastBatch[] = [];
  for (const c of codes) {
    const s = state.shops[c]?.shop;
    const b = state.batches[c]?.batch;
    if (!s || !b) continue;                      // 商店或预测缺一份，这国不参与
    shops.push(s);
    batches.push(b);
  }
  if (!batches.length) return { items: [], missing: codes.slice() };
  const items = poolFromShops(shops, batches, opts);
  const have = new Set(items.map((p) => p.country));
  return { items, missing: codes.filter((c) => !have.has(c)) };
}
