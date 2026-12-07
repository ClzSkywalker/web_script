// 首屏快照（方案：docs/总仪表盘/首屏快照-技术方案.md §4）
//
// 解决的问题：action popup 每次打开都是新 document，内存全丢；live 一段走 `overview:live`
// 60s 缓存，用户关掉超过一分钟再打开缓存必然过期，必然要发一条 API——等待期间状态卡是空态。
// 做法：把上一次的渲染结果同步存进 localStorage，popup 打开时在 mount 前同步读出先渲染，
// 后台照常刷新覆盖。
//
// 三条硬约束（改之前先读方案 §4）：
// 1. 只存「渲染模型」（OverviewLocal / LiveState），不存原始数据——快照是可重建的缓存，
//    不是数据库副本；塞 snaps/entries/quotes 等于复制一份库，且体积失控
// 2. 版本号不匹配直接丢弃，不写迁移——缓存不值得维护迁移链
// 3. 任何失败静默降级为「无快照」，等同改动前的行为，不打扰业务
import type { LiveState } from '../stores/overview';
import type { OverviewLocal } from './overview';
import { logger } from '../core/log';

const log = logger('firstPaint');

/** 沿用仓库 `tcm.` 前缀约定（见 lib/core/localStore.ts） */
const KEY = 'tcm.firstPaint.overview';
/** 结构版本：只认这个值，其余一律丢弃 */
const VERSION = 1;
/** 体积上限（UTF-16 长度，实际约 80~160KB）。localStorage 是同步 API，太大会拖慢首帧 */
const MAX_CHARS = 80 * 1024;
/** 整体丢弃阈值：陈旧到这个程度已无预填价值 */
const MAX_AGE_MS = 7 * 24 * 3600 * 1000;
/** live 预填上限：隔夜状态变化概率过高，预填反而误导（方案 §4.4） */
export const LIVE_MAX_AGE_MS = 12 * 3600 * 1000;

export interface FirstPaintSnapshot {
  v: number;
  /** 写入时刻（ms） */
  at: number;
  live: LiveState | null;
  local: OverviewLocal | null;
}

/** 同步取 localStorage；Node（单测）与隐私模式下可能不存在，或访问即抛 */
function ls(): Storage | null {
  try {
    return typeof localStorage === 'undefined' ? null : localStorage;
  } catch {
    return null;
  }
}

/**
 * 同步读快照——供入口在 mount 前调用（这是选 localStorage 而不是 IndexedDB 的唯一理由）。
 * 异常 / 版本不符 / 过期 / 结构不合法 → null，调用方按「无快照」处理。
 */
export function readSnapshot(now = Date.now()): FirstPaintSnapshot | null {
  const store = ls();
  if (!store) return null;
  let raw: string | null = null;
  try {
    raw = store.getItem(KEY);
  } catch {
    return null;
  }
  if (!raw) return null;

  let snap: FirstPaintSnapshot;
  try {
    snap = JSON.parse(raw) as FirstPaintSnapshot;
  } catch {
    log.warn('首屏快照解析失败，已丢弃（不影响页面，按无快照处理）');
    return null;
  }
  if (!snap || snap.v !== VERSION || typeof snap.at !== 'number') return null;
  // 结构探测：版本号只挡「整体结构变更」，挡不住同版本内的字段漂移（v0.16.10 的 refills 结构漂移
  // 曾渲染出 −NaN 点）。视图必然解引用下面这些嵌套对象，任一缺失 / 形态不对就当无快照降级。
  if (!liveShapeOk(snap.live) || !localShapeOk(snap.local)) return null;
  // 过期不主动删：下一次写入会覆盖，删除只是多一次同步 IO
  if (now - snap.at > MAX_AGE_MS) return null;
  return snap;
}

/** 视图对 LiveState 的最小依赖：字段存在且数值可用（NaN 也要挡住）。参数用 unknown —— 数据来自 JSON.parse，不可信 */
function liveShapeOk(live: unknown): boolean {
  if (live == null) return true;                        // 允许只预填 local
  if (typeof live !== 'object') return false;
  const o = live as Record<string, unknown>;
  if (typeof o.at !== 'number' || typeof o.state !== 'string') return false;
  const bars = o.bars;
  if (!bars || typeof bars !== 'object') return false;
  for (const k of ['energy', 'nerve', 'happy']) {
    const b = (bars as Record<string, unknown>)[k];
    if (!b || typeof b !== 'object') return false;
    const v = b as Record<string, unknown>;
    if (!Number.isFinite(Number(v.cur)) || !Number.isFinite(Number(v.max)) || !Number.isFinite(Number(v.fullSec))) return false;
  }
  return true;
}

/** 视图对 OverviewLocal 的最小依赖：KPI 卡逐个解引用的嵌套对象（refills 是漂移重灾区） */
function localShapeOk(local: unknown): boolean {
  if (local == null) return true;                       // 允许只预填 live
  if (typeof local !== 'object') return false;
  const o = local as Record<string, unknown>;
  // refills.energy/nerve 必须是 { count, points }；旧结构 { energy: 1 } 会让视图算出 NaN
  const refills = o.refills;
  if (!refills || typeof refills !== 'object') return false;
  for (const k of ['energy', 'nerve']) {
    const r = (refills as Record<string, unknown>)[k];
    if (!r || typeof r !== 'object') return false;
    const v = r as Record<string, unknown>;
    if (!Number.isFinite(Number(v.count)) || !Number.isFinite(Number(v.points))) return false;
  }
  // 其余 KPI 卡的对象容器必须存在（字段值可为 0 / null，但容器不能被拍平）
  for (const key of ['crime', 'drugs', 'nerve', 'income']) {
    const v = o[key];
    if (!v || typeof v !== 'object') return false;
  }
  return true;
}

/**
 * 写快照。失败（配额满 / 隐私模式 / 序列化失败）一律静默降级——快照写不进去不影响任何业务。
 */
export function writeSnapshot(
  data: { live: LiveState | null; local: OverviewLocal | null },
  now = Date.now(),
): void {
  const store = ls();
  if (!store) return;
  const payload: FirstPaintSnapshot = { v: VERSION, at: now, live: data.live, local: data.local };

  let text: string;
  try {
    text = JSON.stringify(payload);
  } catch (e) {
    log.warn('首屏快照序列化失败，跳过本次写入:', (e as Error).message);
    return;
  }
  // 超限不写：宁可没有快照，也不能让首帧多花几十毫秒做同步解析
  if (text.length > MAX_CHARS) return;

  try {
    store.setItem(KEY, text);
  } catch (e) {
    log.warn('首屏快照写入失败（配额满或隐私模式），降级为无快照:', (e as Error).message);
  }
}

/** live 是否还能预填：隔夜（>12h）只预填 local，live 走原来的加载路径 */
export function isLivePrefillable(at: number, now = Date.now()): boolean {
  return now - at <= LIVE_MAX_AGE_MS;
}

/**
 * 预填清洗（方案 §4.4）：把快照里的实时状态按「现在」重新推演一遍。
 * 目标不是算得准，是**不显示已经过期的事实**——显示「住院中」而实际早出院了，
 * 比显示加载态更糟。
 *
 * 只处理能确定的部分：
 * - 住院 / 监狱：结束时刻是绝对时间戳，已过 → Okay
 * - 飞行：落地时刻已过 → 无法判断落地后状态，保守取 Okay（不显示「飞行中」）
 * - 能量 / 神经 / 心情：按 fullSec 反推恢复速率后推演
 * - CD：**不动**——StatusStrip 的 remainSec 已按 live.at 推演，这里再减一次会双重扣减
 */
export function reconcilePrefillLive(s: LiveState, now = Date.now()): LiveState {
  let state = s.state;
  let stateUntilSec = s.stateUntilSec;
  let color = s.color;
  let description = s.description;
  let travel = s.travel;

  // 状态清洗总是做：显示已结束的住院 / 飞行是明确的错误
  if ((state === 'Hospital' || state === 'Jail') && stateUntilSec != null && stateUntilSec * 1000 <= now) {
    state = 'Okay';
    stateUntilSec = null;
    color = 'green';
    description = null;
  }
  if (travel && travel.arrivalSec != null && travel.arrivalSec * 1000 <= now) {
    state = 'Okay';
    travel = null;
  }

  // 数值推演：一分钟内误差可忽略，跳过（也避开浮点噪声）
  const elapsed = Math.max(0, (now - s.at) / 1000);
  if (elapsed < 60) return { ...s, state, stateUntilSec, color, description, travel };

  const bars = { ...s.bars };
  for (const k of ['energy', 'nerve', 'happy'] as const) {
    const b = s.bars[k];
    if (b.cur >= b.max || b.fullSec <= 0) continue;
    const rate = (b.max - b.cur) / b.fullSec;           // 每秒恢复量（由当前缺口 / 剩余时间反推）
    bars[k] = {
      cur: Math.min(b.max, Math.round(b.cur + rate * elapsed)),
      max: b.max,
      fullSec: Math.max(0, Math.round(b.fullSec - elapsed)),
    };
  }

  return {
    ...s,
    state,
    stateUntilSec,
    color,
    description,
    travel,
    bars,
    // serverTimeSec 同步推进：StatusStrip 用 serverTimeSec + fullSec 算满格时刻，两者必须一起动，
    // 只改一个会让「X:XX 满」偏掉 elapsed 秒
    serverTimeSec: s.serverTimeSec > 0 ? Math.floor(s.serverTimeSec + elapsed) : s.serverTimeSec,
  };
}

/** 清空（测试与「清除数据」路径用；业务不依赖它） */
export function clearSnapshot(): void {
  const store = ls();
  if (!store) return;
  try {
    store.removeItem(KEY);
  } catch {
    /* 清不掉不影响业务 */
  }
}
