// 训练快照管道（I/O 层：官方 API 只读 + IndexedDB；禁 DOM）—— 需求 docs/训练规划/需求文档.md §7
// 每日 1 次合并请求：v1 user selections=battlestats,bars,personalstats,basic（todayKey = Torn 日 UTC 00:00 闸门）
// gym/perks 低频缓存（公共缓存 24h）：当前健身房 + perks 增益连乘
// 合规：全部只读 selections；走 API 客户端 1000ms 串行限速
import { API, type TornJson } from '../core/api';
import { defineCache } from '../core/cache';
import { CACHE_POLICIES } from '../core/cachePolicies';
import { DB, getSetting, setSetting } from '../core/db';
import { todayKey } from '../utils/date';
import { listGymGainPerks, parseGymGainPerks, type PerkHit } from './formula';
import type { StatKey, } from './gyms';
import type { TrainingSnapshot } from './model';
import { logger } from '../core/log';

const log = logger('training');

const num = (v: unknown): number => {
  const n = Number(v);
  return Number.isFinite(n) ? n : 0;
};

/**
 * API 原始响应 → 快照记录（全字段 Number() 防御）
 * ⚠ v1 多 selection 响应形态混用（2026-11-29 用户实测响应确认）：
 *   battlestats/bars/basic → 平铺顶层（j.strength / j.happy.current / j.donator）；
 *   personalstats → 嵌套（j.personalstats.xantaken，员工 xan 缓存同源口径）
 */
export function snapshotFromApi(j: TornJson, dateKey: string, now: number): TrainingSnapshot {
  const ps = j?.personalstats ?? {};
  return {
    date: dateKey,
    ts: now,
    strength: num(j?.strength),
    defense: num(j?.defense),
    speed: num(j?.speed),
    dexterity: num(j?.dexterity),
    happyCur: num(j?.happy?.current),
    happyMax: num(j?.happy?.maximum),
    energyMax: num(j?.energy?.maximum),
    xantaken: num(j?.personalstats?.xantaken),
    exttaken: num(j?.personalstats?.exttaken),
    donator: num(j?.donator),
    gymId: null,
    // ── 交叉校验字段（D17，docs/总仪表盘/需求文档.md §12.2）：字段缺失 → undefined（不造 0）。
    // F2 实测（2026-12-06）：v1 personalstats 无 busts / offenses 键（bust / 犯罪次数交叉不可行）；
    // refills = energy refill 累计、nerverefills = nerve refill 累计、traveltimes = 飞行累计
    refills: psNum(ps.refills),
    nerverefills: psNum(ps.nerverefills),
    travels: psNum(ps.traveltimes),
  };
}

/** personalstats 字段防御：缺失 → undefined（保「老快照无此字段」语义，差值交叉时判 null）；有值 → Number */
function psNum(v: unknown): number | undefined {
  return v === undefined || v === null ? undefined : num(v);
}

/** 快照有效性门槛：四维全 0 = 解析/权限失败，绝不落库、绝不进入预测（需求 v2 §数据可信门槛） */
export function snapshotHasStats(rec: TrainingSnapshot): boolean {
  return rec.strength > 0 || rec.defense > 0 || rec.speed > 0 || rec.dexterity > 0;
}

/** 拉一次自己账号的合并快照（不发请求之外的任何东西） */
export async function fetchDailySnapshot(): Promise<TrainingSnapshot> {
  const j = await API.raw('user', 'battlestats,bars,personalstats,basic');
  const rec = snapshotFromApi(j, todayKey(), Date.now());
  if (!snapshotHasStats(rec)) {
    log.warn('快照四维全 0，疑似解析/权限问题；响应顶层键:', Object.keys(j ?? {}).join(','));
  }
  rec.gymId = await lastKnownGymId();   // 快照顺带带上当时健身房（展示口径）
  return rec;
}

/**
 * 每日闸门采集：当日已有 → 'exists'；否则拉取落库 → 'collected'；请求失败 → 'failed'
 * @param force 手动按钮：当日已有时覆盖重拉（仍受请求失败路径保护，失败不破坏旧记录）
 */
export async function ensureDailySnapshot(force = false): Promise<'collected' | 'exists' | 'failed'> {
  await DB.init();
  const today = todayKey();
  const existing = await DB.get<TrainingSnapshot>('training_daily', today);
  if (existing && !force) return 'exists';
  try {
    const rec = await fetchDailySnapshot();
    if (!snapshotHasStats(rec)) return 'failed';   // 有效性门槛：垃圾数据不落库（原因已 log.warn）
    await DB.put('training_daily', { ...rec });
    return 'collected';
  } catch {
    return 'failed';
  }
}

/** 全量快照（按日期升序） */
export async function loadSnapshots(): Promise<TrainingSnapshot[]> {
  await DB.init();
  const all = await DB.getAll<TrainingSnapshot>('training_daily');
  return all.filter((r) => r && r.date).sort((a, b) => (a.date < b.date ? -1 : 1));
}

// ── gym/perks 低频信息 ──

export interface GymPerkInfo {
  gymId: number | null;
  gymName: string | null;          // v2 /user/gym 提供
  unlockedIds: number[] | null;    // v2 unlocked_gyms（available=true）→ 下拉框标记未解锁
  perkMult: Record<StatKey, number>;
  perkHits: PerkHit[];             // 命中的 gym gains 条目（含来源组，UI 对账用）
  perkRaw: TornJson | null;        // perks 原始响应（确认书本等未识别来源用，UI 可一键复制）
}

/** v2 /user/gym 响应的防御性形状（字段全 unknown，逐项 num/String 收敛） */
interface V2GymObj { id?: unknown; name?: unknown; unlocked_gyms?: unknown }

export interface GymInfoV2 { gymId: number | null; gymName: string | null; unlockedIds: number[] | null }

/** v2 /user/gym → {gymId, gymName, unlockedIds}（纯函数，可单测）；形状不符 → 全 null */
export function parseGymInfoV2(gymV2: unknown): GymInfoV2 {
  const g = (gymV2 as { gym?: V2GymObj } | null)?.gym;
  if (!g || typeof g !== 'object') return { gymId: null, gymName: null, unlockedIds: null };
  const id = num(g.id);
  if (id <= 0) return { gymId: null, gymName: null, unlockedIds: null };
  const ul: unknown = g.unlocked_gyms;
  return {
    gymId: id,
    gymName: String(g.name ?? '') || null,
    unlockedIds: Array.isArray(ul)
      ? ul
          .filter((x): x is { id?: unknown; available?: unknown } => !!x && typeof x === 'object' && x.available === true)
          .map((x) => num(x.id))
          .filter((n) => n > 0)
      : null,
  };
}

/** 上次已知的当前健身房 id（settings 兜底） */
export async function lastKnownGymId(): Promise<number | null> {
  const v = await getSetting<number | null>('training:lastGymId');
  const n = Number(v);
  return Number.isFinite(n) && n > 0 ? n : null;
}

/**
 * 当前健身房 + perks 增益。
 * 响应形态（2026-11-29 用户实测确认）：
 *   v2 /user/gym → {gym:{id, name, unlocked_gyms:[{id,name,available}]}}（主路径）
 *   v1 selections=gym,perks → active_gym（平铺数字，兜底）+ perks 平铺顶层 8 组数组（整包 j 交给解析器）
 * 整体失败时回退 settings 的上次已知值（perks 全 1）。
 *
 * ⚠ 缓存边界（2026-12-03 修）：perks 文案 24h 缓存，**当前健身房每次现取**。
 * 早先把两者打包缓存 24h —— 用户在游戏里换馆后，页面仍按旧馆的 dots 与 e/次 算一整天，
 * 表现是「锻炼一次」和天数与实测差一倍多（George's 7.3 dots × 10e vs Frontline 7.5 × 25e）。
 */
const perksCache = defineCache<TornJson>('training:perks', CACHE_POLICIES['training:perks']);

export async function fetchGymPerkInfo(): Promise<GymPerkInfo> {
  const [perksV1, gymV2] = await Promise.all([
    perksCache.getOrLoad(undefined, () => API.raw('user', 'perks')).then((r) => r.value).catch(() => null),
    API.v2('/user/gym').catch(() => null),
  ]);
  const fromV2 = parseGymInfoV2(gymV2);
  // v2 无 id → v1 active_gym 兜底 → settings 上次已知值
  const gymId = fromV2.gymId ?? (num(perksV1?.active_gym) || null) ?? await lastKnownGymId();
  if (gymId) void setSetting('training:lastGymId', gymId);
  return {
    gymId,
    gymName: fromV2.gymName,
    unlockedIds: fromV2.unlockedIds,
    perkMult: parseGymGainPerks(perksV1),
    perkHits: listGymGainPerks(perksV1),
    perkRaw: perksV1 && typeof perksV1 === 'object' ? perksV1 : null,
  };
}
