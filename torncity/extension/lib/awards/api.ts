// 荣誉奖项域 · user 端拉取（IO 层：全部经 API.v2 统一限速闸门，不得直连 fetch）
// 请求面：cat=all 清单 ×2 + 逐类别 detailed ×25（honors 18 类 + medals 7 类，需求 §2.5）。
// 目录不请求（D7 打包本地）。全量编排支持协作式取消与逐类别独立容错（需求 §8.1 I6 / §8.2）。
// 缓存：roster（30min）与进度（24h）走公共缓存模块（cachePolicies.ts 'awards:*' 两行策略）。
import { defineCache } from '../core/cache';
import { CACHE_POLICIES } from '../core/cachePolicies';
import { API } from '../core/api';
import { parseHonorsDetailed, parseMedalsDetailed, parseRoster } from './parse';
import type { AwardDetail, AwardKind, RawRosterEntry } from './types';

/** honors 的可拉取类别（除 all/latest；latest 只是最近 36 个的快捷视图，清单已含时间戳） */
export const HONOR_CATS = [
  'attacking', 'camo', 'weapons', 'education', 'crimes', 'drugs', 'jail', 'hospital',
  'travel', 'gym', 'level', 'competitions', 'money', 'items', 'commitment', 'casino',
  'missions', 'misc',
] as const;

/** medals 的可拉取类别（除 all/latest） */
export const MEDAL_CATS = ['general', 'attacking', 'crimes', 'commitment', 'rank', 'level', 'networth'] as const;

export const catsOf = (kind: AwardKind): readonly string[] =>
  kind === 'honor' ? HONOR_CATS : MEDAL_CATS;

const endpoint = (kind: AwardKind, cat: string): string =>
  `/user/${kind === 'honor' ? 'honors' : 'medals'}?cat=${encodeURIComponent(cat)}`;

/** 已解锁清单（id + timestamp；解锁时间的唯一来源，需求 §2.2） */
export async function fetchRoster(kind: AwardKind): Promise<RawRosterEntry[]> {
  return parseRoster(await API.v2(endpoint(kind, 'all')));
}

/** 单类别 detailed（含未解锁与进度；逐类别失败不抛出而是记入 failed，见 loadProgress） */
export async function fetchCategory(kind: AwardKind, cat: string): Promise<AwardDetail[]> {
  const json = await API.v2(endpoint(kind, cat));
  return kind === 'honor' ? parseHonorsDetailed(json) : parseMedalsDetailed(json);
}

export interface LoadProgressResult {
  items: Map<number, AwardDetail>;   // 全部已到达类别合并（id → detail）
  failedCats: string[];              // 拉取失败的类别（重试只补这些）
  done: number;                      // 已完成类别数（工具条 n/25）
}

export interface LoadProgressOpts {
  onStep?: (done: number, total: number) => void;
  /** 协作式取消（I6：再次点击 ⟳ 置 false，剩余类别不再发车；在途请求自然完成）。
   *  取消 = 抛 ProgressCancelledError：缓存不落盘，避免「半份进度占住 24h 新鲜期」。 */
  isCancelled?: () => boolean;
  /** 指定类别（重试失败类别时传入；缺省 = 全部类别） */
  onlyCats?: readonly string[];
}

export class ProgressCancelledError extends Error {
  constructor() { super('进度刷新已取消'); this.name = 'ProgressCancelledError'; }
}

/** 全量进度编排：逐类别串行（经 API 闸门排队）+ 逐类别独立容错 */
export async function loadProgress(kind: AwardKind, opts: LoadProgressOpts = {}): Promise<LoadProgressResult> {
  const cats = opts.onlyCats ?? catsOf(kind);
  const items = new Map<number, AwardDetail>();
  const failedCats: string[] = [];
  let done = 0;
  for (const cat of cats) {
    if (opts.isCancelled?.()) throw new ProgressCancelledError();
    try {
      for (const d of await fetchCategory(kind, cat)) items.set(d.id, d);
    } catch (e) {
      if (e instanceof ProgressCancelledError) throw e;
      // 单类别失败不中断整体（需求 §8.2）：记入 failed，其余照常渲染
      failedCats.push(cat);
    }
    done++;
    opts.onStep?.(done, cats.length);
  }
  return { items, failedCats, done };
}

// ── 缓存编排（公共缓存模块：策略见 cachePolicies.ts 'awards:*' 两行） ──

/** 已解锁清单数据（荣誉+奖章一次拉齐；at = 拉取时刻毫秒） */
export interface RosterData {
  honor: RawRosterEntry[];
  medal: RawRosterEntry[];
  at: number;
}

/** 逐类别进度合并结果（items 以十进制 id 字符串为键——JSON 落盘要求） */
export interface ProgressData {
  at: number;
  items: Record<string, AwardDetail>;
  /** 上一轮拉取失败的类别（空数组 = 完整） */
  failed: string[];
}

const rosterCache = defineCache<RosterData>('awards:roster', CACHE_POLICIES['awards:roster']);
const progressCache = defineCache<ProgressData>('awards:progress', CACHE_POLICIES['awards:progress']);

const toRecord = (items: Map<number, AwardDetail>): Record<string, AwardDetail> => {
  const rec: Record<string, AwardDetail> = {};
  for (const [id, d] of items) rec[String(id)] = d;
  return rec;
};

/** 已解锁清单（2 次请求一次拉齐；30min 缓存单飞，双开页面不会打两轮） */
export async function fetchRosterAll(opts: { force?: boolean } = {}): Promise<RosterData> {
  const hit = await rosterCache.getOrLoad(undefined, async () => {
    const [honor, medal] = await Promise.all([fetchRoster('honor'), fetchRoster('medal')]);
    return { honor, medal, at: Date.now() } satisfies RosterData;
  }, opts);
  return hit.value;
}

/** 只读缓存（不触发取数）：init 先用旧值渲染，过期由调用方决定何时补 */
export async function peekProgress(kind: AwardKind): Promise<ProgressData | null> {
  const hit = await progressCache.get(kind);
  return hit?.value ?? null;
}

/** 全量进度（24h 缓存；force = 手动「刷新进度」绕过新鲜期，仍与在途请求单飞合并）。
 *  取消（isCancelled）→ 抛 ProgressCancelledError → 缓存不落盘，旧值保持原新鲜期。 */
export async function loadProgressCached(kind: AwardKind, opts: LoadProgressOpts & { force?: boolean } = {}): Promise<ProgressData> {
  const hit = await progressCache.getOrLoad(kind, async () => {
    const r = await loadProgress(kind, opts);
    return { at: Date.now(), items: toRecord(r.items), failed: r.failedCats } satisfies ProgressData;
  }, { force: opts.force });
  return hit.value;
}

/** 只补失败类别（I6 重试）：结果与缓存行合并回写；仍失败的类别留在 failed 里 */
export async function retryFailed(kind: AwardKind, failed: readonly string[], opts: LoadProgressOpts = {}): Promise<ProgressData> {
  const cur = await peekProgress(kind);
  const r = await loadProgress(kind, { ...opts, onlyCats: failed });
  const merged: ProgressData = {
    at: Date.now(),
    items: { ...(cur?.items ?? {}), ...toRecord(r.items) },
    failed: r.failedCats,
  };
  await progressCache.set(kind, merged);
  return merged;
}

/** ProgressData → Map（store 组装视图模型用） */
export function progressToMap(data: ProgressData | null | undefined): Map<number, AwardDetail> {
  const m = new Map<number, AwardDetail>();
  if (data) for (const [k, v] of Object.entries(data.items)) m.set(Number(k), v);
  return m;
}
