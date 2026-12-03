// 内部重排分配建议（纯函数，Node 可测）—— 与旧 js/modules/allocation.js 逐行为等价
// 模型：编制模板（玩家实测 18 人配置）是固定政策，算法把人员最优地调向该配置；
//       目标 = 最大化 Σ 官方 working_stats 预测（每个岗位内部是黑箱，不做任何收益加权假设）。
// 校准：先按官方实测（comp.working_stats）逐人锚定——自动检测裸公式 / BUS2110 1.2× 倍率口径并求残差，
//       使「当前岗位预测 = 官方实测」；跨岗位预测与官方同口径后再全局指派。
//       （修复：未校准的裸公式对属性压线员工系统性低估 8~13 分，导致「显示负收益仍建议换岗」，用户实测反馈 2026-11-28）
// 锁定：安定期新人（入职 < 3 天，含 0 天）、未知岗位者不参与重排——岗位一律平等，没有「谁不许动」。
// 标注：⚠ 拟合 < 100%；招聘优先级按编制目标 − 方案执行后人数计算（方案能填满则无空缺）。
import { effStat, fitRatio, type Stats } from './effectiveness';
import { CONFIG } from '../core/config';
import type { PositionDef } from './company/adapter';

/** 官方 working_stats 预测：主属性效能 + 副属性效能（各 0~45，恰好达标 = 90）；mult = 属性倍率（BUS2110 = 1.2） */
export function wsPredict(stats: Stats, pos: PositionDef | null | undefined, mult = 1): number | null {
  if (!pos) return null;
  const a = pos.primary ? (stats[pos.primary] || 0) : 0;
  const b = pos.secondary ? (stats[pos.secondary] || 0) : 0;
  return effStat(a * mult, pos.req) + effStat(b * mult, pos.req2);
}

export interface Calib { mult: number; delta: number }

/** 分配算法输入行（employees 页 makeRow 产物的最小子集；comp 只按需取数值字段） */
export interface AllocRow {
  id: number;
  name: string;
  position: string;
  stats: Stats;
  recruit: boolean;
  comp: Record<string, unknown>;
}

/**
 * 逐人口径校准：以官方 working_stats 实测为锚，从「裸公式」与「BUS2110 1.2×」两个口径中
 * 选出更贴近官方实测者，并求残差，使当前岗位预测 = 官方实测。
 * @returns delta = 官方实测 − 所选口径的当前岗位预测（跟人走的常数）
 */
export function calibrateRow(r: AllocRow | null | undefined, posMap: Record<string, PositionDef> | null): Calib {
  const cur = posMap?.[r?.position ?? ''];
  const official = Number(r?.comp?.working_stats);
  if (!r || !cur || !Number.isFinite(official) || official <= 0) return { mult: 1, delta: 0 };
  const base = wsPredict(r.stats, cur, 1) ?? 0;
  const boosted = wsPredict(r.stats, cur, CONFIG.BUS2110_MULT) ?? 0;
  const useBoost = Math.abs(official - boosted) < Math.abs(official - base);   // 并列取裸口径（保守）
  return { mult: useBoost ? CONFIG.BUS2110_MULT : 1, delta: official - (useBoost ? boosted : base) };
}

/** 校准后的官方口径预测：所选倍率公式 + 逐人残差（当前岗位 = 官方实测，完全锚定） */
export function calibratedPred(stats: Stats, pos: PositionDef | null | undefined, calib: Calib): number | null {
  if (!pos) return null;
  return (wsPredict(stats, pos, calib.mult) ?? 0) + calib.delta;
}

/** 某员工在所有岗位的官方口径预测（降序，current 标记现岗）——分配算法与行详情卡共用 */
export function positionPredictions(
  row: AllocRow,
  posMap: Record<string, PositionDef>,
): { name: string; pred: number | null; current: boolean }[] {
  const calib = calibrateRow(row, posMap);
  return Object.values(posMap || {})
    .map((p) => ({ name: p.name, pred: calibratedPred(row.stats, p, calib), current: p.name === row.position }))
    .sort((a, b) => (b.pred ?? 0) - (a.pred ?? 0));
}

/**
 * 匈牙利算法（最小权分配，e-maxx 势能版，O(n²·m)）
 * @param cost n×m 代价矩阵，要求 n ≤ m（不足时调用方补列）
 * @returns assign[i] = 行 i 分配到的列（0 基），未匹配为 -1
 */
export function hungarian(cost: number[][]): { assign: number[]; total: number } {
  const n = cost.length, m = n ? cost[0].length : 0;
  if (n > m) throw new Error(`hungarian: 行数 ${n} 必须 ≤ 列数 ${m}`);
  const INF = Number.MAX_SAFE_INTEGER;
  const u = Array(n + 1).fill(0), v = Array(m + 1).fill(0);
  const p = Array(m + 1).fill(0), way = Array(m + 1).fill(0);
  for (let i = 1; i <= n; i++) {
    p[0] = i;
    let j0 = 0;
    const minv = Array(m + 1).fill(INF);
    const used = Array(m + 1).fill(false);
    do {
      used[j0] = true;
      const i0 = p[j0];
      let delta = INF, j1 = -1;
      for (let j = 1; j <= m; j++) {
        if (used[j]) continue;
        const cur = cost[i0 - 1][j - 1] - u[i0] - v[j];
        if (cur < minv[j]) { minv[j] = cur; way[j] = j0; }
        if (minv[j] < delta) { delta = minv[j]; j1 = j; }
      }
      for (let j = 0; j <= m; j++) {
        if (used[j]) { u[p[j]] += delta; v[j] -= delta; }
        else minv[j] -= delta;
      }
      j0 = j1;
    } while (p[j0] !== 0);
    do { const j1 = way[j0]; p[j0] = p[j1]; j0 = j1; } while (j0);
  }
  const assign = Array(n).fill(-1);
  let total = 0;
  for (let j = 1; j <= m; j++) {
    if (p[j]) { assign[p[j] - 1] = j - 1; total += cost[p[j] - 1][j - 1]; }
  }
  return { assign, total };
}

/** 最大权分配（hungarian 取负封装） */
export function hungarianMax(value: number[][]): { assign: number[]; total: number } {
  const neg = value.map((r) => r.map((x) => -x));
  const { assign } = hungarian(neg);
  const total = assign.reduce((s, c, i) => s + (c >= 0 ? value[i][c] : 0), 0);
  return { assign, total };
}

// ── planAllocation 结果类型 ──
export interface StaffingCheckRow {
  name: string;
  current: number;
  target: number;
  diff: number;
  special: string | null;
  order: number;
}
export interface MoveImpact { flag: string; level: 'warn' | 'info'; text: string }
export interface PlanMove {
  id: number;
  name: string;
  from: string;
  to: string;
  gain: number;
  totalFrom: number;
  totalTo: number;
  ratio: number | null;
  impacts: MoveImpact[];
}
export interface PlanVacant {
  name: string;
  count: number;
  special: string | null;
  note: string;
  candidates: { id: number; name: string; score: number }[];
}
export interface PlanWarning { level: 'high' | 'info'; text: string }
export interface PlanLocked { id: number; name: string; position: string; reason: string }
export interface ManagerBoon {
  /** 管理座位名（适配器里 special === 'Manager' 的岗位） */
  seats: string[];
  /** 目标编制里管理座总数 */
  k: number;
  /** 当前 / 方案执行后的管理者有效度（0~1） */
  effBefore: number;
  effAfter: number;
  /** 当前 / 方案执行后的「缺失效能」合计（Σ max(0, 100 − total)） */
  gapBefore: number;
  gapAfter: number;
  /** 补偿收益（效能点）：after − before */
  before: number;
  after: number;
  delta: number;
}

export interface PlanResult {
  staffingCheck: StaffingCheckRow[];
  moves: PlanMove[];
  beforeTotal: number;
  afterTotal: number;
  gainTotal: number;
  vacant: PlanVacant[];
  warnings: PlanWarning[];
  locked: PlanLocked[];
  /** Manager 补偿（官方手册 25% 缺口闭合）：单独列出，gainTotal / afterTotal 已含此增量 */
  managerBoon: ManagerBoon;
}

/** 官方显示线：100% = 达到岗位期望（手册里「60% 有效性」就是这条线以下的数） */
export const EFFECT_LINE = 100;
/** 每个有效管理者闭合剩余缺口的比例（官方手册：60 → 70 → 77.5 → 83.1） */
export const MANAGER_CLOSURE = 0.25;

/** 管理座位：适配器里 special === 'Manager' 的岗位 */
export function managerSlotNames(posMap: Record<string, PositionDef> | null | undefined): string[] {
  return Object.values(posMap || {}).filter((p) => p.special === 'Manager').map((p) => p.name);
}

/**
 * Manager 补偿 = gap × (1 − (1 − 0.25×eff)^k)
 * gap = Σ max(0, 100 − 员工总效能)，eff = 管理者的有效度（0~1，>100% 视为满额），k = 管理座数量。
 * 手册口径：每个有效管理者把「缺失有效性」再补 25%（乘法叠加，所以第 2、3 个座位递减）。
 */
export function managerClosure(gap: number, eff: number, k: number): number {
  const f = Math.max(0, Math.min(1, eff)) * MANAGER_CLOSURE;
  if (!(gap > 0) || !(k > 0) || !(f > 0)) return 0;
  return gap * (1 - Math.pow(1 - f, k));
}

/**
 * 内部重排建议主入口（编制目标槽位 + 官方总效能全局最优）
 * 目标结构 = 玩家实测编制模板（§2.4，逐岗可编辑）：方案主动把人员调向该配置。
 * 目标函数 = 最大化 Σ 官方总效能预测（校准保证「当前岗位预测 = 官方 working_stats 实测」，
 *   指派决策与界面显示同一口径；非属性分量 K 跟人走为常数 ⇒ 等价于最大化 Σ 校准属性分量预测）。
 */
export function planAllocation({ rows, posMap, staffing }: {
  rows: AllocRow[];
  posMap: Record<string, PositionDef>;
  staffing: Record<string, number> | null | undefined;
}): PlanResult {
  const posNames = Object.keys(posMap || {})
    .sort((a, b) => (posMap[a].order ?? 999) - (posMap[b].order ?? 999));
  const targetOf = (n: string) => Math.max(0, Number(staffing?.[n]) || 0);

  const warnings: PlanWarning[] = [];
  const locked: PlanLocked[] = [];
  const free: AllocRow[] = [];
  const lockedCount: Record<string, number> = {};    // 岗位 → 被锁定占用的人数

  // ── 当前在岗人数（编制检查用） ──
  const currentCount: Record<string, number> = {};
  for (const r of rows) currentCount[r.position] = (currentCount[r.position] || 0) + 1;

  // ── 第 1 层：锁定（安定期新人 / 未知岗位者） ──
  for (const r of rows) {
    if (r.recruit) {
      locked.push({ id: r.id, name: r.name, position: r.position, reason: '新员工安定期' });
      lockedCount[r.position] = (lockedCount[r.position] || 0) + 1;
    } else if (!posMap[r.position]) {
      locked.push({ id: r.id, name: r.name, position: r.position, reason: '未知岗位，保持原位' });
      lockedCount[r.position] = (lockedCount[r.position] || 0) + 1;
    } else {
      free.push(r);
    }
  }

  // ── 槽位 = 编制目标 − 锁定占用（方案主动调向目标结构；员工多于槽位时补虚槽原地不动） ──
  const slots: { posName: string | null }[] = [];   // posName=null 为虚槽（超编者原地）
  for (const n of posNames) {
    const open = targetOf(n) - (lockedCount[n] || 0);
    for (let k = 0; k < open; k++) slots.push({ posName: n });
  }
  while (slots.length < free.length) slots.push({ posName: null });

  // ── 第 2 层：全局最优指派（官方口径校准预测） ──
  const moves: PlanMove[] = [];
  const totalOf = (r: AllocRow) => Number(r?.comp?.total) || 0;
  // 非属性分量 K = 官方 total − 官方 working_stats（换岗时保持不变；官方值缺失时按 0）
  const constPartOf = (r: AllocRow) => {
    const t = Number(r?.comp?.total);
    const w = Number(r?.comp?.working_stats);
    if (!Number.isFinite(t) || !Number.isFinite(w)) return 0;
    return t - w;
  };

  // 逐人口径校准（free 行各算一次）；predOf = 校准后官方口径属性分量预测
  const calibById = new Map(free.map((r) => [r.id, calibrateRow(r, posMap)]));
  const predOf = (r: AllocRow, posName: string) =>
    calibratedPred(r.stats, posMap[posName], calibById.get(r.id) ?? { mult: 1, delta: 0 }) ?? 0;

  // ── Manager 补偿（官方手册：每个有效管理把「缺失有效性」再补 25%）──
  // 管理座是按编制固定存在的，所以「坑空掉」不是主要风险；风险是「换一个有效度更低的人坐上去」。
  // 口径：官方 total 已含当前管理补偿；所以 baseline 用官方值，方案后 = 属性预测 + K + 管理补偿（补偿只补缺口那部分）。
  const mgrNames = managerSlotNames(posMap);
  const gapOf = (total: number) => Math.max(0, EFFECT_LINE - total);
  const kSeats = mgrNames.reduce((s, n) => s + targetOf(n), 0) || mgrNames.length;
  const kUse = Math.min(kSeats, Math.max(1, rows.filter((r) => mgrNames.includes(r.position)).length || 1));
  /** 逐座有效度 → 缺口闭合系数：每个有效管理各补 25%，乘法叠加（无效的座位不补） */
  const kappaOf = (effs: number[]) => 1 - effs.reduce((p, e) => p * (1 - Math.min(1, Math.max(0, e)) * MANAGER_CLOSURE), 1);
  const curGap = rows.reduce((s, r) => s + gapOf(totalOf(r)), 0);
  const curMgr = rows.filter((r) => mgrNames.includes(r.position));
  const effsBefore = curMgr.map((r) => Math.min(1, totalOf(r) / EFFECT_LINE));
  const kappaBefore = kappaOf(effsBefore);
  const effBefore = effsBefore.length ? Math.max(...effsBefore) : 0;
  const boonBefore = curGap * kappaBefore;

  /** 方案执行后 员工ID → 岗位（未出现在方案里的 = 保持原岗） */
  const assignedTo = new Map<number, string>();

  // 建议执行后的岗位人数（未推荐方案时 = 现状；含编制目标中的空坑键，避免 undefined++ → NaN）
  const planCount: Record<string, number> = { ...currentCount };
  for (const n of posNames) if (planCount[n] == null) planCount[n] = 0;

  if (free.length && slots.length) {
    // 实槽 = 校准预测；现岗实槽不减（留守零成本）；非现岗微减 1e-6、虚槽（留守但现岗无编制坑）减 2e-6
    // ——仅用于平局时折向「留任现岗 / 优先填现岗编制坑」，校准预测为整数，1e-6 不会翻转任何真实增益。
    const value = free.map((r) => slots.map((s) => {
      const base = !s.posName
        ? predOf(r, r.position) - 2e-6
        : predOf(r, s.posName) - (s.posName === r.position ? 0 : 1e-6);
      if (!s.posName || !mgrNames.includes(s.posName)) return base;
      // 管理座：换人 = 全公司缺口补偿跟着变（手册 25%/座，按管理者自身有效度打折）
      // 有效度用「官方总效能」口径算（属性预测 + 该人非属性分量 K），并带一阶线性化：
      // Δ补偿 ≈ 当前缺口合计 × 25% × Δ有效度（满额为止）——校准预测是整数，这不会翻转真实增量的方向
      const totalPred = base + constPartOf(r);
      const effCandidate = Math.min(1, Math.max(0, totalPred) / EFFECT_LINE);
      // 这一座换成谁，闭合系数就从「现有各座」变成「现有其他座 + 这一座的候选」
      const effsAfter = kUse <= 1 ? [effCandidate] : [...effsBefore.slice(0, Math.max(0, kUse - 1)), effCandidate];
      return base + curGap * (kappaOf(effsAfter) - kappaBefore);
    }));
    const { assign } = hungarianMax(value);
    const plan = free.map((r, i) => {
      const idx = assign[i];
      const slotPos = idx >= 0 ? slots[idx]?.posName ?? null : null;
      return { r, to: slotPos ?? r.position };
    });

    for (const p of plan) assignedTo.set(p.r.id, p.to);

    // 编制结构是固定政策（用户确认的实测模板），算法无权否决——始终输出最优指派。
    const changes: { r: AllocRow; to: string; totalFrom: number; totalTo: number; gain: number }[] = [];
    for (const { r, to } of plan) {
      if (to === r.position) continue;
      const K = constPartOf(r);
      const totalFrom = predOf(r, r.position) + K;   // 官方总效能（当前 = 官方实测锚定）
      const totalTo = predOf(r, to) + K;             // 官方总效能（换岗后预测，同口径）
      changes.push({ r, to, totalFrom, totalTo, gain: totalTo - totalFrom });
    }

    for (const m of changes) {
      const ratio = fitRatio(m.r.stats, posMap[m.to]);
      const impacts: MoveImpact[] = [];
      if (ratio != null && ratio < 1) impacts.push({ flag: '⚠', level: 'warn', text: `不满足岗位需求（拟合 ${Math.round(ratio * 100)}%），全局最优指派下的必要调整` });
      moves.push({
        id: m.r.id, name: m.r.name,
        from: m.r.position, to: m.to,
        gain: m.gain, totalFrom: m.totalFrom, totalTo: m.totalTo,
        ratio: ratio != null ? Math.round(ratio * 100) : null,
        impacts,
      });
      planCount[m.r.position]--; planCount[m.to]++;
    }
  }

  // ── 方案执行后的 Manager 座位有效度与缺口（估算，不并入 Σ 预测——官方 total 已含当前补偿，
  //     把它再加进目标函数就是重复计入；所以这里只报告「换人之后这一座还能补多少」）──
  const posAfterOf = (r: AllocRow) => assignedTo.get(r.id) ?? r.position;
  const totalAfterOf = (r: AllocRow) => predOf(r, posAfterOf(r)) + constPartOf(r);
  const mgrAfter = rows.filter((r) => mgrNames.includes(posAfterOf(r)));
  const effsAfter = mgrAfter.map((r) => Math.min(1, Math.max(0, totalAfterOf(r)) / EFFECT_LINE));
  const effAfter = effsAfter.length ? Math.max(...effsAfter) : effBefore;
  const gapAfter = rows.reduce((s, r) => s + gapOf(totalAfterOf(r)), 0);
  const boonAfter = gapAfter * kappaOf(effsAfter);
  // 补偿差额并入方案收益（只算差额：baseline 的官方 total 已含当前那一份）
  const boonDelta = boonAfter - boonBefore;
  if (mgrNames.length && effAfter < effBefore - 0.1) {
    warnings.push({
      level: 'high',
      text: `管理座（${mgrNames.join(' / ')}）有效度 ${Math.round(effBefore * 100)}% → ${Math.round(effAfter * 100)}%：`
        + `全公司缺口补偿约 ${Math.round(boonBefore)} → ${Math.round(boonAfter)} 点（官方手册 25%/座），这条换岗要连这个代价一起看`,
    });
  }

  // ── 编制检查（现状 vs 编制目标，与重排解耦） ──
  const staffingCheck: StaffingCheckRow[] = posNames
    .filter((n) => currentCount[n] || targetOf(n))
    .map((n) => ({
      name: n,
      current: currentCount[n] || 0,
      target: targetOf(n),
      diff: (currentCount[n] || 0) - targetOf(n),
      special: posMap[n].special || null,
      order: posMap[n].order ?? 999,
    }));

  // ── 招聘优先级（编制目标 − 方案执行后人数；方案能填满则无空缺；特效 > 普通） ──
  const vacant: PlanVacant[] = [];
  for (const n of posNames) {
    const v = targetOf(n) - (planCount[n] || 0);
    if (v <= 0) continue;
    // 内部候选评分 = 该岗位的官方口径校准预测（校准属性分量 + 该员工非属性分量）
    const cand = free
      .map((r) => ({ id: r.id, name: r.name, score: predOf(r, n) + constPartOf(r) }))
      .sort((a, b) => b.score - a.score).slice(0, 3);
    vacant.push({
      name: n, count: v,
      special: posMap[n].special || null,
      note: '',
      candidates: cand,
    });
  }
  vacant.sort((a, b) => ((b.special ? 1 : 0) - (a.special ? 1 : 0)) || (b.count - a.count));
  for (const v of vacant) {
    if (v.special) {
      const eff = v.special === 'Manager' ? 'Manager 特效（提升欠佳员工效能）' : v.special === 'Cleaner' ? 'Cleaner 特效（公司环境）' : `${v.special} 特效`;
      warnings.push({ level: 'high', text: `⚑ ${v.name} 空缺 ×${v.count}：${eff}未生效，建议优先招聘` });
    } else if (v.special === 'Secretary') {
      warnings.push({ level: 'info', text: `Secretary 距编制目标差 ×${v.count}（社区标准配置为固定编制）` });
    }
  }

  const beforeTotal = rows.reduce((s, r) => s + totalOf(r), 0);
  const rawGain = moves.reduce((s, m) => s + m.gain, 0);
  return {
    staffingCheck,
    moves: moves.sort((a, b) => b.gain - a.gain),
    beforeTotal,
    afterTotal: beforeTotal + rawGain + boonDelta,
    gainTotal: rawGain + boonDelta,
    vacant,
    warnings,
    locked,
    managerBoon: {
      seats: mgrNames, k: kUse,
      effBefore, effAfter, gapBefore: curGap, gapAfter,
      before: boonBefore, after: boonAfter, delta: boonAfter - boonBefore,
    },
  };
}

export type StaffingSource = 'custom' | 'preset' | 'preset-default';

/**
 * 编制目标读取：自定义（DB）→ 容量档预设 → 默认档预设
 */
export function resolveStaffing(
  adapter: { staffingPresets?: Record<number, Record<string, number>>; staffingDefaultCapacity?: number } | null | undefined,
  custom: Record<string, number> | null,
  capacity: number | null,
): { targets: Record<string, number>; source: StaffingSource; capacity: number | null } {
  if (custom && Object.keys(custom).length) return { targets: { ...custom }, source: 'custom', capacity: capacity ?? null };
  if (adapter?.staffingPresets && capacity != null && adapter.staffingPresets[capacity]) {
    return { targets: { ...adapter.staffingPresets[capacity] }, source: 'preset', capacity };
  }
  if (adapter?.staffingPresets) {
    const cap = adapter.staffingDefaultCapacity ?? Number(Object.keys(adapter.staffingPresets)[0]);
    return { targets: { ...adapter.staffingPresets[cap] }, source: 'preset-default', capacity: capacity ?? null };
  }
  return { targets: {}, source: 'preset-default', capacity: capacity ?? null };
}
