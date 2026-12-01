// 公司级指标纯函数（Node 可测，禁 DOM/chrome）—— 口径来源 docs/公司仪表盘/需求文档.md
// 归属：员工域（只读公司 profile/detailed/employees，与经营数据无关）。
// 三指标（效率/人气/环境）= 官方 v1 detailed 下发字段（tcm-ext 同款读取；v2 规范无此字段，
//   单位待 F2 实测确认需求 §10，当前直接展示 API 原值——决策 D4）。
// Debuff 阈值固定 5（决策 D7）；训练上限 20/天（tcm-ext 口径，F2 待核需求 §10-4）。
// 跨域消费方：lib/app/dashboard.ts（应用层用例）——域之间不互相 import。
import { numOr0 } from '../utils/num';

export const MAX_DAILY_TRAINS = 20; // 每日训练次数上限（tcm-ext 口径；F2 实测核对）
export const DEBUFF_THRESHOLD = 5;  // Debuff 预警阈值（决策 D7：固定值）

// ── KPI 区（需求 §3.1，8 卡） ──

export interface DashKpis {
  rating: number;             // profile.rating（0–10 星）
  dailyIncome: number;
  weeklyIncome: number;
  hired: number;
  capacity: number;           // 0 = 未知
  funds: number;              // detailed.company_funds（缺 → profile.funds）
  efficiency: number | null;  // 官方三指标；缺字段 → null（展示 '—'，不造 0，需求 §5）
  popularity: number | null;
  environment: number | null;
}

/** v1 detailed 缺失/空串 → null（与「值为 0」区分；宽容数值化仍兜底 NaN） */
function metric(v: unknown): number | null {
  if (v == null || v === '') return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
}

export function buildKpis(
  profile: Record<string, any> | null,
  detailed: Record<string, any> | null,
  employees: { id: number }[],
): DashKpis {
  const p = profile || {}, d = detailed || {};
  return {
    rating: numOr0(p.rating),
    dailyIncome: numOr0(p.daily_income) || numOr0(d.daily_income),
    weeklyIncome: numOr0(p.weekly_income) || numOr0(d.weekly_income),
    hired: numOr0(p.employees?.hired) || employees.length,
    capacity: numOr0(p.employees?.capacity),
    funds: numOr0(d.company_funds) || numOr0(p.funds),
    efficiency: metric(d.efficiency),
    popularity: metric(d.popularity),
    environment: metric(d.environment),
  };
}

// ── 公司信息卡（需求 §3.2） ──

export interface DashInfo {
  name: string;
  daysOld: number;
  trains: number | null;      // detailed.trains_available
  adBudget: number;
  typeId: number;
}

export function buildInfo(profile: Record<string, any> | null, detailed: Record<string, any> | null, typeId: number): DashInfo {
  const p = profile || {}, d = detailed || {};
  return {
    name: String(p.name || ''),
    daysOld: numOr0(p.days_old),
    trains: metric(d.trains_available),
    adBudget: numOr0(d.advertising_budget),
    typeId: numOr0(typeId),
  };
}

// ── 统计概览卡（需求 §3.3） ──

export interface EmployeeLike {
  id: number;
  wage?: number;
  last_action?: { timestamp?: number } | null;
  effectiveness?: Record<string, unknown> | null;
}

export interface DashStats {
  count: number;
  avgEffectiveness: number;   // Σ effectiveness.total ÷ 人数（人数变化后仍可比的质量分）
  totalWages: number;
  active: number;             // 24h 内有动作
  inactive: number;           // >24h 未活跃
  unknownActive: number;      // 无 last_action 数据（不计入前两者）
  dailyCustomers: number;
  weeklyCustomers: number;
}

const DAY_SEC = 86_400;

export function buildStats(employees: EmployeeLike[], nowSec: number, profile: Record<string, any> | null): DashStats {
  const p = profile || {};
  let effSum = 0, wages = 0, active = 0, inactive = 0, unknown = 0;
  for (const e of employees || []) {
    effSum += numOr0((e.effectiveness || {}).total);
    wages += numOr0(e.wage);
    const ts = numOr0(e.last_action?.timestamp);
    if (ts <= 0) unknown++;
    else if (nowSec - ts < DAY_SEC) active++;
    else inactive++;
  }
  const count = (employees || []).length;
  return {
    count,
    avgEffectiveness: count ? effSum / count : 0,
    totalWages: wages,
    active, inactive, unknownActive: unknown,
    dailyCustomers: numOr0(p.daily_customers),
    weeklyCustomers: numOr0(p.weekly_customers),
  };
}

// ── 员工 Debuff 监控（需求 §3.4 C，阈值固定 5——决策 D7） ──

export interface DebuffEmp {
  id: number;
  name: string;
  addiction: number;
  inactivity: number;
  wrongGender: number;
  total: number;   // 三项负分代数和（≤ −threshold 入选）
  details: string;
}

export function debuffEmployees(employees: EmployeeLike[], threshold: number = DEBUFF_THRESHOLD): DebuffEmp[] {
  const out: DebuffEmp[] = [];
  for (const e of employees || []) {
    const comp = e.effectiveness || {};
    const addiction = numOr0(comp.addiction);
    const inactivity = numOr0(comp.inactivity);
    const wrongGender = numOr0(comp.wrong_gender);
    const total = addiction + inactivity + wrongGender;
    if (total > -threshold) continue;
    const parts: string[] = [];
    if (addiction < 0) parts.push(`毒瘾 ${addiction}`);
    if (inactivity < 0) parts.push(`未活跃 ${inactivity}`);
    if (wrongGender < 0) parts.push(`性别 ${wrongGender}`);
    out.push({ id: e.id, name: String((e as { name?: string }).name || e.id), addiction, inactivity, wrongGender, total, details: parts.join(' ') });
  }
  return out.sort((a, b) => a.total - b.total); // 最差在前
}

// ── 可用训练频次预警（需求 §3.4 A） ──

export interface TrainsWarn {
  current: number | null;
  forecast: number | null;    // 明日 = 当前 + 星级（每日按星级发 1-N 次）
  maxDaily: number;
  over: boolean;
}

export function trainsWarning(trainsAvailable: number | null, rating: number, maxDaily: number = MAX_DAILY_TRAINS): TrainsWarn {
  const cur = trainsAvailable == null ? null : numOr0(trainsAvailable);
  const forecast = cur == null ? null : cur + Math.max(0, numOr0(rating));
  return { current: cur, forecast, maxDaily, over: forecast != null && forecast > maxDaily };
}

/** 仓库总容量：detailed.storage_space（缺失 → detailed.upgrades.storage_space → 0=未知） */
export function resolveStorageSpace(detailed: Record<string, any> | null): number {
  const d = detailed || {};
  return numOr0(d.storage_space) || numOr0(d.upgrades?.storage_space);
}
