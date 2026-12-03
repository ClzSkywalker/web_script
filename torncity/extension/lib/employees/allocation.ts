// 内部重排分配建议（纯函数，Node 可测）—— 与旧 js/modules/allocation.js 逐行为等价
// 模型：编制模板（玩家实测 18 人配置）是固定政策，算法把人员最优地调向该配置；
//       目标 = 最大化 Σ 官方 working_stats 预测（每个岗位内部是黑箱，不做任何收益加权假设）。
// 校准：先按官方实测（comp.working_stats）逐人锚定——自动检测裸公式 / BUS2110 1.2× 倍率口径并求残差，
//       使「当前岗位预测 = 官方实测」；跨岗位预测与官方同口径后再全局指派。
//       （修复：未校准的裸公式对属性压线员工系统性低估 8~13 分，导致「显示负收益仍建议换岗」，用户实测反馈 2026-11-28）
// 锁定：硬编制岗现任者、安定期新人（入职 < 3 天，含 0 天）、未知岗位者不参与重排。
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
  hard: boolean;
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
  hard: boolean;
  special: string | null;
  note: string;
  candidates: { id: number; name: string; score: number }[];
}
export interface PlanWarning { level: 'high' | 'info'; text: string }
export interface PlanLocked { id: number; name: string; position: string; reason: string }
export interface PlanResult {
  staffingCheck: StaffingCheckRow[];
  moves: PlanMove[];
  beforeTotal: number;
  afterTotal: number;
  gainTotal: number;
  vacant: PlanVacant[];
  warnings: PlanWarning[];
  locked: PlanLocked[];
}

/**
 * 内部重排建议主入口（编制目标槽位 + 官方总效能全局最优）
 * 目标结构 = 玩家实测编制模板（§2.4，逐岗可编辑）：方案主动把人员调向该配置。
 * 目标函数 = 最大化 Σ 官方总效能预测（校准保证「当前岗位预测 = 官方 working_stats 实测」，
 *   指派决策与界面显示同一口径；非属性分量 K 跟人走为常数 ⇒ 等价于最大化 Σ 校准属性分量预测）。
 */
export function planAllocation({ rows, posMap, staffing, hardPositions = [] }: {
  rows: AllocRow[];
  posMap: Record<string, PositionDef>;
  staffing: Record<string, number> | null | undefined;
  hardPositions?: string[];
}): PlanResult {
  const hardSet = new Set(hardPositions);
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

  // ── 第 1 层：锁定（硬编制现任者 / 安定期新人 / 未知岗位者） ──
  for (const r of rows) {
    if (hardSet.has(r.position)) {
      locked.push({ id: r.id, name: r.name, position: r.position, reason: '硬编制岗现任者' });
      lockedCount[r.position] = (lockedCount[r.position] || 0) + 1;
    } else if (r.recruit) {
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

  // 建议执行后的岗位人数（未推荐方案时 = 现状；含编制目标中的空坑键，避免 undefined++ → NaN）
  const planCount: Record<string, number> = { ...currentCount };
  for (const n of posNames) if (planCount[n] == null) planCount[n] = 0;

  if (free.length && slots.length) {
    // 实槽 = 校准预测；现岗实槽不减（留守零成本）；非现岗微减 1e-6、虚槽（留守但现岗无编制坑）减 2e-6
    // ——仅用于平局时折向「留任现岗 / 优先填现岗编制坑」，校准预测为整数，1e-6 不会翻转任何真实增益。
    const value = free.map((r) => slots.map((s) => !s.posName
      ? predOf(r, r.position) - 2e-6
      : predOf(r, s.posName) - (s.posName === r.position ? 0 : 1e-6)));
    const { assign } = hungarianMax(value);
    const plan = free.map((r, i) => {
      const idx = assign[i];
      const slotPos = idx >= 0 ? slots[idx]?.posName ?? null : null;
      return { r, to: slotPos ?? r.position };
    });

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

  // ── 编制检查（现状 vs 编制目标，与重排解耦） ──
  const staffingCheck: StaffingCheckRow[] = posNames
    .filter((n) => currentCount[n] || targetOf(n))
    .map((n) => ({
      name: n,
      current: currentCount[n] || 0,
      target: targetOf(n),
      diff: (currentCount[n] || 0) - targetOf(n),
      hard: hardSet.has(n),
      special: posMap[n].special || null,
      order: posMap[n].order ?? 999,
    }));

  // ── 招聘优先级（编制目标 − 方案执行后人数；方案能填满则无空缺；硬编制 > 特效 > 普通） ──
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
      hard: hardSet.has(n),
      special: posMap[n].special || null,
      note: '',
      candidates: cand,
    });
  }
  vacant.sort((a, b) => (Number(b.hard) - Number(a.hard)) || ((b.special ? 1 : 0) - (a.special ? 1 : 0)) || (b.count - a.count));
  for (const v of vacant) {
    if (v.hard) {
      const eff = v.special === 'Manager' ? 'Manager 特效（提升欠佳员工效能）' : v.special === 'Cleaner' ? 'Cleaner 特效（公司环境）' : '编制特效';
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
    afterTotal: beforeTotal + rawGain,
    gainTotal: rawGain,
    vacant,
    warnings,
    locked,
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
