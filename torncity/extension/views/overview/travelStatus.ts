// 飞行状态推导（原 StatusStrip 账号状态卡内联逻辑提升为共享纯函数）。
// 2026-12-30 用户裁定：飞行状态（目的地 + 进度条 + 剩余倒计时）并入 KPI 区「飞花净利」卡；
// 账号状态卡只保留「飞行中」徽标 + 落地时刻，避免同一件事两张卡说两遍。
// 实测依据（2026-12-07 在飞抓包）：官方 travel 带 departed（出发时刻秒），落地时刻 = timestamp；
// arrival 缺失时用 time_left 兜底（落地 ≈ 当前时刻 + time_left，进度条分母退化为无 → 只显倒计时）。
import { fmtCountdown, fmtTimeMs } from '../../lib/utils/format';
import type { LiveState } from '../../lib/stores/overview';

export interface TravelStatus {
  destination: string;
  arrivalClock: string;   // 落地时刻 HH:mm
  remainText: string;     // 还剩 h:mm:ss
  pct: number | null;     // 飞行进度百分比（总时长取不到为 null → 只显倒计时）
}

/** 在飞时返回飞行状态视图模型；不在飞 / 数据缺失返回 null */
export function travelStatus(live: LiveState | null, tick: number): TravelStatus | null {
  if (!live || live.state !== 'Traveling') return null;
  const tv = live.travel;
  const arrivalMs = tv?.arrivalSec ? tv.arrivalSec * 1000
    : (tv?.timeLeftSec ? tick + tv.timeLeftSec * 1000 : null);
  if (arrivalMs == null) return null;
  const departedMs = tv?.departedSec ? tv.departedSec * 1000 : null;
  const totalMs = departedMs != null && arrivalMs > departedMs ? arrivalMs - departedMs : null;
  const remain = Math.max(0, Math.floor((arrivalMs - tick) / 1000));
  const pct = totalMs ? Math.min(100, Math.max(2, Math.round((1 - (remain * 1000) / totalMs) * 100))) : null;
  return {
    destination: tv?.destination || '',
    arrivalClock: fmtTimeMs(arrivalMs),
    remainText: fmtCountdown(remain),
    pct,
  };
}
