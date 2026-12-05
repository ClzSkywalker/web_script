// 内部重排分配建议（纯函数，Node 可测）
// 模型：编制模板（玩家实测 18 人配置）是固定政策，算法把人员最优地调向该配置；
//       目标 = 最大化 Σ 官方口径预测的 effectiveness.total（**含管理补效**）。
//
// ── 管理补效口径（v0.11，2026-12-04 用户裁定后重写）─────────────────────────────
// 官方 total = 九个分量之和，其中 management 就是 Manager 补效 —— 所以「total 已含补效」是事实。
// 补效是公司级的、乘法叠加的（手册：60 → 70 → 77.5 → 83.1），补的是「欠达标的人」。
// 于是同一个人坐在同一个岗位，管理座上是 A 还是 B，他的 total 就是不同的数 —— 必须算进收益。
//
//   b_i(pos) = 该岗位属性预测 + 跟人走的其余七项（不含 management）
//   g_i(pos) = max(0, 100 − b_i(pos))              该员工「欠达标」多少
//   total_i  = b_i(pos) + g_i(pos) × κ + d_i
//
//   κ   = 公司级补效系数，由管理座决定：κ = 1 − Π(1 − 0.25 × 座位有效度)
//   κ_now = Σ 官方 management / Σ g_i(now)          ← 从花名册直接量，不假设
//   d_i = 官方 total_i − [b_i(now) + g_i(now) × κ_now]   ← 该人的残差（数据噪声锚定）
//
// d_i 是**加性**残差（不是乘性系数），作用只有一个：让「原地不动」精确还原官方 total，
// 于是「方案不变 → 每个人的数一分不动」「0 条变更 → 表头增益精确为 0」成立。
// 换岗时 d_i 跟人走，所以同一个人换到等价岗位不会凭空涨分。
//
// 表头增益 = 逐条增益之和，**精确相等** —— 补效已经摊进每个人的数里，不再单独加公司级一笔。
//
// ── 其他口径 ────────────────────────────────────────────────────────────────
// 校准：先按官方实测（comp.working_stats）逐人锚定——自动检测裸公式 / BUS2110 1.2× 倍率口径并求残差，
//       使「当前岗位预测 = 官方实测」；跨岗位预测与官方同口径后再全局指派。
// 编制：编制结构是**政策**，不是建议。算法始终输出最优指派，0 / 负增益的换岗照常列出并标注。
// 未知岗位：进比较（基线取官方实测），预测按同批员工中位口径外推，逐条标注「未校准」。
// 官方数据不全（total 缺失）：无法算收益 → 不进比较、不进任何汇总数，只点名。
//
// ── 优先岗（v0.16，需求 §13.6，2026-12-05 用户裁定）───────────────────────────
// 哪些岗位必须放强者**不手工标**，由同行排班的强人率排出（peerSeating.priorityPositions）：
// 强人率 = 该岗位的座位里，坐着「各公司内属性总量前 1/3」的人的比例（对他人只能读到属性总量，读不到三项分项）。
// 目标因此是两级字典序：① 优先岗的座位尽量坐到达标（属性拟合 ≥100%）的人，岗位优先级高的先满足；
// ② 在 ① 取到最优的排法里，再取 Σ 官方总效能最大的。实现上把两级合成一个价值矩阵：
//     value = 加权达标座位数 + 缩放后的总效能
// 权重按「混合基数」编码（第 k 档一个达标座位 > 更低各档全部座位之和），总效能缩放到 (−0.5, 0.5)，
// 于是仍是同一次匈牙利求解、同一套 κ 定点迭代。没有优先岗时矩阵与原口径逐位相同（缩放系数 = 1）。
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
  comp: Record<string, unknown>;
}

/** 官方九分量里「跟人走、不含管理补效」的八项 */
const NON_MGMT_KEYS = [
  'working_stats', 'settled_in', 'book', 'merits',
  'director_education', 'wrong_gender', 'addiction', 'inactivity',
] as const;

/** 严格数值读取：缺失 / 空串 / 非数值 → null（0 是合法值，不能与「缺失」混为一谈） */
export function numOrNull(v: unknown): number | null {
  if (v === null || v === undefined || v === '') return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
}

/**
 * 员工「不含管理补效」的效能基数 b = 官方 total − 官方 management。
 * management 缺失按 0 处理（= 没有补效数据，不凭空造补效）；total 也缺失时才退回八项之和。
 * @returns null = 官方数据不足以还原基数（此时该员工不进任何汇总数）
 */
export function baseTotalOf(comp: Record<string, unknown> | null | undefined): number | null {
  const c = comp || {};
  const total = numOrNull(c.total);
  if (total != null) return total - (numOrNull(c.management) ?? 0);
  let sum = 0;
  let any = false;
  for (const k of NON_MGMT_KEYS) {
    const v = numOrNull(c[k]);
    if (v != null) { sum += v; any = true; }
  }
  return any ? sum : null;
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
  /** 这一条动到了优先岗（坐进去或腾出来）——卡面标 ★（§13.6） */
  priority: boolean;
}
export interface PlanVacant {
  name: string;
  count: number;
  special: string | null;
  note: string;
  candidates: { id: number; name: string; score: number }[];
}
export interface PlanWarning { level: 'high' | 'info'; text: string }
/** 不进优化矩阵的人：官方 total 缺失，算不出收益（唯一一类被锁的人） */
export interface PlanLocked {
  id: number;
  name: string;
  position: string;
  kind: 'missing_data';
  reason: string;
}
/** 现岗位不在岗位表、但**参与比较**的人（基线取官方实测，预测按同批中位口径外推） */
export interface PlanUnmatched {
  id: number;
  name: string;
  position: string;
  note: string;
}
export interface ManagerBoon {
  /** 管理座位名（适配器里 special === 'Manager' 的岗位） */
  seats: string[];
  /** 目标编制里管理座总数 */
  k: number;
  /** 当前 / 方案执行后的管理者有效度（0~1，多座取最高） */
  effBefore: number;
  effAfter: number;
  /** 当前 / 方案执行后的公司级补效系数 κ */
  kappaBefore: number;
  kappaAfter: number;
  /** 当前 / 方案执行后的「缺失效能」合计（Σ max(0, 100 − b)，b 不含管理补效） */
  gapBefore: number;
  gapAfter: number;
  /** 补效合计（效能点）：Σ g_i × κ —— 已摊进每个人的 total，这里只做诊断 */
  before: number;
  after: number;
  delta: number;
}

/** 优先岗输入（§13.6）：由同行排班数据排出，不是人工标的 */
export interface PlanPriorityIn {
  name: string;
  /** 优先级档：1 最高；同档平权 */
  tier: number;
  /** 同行强人率（0~1），只用于卡面说明 */
  rate: number;
}
/** 优先岗在方案里的达成情况 */
export interface PlanPriorityRow extends PlanPriorityIn {
  /** 编制目标里的座位数 */
  seats: number;
  /** 现在 / 方案执行后，坐在该岗位上且属性达标的人数 */
  before: number;
  after: number;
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
  /** 现岗位不在岗位表、但已进比较的人（点名提示，不锁岗） */
  unmatched: PlanUnmatched[];
  /** 管理补效诊断（补效已含在 gainTotal / afterTotal 里，不额外相加） */
  managerBoon: ManagerBoon;
  /** 优先岗（§13.6）：空数组 = 没有优先岗，分配与原口径逐人一致 */
  priority: PlanPriorityRow[];
  /** 为优先岗让出多少总效能（不设优先岗时的最优 Σ 总效能 − 本方案，≥ 0）；无优先岗时 null */
  priorityCost: number | null;
}

/** 锁定层的中文类别名（UI 与测试共用一份措辞） */
export const LOCK_LABEL: Record<PlanLocked['kind'], string> = {
  missing_data: '官方数据不全',
};

/**
 * 锁定层的一句话摘要：类别 + 人数 + 点名（同类超过 4 人折叠成「…」），
 * 只说「谁没进这一轮比较」，不替玩家下「不许动」的结论。
 */
export function lockedSummary(locked: PlanLocked[], maxNames = 4): string {
  return (['missing_data'] as const)
    .map((kind) => ({ kind, rows: locked.filter((l) => l.kind === kind) }))
    .filter((g) => g.rows.length)
    .map((g) => {
      const names = g.rows.slice(0, maxNames)
        .map((l) => `${l.name}「${l.position}」`)
        .join('、');
      const more = g.rows.length > maxNames ? '…' : '';
      return `${LOCK_LABEL[g.kind]} ${g.rows.length} 人（${names}${more}）`;
    })
    .join(' · ');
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
 * gap = Σ max(0, 100 − b)，b 为**不含管理补效**的效能基数；eff = 管理者的有效度（0~1，>100% 视为满额），
 * k = 管理座数量。手册口径：每个有效管理者把「缺失有效性」再补 25%（乘法叠加，所以第 2、3 个座位递减）。
 */
export function managerClosure(gap: number, eff: number, k: number): number {
  const f = Math.max(0, Math.min(1, eff)) * MANAGER_CLOSURE;
  if (!(gap > 0) || !(k > 0) || !(f > 0)) return 0;
  return gap * (1 - Math.pow(1 - f, k));
}

/** 逐座有效度 → 缺口闭合系数：每个有效管理各补 25%，乘法叠加（无效的座位不补） */
function kappaOf(effs: number[]): number {
  return 1 - effs.reduce((p, e) => p * (1 - Math.min(1, Math.max(0, e)) * MANAGER_CLOSURE), 1);
}

/** 下中位数（偶数个取偏低者，保守） */
function lowerMedian(xs: number[]): number {
  if (!xs.length) return 0;
  const s = [...xs].sort((a, b) => a - b);
  return s[Math.floor((s.length - 1) / 2)];
}

/** 逐人口径快照（内部用） */
interface RowInfo {
  r: AllocRow;
  /** 官方 total（null = 数据缺失，不进任何汇总数） */
  officialTotal: number | null;
  /** 官方 working_stats（null = 无法校准） */
  officialWs: number | null;
  /** 官方 management（null = 无补效数据） */
  officialMgmt: number | null;
  /** 不含管理补效的效能基数 b_now */
  baseNow: number | null;
  /** 跟人走、不含管理的常数：b_now − 官方 working_stats */
  Kb: number;
  /** 当前缺口 g_now = max(0, 100 − b_now) */
  gapNow: number;
  /** 加性残差 d_i（让原地不动精确还原官方 total） */
  residual: number;
  calib: Calib;
  /** 现岗位是否在岗位表里 */
  known: boolean;
}

/**
 * 内部重排建议主入口（编制目标槽位 + 官方总效能全局最优；有优先岗时先保优先岗达标）
 * 目标结构 = 玩家实测编制模板（逐岗可编辑）：方案主动把人员调向该配置。
 * 目标函数 = 最大化 Σ 官方总效能预测（**含管理补效**，按人摊开）：
 *   total_i = b_i + max(0, 100 − b_i) × κ + d_i
 * 有优先岗（§13.6）时是两级字典序：先让优先岗的座位尽量坐到达标的人，再在其中有最大的 Σ。
 * 指派决策与界面显示同一口径，且「方案不变 → 每个人的数一分不动」。
 */
export function planAllocation({ rows, posMap, staffing, priority }: {
  rows: AllocRow[];
  posMap: Record<string, PositionDef>;
  staffing: Record<string, number> | null | undefined;
  /** 优先岗（§13.6），带岗位优先级；省略 = 没有优先岗 */
  priority?: PlanPriorityIn[] | null;
}): PlanResult {
  const posNames = Object.keys(posMap || {})
    .sort((a, b) => (posMap[a].order ?? 999) - (posMap[b].order ?? 999));
  const targetOf = (n: string) => Math.max(0, Number(staffing?.[n]) || 0);

  const warnings: PlanWarning[] = [];
  const locked: PlanLocked[] = [];
  const unmatched: PlanUnmatched[] = [];
  const free: RowInfo[] = [];
  const lockedCount: Record<string, number> = {};    // 岗位 → 被锁定占用的人数

  // ── 当前在岗人数（编制检查用） ──
  const currentCount: Record<string, number> = {};
  for (const r of rows) currentCount[r.position] = (currentCount[r.position] || 0) + 1;

  // ── 每人一份口径快照 ──
  const info = new Map<number, RowInfo>();
  for (const r of rows) {
    const officialTotal = numOrNull(r?.comp?.total);
    const officialWs = numOrNull(r?.comp?.working_stats);
    const officialMgmt = numOrNull(r?.comp?.management);
    const baseNow = baseTotalOf(r?.comp);
    info.set(r.id, {
      r, officialTotal, officialWs, officialMgmt, baseNow,
      Kb: baseNow != null && officialWs != null ? baseNow - officialWs : 0,
      gapNow: baseNow != null ? Math.max(0, EFFECT_LINE - baseNow) : 0,
      residual: 0,
      calib: calibrateRow(r, posMap),
      known: !!posMap[r.position],
    });
  }

  // 未校准行（岗位不在岗位表）用已校准行的中位口径兜底，并逐条标注「未校准」
  const calibrated = [...info.values()].filter((x) => x.known && x.officialWs != null && x.officialWs > 0);
  const fbMult = lowerMedian(calibrated.map((x) => x.calib.mult)) || 1;
  const fbDelta = lowerMedian(calibrated.map((x) => x.calib.delta));
  for (const x of info.values()) {
    if (!x.known && x.officialWs != null) x.calib = { mult: fbMult, delta: fbDelta };
  }

  // ── 第 1 层：只有「官方 total 缺失」的人不进矩阵（算不出收益）；
  //     未知岗位的人照常参与（决策：拉进比较并点名），入职 < 3 天的新人也照常参与 ──
  for (const x of info.values()) {
    if (x.officialTotal == null) {
      locked.push({
        id: x.r.id, name: x.r.name, position: x.r.position, kind: 'missing_data',
        reason: '官方效能数据不全（total 缺失），无法计算收益',
      });
      lockedCount[x.r.position] = (lockedCount[x.r.position] || 0) + 1;
      continue;
    }
    if (!x.known) {
      unmatched.push({
        id: x.r.id, name: x.r.name, position: x.r.position,
        note: '现岗位不在岗位表：基线取官方实测，换岗预测按同批员工中位口径外推（未逐人校准）',
      });
    }
    free.push(x);
  }

  // ── 槽位 = 编制目标 − 锁定占用（方案主动调向目标结构；员工多于槽位时补虚槽原地不动） ──
  const slots: { posName: string | null }[] = [];   // posName=null 为虚槽（超编者原地）
  for (const n of posNames) {
    const open = targetOf(n) - (lockedCount[n] || 0);
    for (let k = 0; k < open; k++) slots.push({ posName: n });
  }
  while (slots.length < free.length) slots.push({ posName: null });

  // ── 管理座与公司级补效系数 κ ──
  const mgrNames = managerSlotNames(posMap);

  const curMgr = rows.filter((r) => mgrNames.includes(r.position));
  const effsBefore = curMgr.map((r) => {
    const t = info.get(r.id)?.officialTotal;
    return t != null ? Math.min(1, Math.max(0, t / EFFECT_LINE)) : 0;
  });
  const effBefore = effsBefore.length ? Math.max(...effsBefore) : 0;

  // κ_now 从花名册直接量：Σ 官方 management / Σ 缺口（不含管理）。
  // 量不出来（没有任何补效数据）时按 0 —— 没有证据就不凭空造补效。
  const sumMgmt = [...info.values()].reduce((s, x) => s + (x.officialMgmt ?? 0), 0);
  const sumGap = [...info.values()].reduce((s, x) => s + x.gapNow, 0);
  const kappaNow = sumGap > 0 && sumMgmt > 0 ? sumMgmt / sumGap : 0;

  // ── 预测口径 ──
  const predOf = (x: RowInfo, posName: string) =>
    calibratedPred(x.r.stats, posMap[posName], x.calib) ?? 0;
  /** 不含管理补效的效能基数（换岗后） */
  const baseAfterOf = (x: RowInfo, posName: string) => predOf(x, posName) + x.Kb;
  /** 含管理补效的官方口径 total（换岗后） */
  const totalAfterOf = (x: RowInfo, posName: string, kappa: number) => {
    const b = baseAfterOf(x, posName);
    return b + Math.max(0, EFFECT_LINE - b) * kappa + x.residual;
  };
  /** 原地不动的 total：已知岗位按口径还原（= 官方实测），未知岗位直接取官方值 */
  const stayTotalOf = (x: RowInfo, kappa: number) =>
    x.known ? totalAfterOf(x, x.r.position, kappa) : (x.officialTotal ?? 0);

  // 加性残差 d_i：使 b_now + g_now × κ_now + d_i = 官方 total
  for (const x of info.values()) {
    if (x.officialTotal == null || x.baseNow == null) { x.residual = 0; continue; }
    x.residual = x.officialTotal - (x.baseNow + x.gapNow * kappaNow);
  }

  // ── 第 2 层：全局最优指派（官方口径校准预测 + 按人摊开的管理补效） ──
  // κ 依赖「谁坐在管理座上」，而座位分配又依赖 κ —— 做定点迭代（实测 2~3 轮收敛）。
  const assignedTo = new Map<number, string>();
  let kappa = kappaNow;
  let assign: number[] = [];

  /** 给定指派后的 κ：按手册乘法结构，从 κ_now 按比例调整 */
  const kappaAfterOf = (asg: number[], cur: number): number => {
    const effs: number[] = [];
    free.forEach((x, i) => {
      const idx = asg[i];
      const pos = (idx != null && idx >= 0 ? slots[idx]?.posName : null) ?? x.r.position;
      if (!mgrNames.includes(pos)) return;
      effs.push(Math.min(1, Math.max(0, totalAfterOf(x, pos, cur) / EFFECT_LINE)));
    });
    // 被锁定的人（官方数据不全）若坐在管理座上，也计入座位有效度
    for (const l of locked) {
      if (!mgrNames.includes(l.position)) continue;
      const t = info.get(l.id)?.officialTotal;
      effs.push(t != null ? Math.min(1, Math.max(0, t / EFFECT_LINE)) : 0);
    }
    const rAfter = kappaOf(effs);
    const rBefore = kappaOf(effsBefore);
    return rBefore > 1e-9 ? kappaNow * rAfter / rBefore : kappaNow;
  };

  // ── 管理座的外部性（v0.11.1 修复）──
  // 换人坐管理座会改变全公司 κ，于是**每个人**的补效都跟着变。这笔代价必须进价值矩阵，
  // 否则算法会为了某个人 +3 把 100% 有效度的管理座换给 0% 拟合的人，全公司掉几十点。
  // 只算「别人」那部分——自己的变化已经在 totalAfterOf 里了，再加一次就是重复计入。
  const kSeats = mgrNames.reduce((s, n) => s + targetOf(n), 0) || mgrNames.length;
  const kUse = Math.min(kSeats, Math.max(1, curMgr.length || 1));
  const kappaSeatsBefore = kappaOf(effsBefore);
  /** 某人坐进管理座时，对「其他员工」补效合计的影响（效能点） */
  const seatExternality = (x: RowInfo, e: number): number => {
    if (kappaSeatsBefore <= 1e-9) return 0;
    const effsWith = kUse <= 1 ? [e] : [...effsBefore.slice(0, Math.max(0, kUse - 1)), e];
    const kWith = kappaNow * (kappaOf(effsWith) / kappaSeatsBefore);
    return (sumGap - x.gapNow) * (kWith - kappaNow);
  };

  // ── 优先岗（§13.6）：两级字典序 —— ① 优先岗的座位尽量坐到达标的人（岗位优先级高的先满足）② 再让 Σ 最大 ──
  // 只认岗位表里有、且编制目标里有座位的岗位；其余条目忽略（岗位改名 / 编制为 0 时优先岗自动失效）。
  const prioRows: PlanPriorityIn[] = [];
  const tierOf = new Map<string, number>();
  for (const p of priority ?? []) {
    const name = p?.name;
    const tier = Math.max(1, Math.floor(Number(p?.tier) || 1));
    if (!name || !posMap[name] || targetOf(name) <= 0 || tierOf.has(name)) continue;
    tierOf.set(name, tier);
    prioRows.push({ name, tier, rate: Number(p.rate) || 0 });
  }
  const prioNames = new Set(tierOf.keys());
  const usePrio = prioRows.length > 0;
  // 混合基数编码：第 k 档一个达标座位 > 更低各档全部座位之和 ⇒「加权达标座位数」最大 ⇔ 逐档字典序最大。
  // 权重 = Π(更低各档座位数 + 1)。档数与座位数都很大、权重超出安全范围时退化为各档等权
  //（只最大化达标座位总数，不再分先后）——极端输入下的保底，常规编制到不了这里。
  const tierSeats = new Map<number, number>();
  for (const [name, tier] of tierOf) tierSeats.set(tier, (tierSeats.get(tier) ?? 0) + targetOf(name));
  const tierWeight = new Map<number, number>();
  let radix = 1;
  for (const t of [...tierSeats.keys()].sort((a, b) => b - a)) {
    tierWeight.set(t, radix);
    radix *= (tierSeats.get(t) ?? 0) + 1;
  }
  if (!Number.isSafeInteger(radix) || radix > 2 ** 40) for (const t of tierSeats.keys()) tierWeight.set(t, 1);
  /** 这个人坐这个岗位算不算达标：属性拟合 ≥100%。不看管理补效——补效是别人给的，不是他胜任 */
  const qualifiedAt = (r: AllocRow | null | undefined, posName: string): boolean =>
    (fitRatio(r?.stats ?? {}, posMap[posName]) ?? 0) >= CONFIG.RATIO_SUFFICIENT;
  /** 价值矩阵里「总效能」那一层的原始值（不含优先岗权重） */
  const baseValueOf = (x: RowInfo, s: { posName: string | null }, kappa: number): number => {
    if (!s.posName) return stayTotalOf(x, kappa) - 2e-6;
    const own = totalAfterOf(x, s.posName, kappa);
    // 管理座：加上「换人之后全公司补效变化」这笔外部性
    const ext = mgrNames.includes(s.posName)
      ? seatExternality(x, Math.min(1, Math.max(0, own / EFFECT_LINE)))
      : 0;
    return own + ext - (s.posName === x.r.position ? 0 : 1e-6);
  };
  /** 总效能层缩到 (−0.5, 0.5)：任何一套排法的缩放后合计都压不过加权达标数的一个单位；无优先岗时 = 1 */
  const scaleOf = (kappa: number): number => {
    if (!usePrio) return 1;
    const bound = free.reduce((s, x) => s + slots.reduce((m, sl) => Math.max(m, Math.abs(baseValueOf(x, sl, kappa))), 0), 0);
    return 0.5 / Math.max(1, bound);
  };

  if (free.length && slots.length) {
    let prev: number[] | null = null;
    for (let iter = 0; iter < 6; iter++) {
      // 现岗实槽不减（留守零成本）；非现岗微减 1e-6、虚槽减 2e-6
      // ——仅用于平局时折向「留任现岗 / 优先填现岗编制坑」，预测是整数，1e-6 不会翻转任何真实增益。
      // 有优先岗时整层按 scale 缩放（平局微减一起缩放，相对关系不变），再叠加加权达标座位数。
      const scale = scaleOf(kappa);
      const value = free.map((x) => slots.map((s) => {
        const base = baseValueOf(x, s, kappa) * scale;
        if (!usePrio || !s.posName || !prioNames.has(s.posName)) return base;
        return base + (qualifiedAt(x.r, s.posName) ? tierWeight.get(tierOf.get(s.posName) ?? 0) ?? 0 : 0);
      }));
      assign = hungarianMax(value).assign;
      const next = kappaAfterOf(assign, kappa);
      const last = prev;
      const stable = last != null && assign.every((c, i) => c === last[i]) && Math.abs(next - kappa) < 1e-9;
      prev = assign;
      kappa = next;
      if (stable) break;
    }
    free.forEach((x, i) => {
      const idx = assign[i];
      const pos = (idx != null && idx >= 0 ? slots[idx]?.posName : null) ?? x.r.position;
      assignedTo.set(x.r.id, pos);
    });
  }

  // ── 变更清单：编制结构是固定政策，算法无权否决——0 / 负增益照常输出并标注 ──
  const moves: PlanMove[] = [];
  const planCount: Record<string, number> = { ...currentCount };
  for (const n of posNames) if (planCount[n] == null) planCount[n] = 0;

  for (const x of free) {
    const to = assignedTo.get(x.r.id) ?? x.r.position;
    if (to === x.r.position) continue;
    const totalFrom = x.officialTotal ?? 0;
    // 逐条增益 = 个人 total 变化 + 换人坐管理座带来的全公司补效变化（归到引发它的这一条上）。
    // 这样「表头 = 逐条之和」与「公司实际变化」同时成立，两笔账不会各说各话。
    const own = totalAfterOf(x, to, kappa);
    const ext = mgrNames.includes(to)
      ? seatExternality(x, Math.min(1, Math.max(0, own / EFFECT_LINE)))
      : 0;
    const gain = Math.round(own + ext - totalFrom);
    const totalTo = totalFrom + gain;
    const ratio = fitRatio(x.r.stats, posMap[to]);
    const touchesPriority = prioNames.has(to) || prioNames.has(x.r.position);
    const prioHit = touchesPriority ? prioRows.find((p) => p.name === (prioNames.has(to) ? to : x.r.position)) : undefined;
    const prioPct = Math.round((prioHit?.rate ?? 0) * 100);
    const impacts: MoveImpact[] = [];
    if (ratio != null && ratio < 1) {
      impacts.push({
        flag: '⚠', level: 'warn',
        text: prioNames.has(to)
          ? `不满足岗位需求（拟合 ${Math.round(ratio * 100)}%）：优先岗没有足够的达标者，按岗位优先级尽量排`
          : `不满足岗位需求（拟合 ${Math.round(ratio * 100)}%），编制结构要求的调整`,
      });
    }
    if (Math.abs(ext) > 0.5) {
      impacts.push({
        flag: '⚑', level: 'warn',
        text: `这条换岗会改变管理座有效度，全公司补效约 ${ext > 0 ? '+' : '−'}${Math.abs(Math.round(ext))} 点已计入本条增益`,
      });
    }
    // ★ 优先岗说明：坐进去 / 腾出来各一句，依据只说同行数据，不替玩家下「必须这样」的结论
    if (prioNames.has(to)) {
      impacts.push(qualifiedAt(x.r, to)
        ? { flag: '★', level: 'info', text: `优先岗：同行的这个座位有 ${prioPct}% 坐着他们公司里属性前 1/3 的人，优先安排达标者` }
        : { flag: '★', level: 'warn', text: `优先岗（同行强人率 ${prioPct}%）：没有足够的达标者可安排，本条按岗位优先级尽量排` });
    } else if (prioNames.has(x.r.position)) {
      impacts.push({ flag: '★', level: 'info', text: `腾出优先岗（同行强人率 ${prioPct}%），让给属性更达标的人` });
    }
    if (gain <= 0) {
      impacts.push({
        flag: '↓', level: 'info',
        text: touchesPriority
          ? '本条增益 ≤ 0：为优先岗保底（同行在这个岗位普遍放他们最强的人），不是编制结构要求的'
          : '本条增益 ≤ 0：为达成编制结构的必要调整（编制是政策，不是建议）',
      });
    }
    if (!x.known) {
      impacts.push({ flag: '?', level: 'info', text: '现岗位不在岗位表：基线取官方实测，换岗预测未逐人校准（同批中位口径外推）' });
    }
    moves.push({
      id: x.r.id, name: x.r.name,
      from: x.r.position, to,
      gain, totalFrom, totalTo,
      ratio: ratio != null ? Math.round(ratio * 100) : null,
      impacts,
      priority: touchesPriority,
    });
    planCount[x.r.position] = (planCount[x.r.position] || 0) - 1;
    planCount[to] = (planCount[to] || 0) + 1;
  }

  // ── 方案执行后的管理座有效度与缺口（诊断用；补效已摊进每个人的数，不额外相加） ──
  const posAfterOf = (r: AllocRow) => assignedTo.get(r.id) ?? r.position;
  const totalAfterRowOf = (r: AllocRow) => {
    const x = info.get(r.id);
    if (!x || x.officialTotal == null) return 0;
    const pos = posAfterOf(r);
    return posMap[pos] ? totalAfterOf(x, pos, kappa) : x.officialTotal;
  };
  const mgrAfter = rows.filter((r) => mgrNames.includes(posAfterOf(r)));
  const effsAfter = mgrAfter.map((r) => Math.min(1, Math.max(0, totalAfterRowOf(r) / EFFECT_LINE)));
  const effAfter = effsAfter.length ? Math.max(...effsAfter) : effBefore;
  const gapAfter = [...info.values()].reduce((s, x) => {
    if (x.officialTotal == null) return s;
    const pos = posAfterOf(x.r);
    const b = posMap[pos] ? baseAfterOf(x, pos) : (x.baseNow ?? 0);
    return s + Math.max(0, EFFECT_LINE - b);
  }, 0);
  const boonBefore = [...info.values()].reduce((s, x) => s + x.gapNow * kappaNow, 0);
  const boonAfter = [...info.values()].reduce((s, x) => {
    if (x.officialTotal == null) return s;
    const pos = posAfterOf(x.r);
    const b = posMap[pos] ? baseAfterOf(x, pos) : (x.baseNow ?? 0);
    return s + Math.max(0, EFFECT_LINE - b) * kappa;
  }, 0);
  const kappaAfter = kappaAfterOf(assign, kappa);

  // ── 优先岗达成情况（卡面「优先岗达标」行）：现在 / 方案执行后各有多少个达标的座位 ──
  const priorityOut: PlanPriorityRow[] = prioRows.map((p) => ({
    ...p,
    seats: targetOf(p.name),
    before: rows.filter((r) => r.position === p.name && qualifiedAt(r, p.name)).length,
    after: rows.filter((r) => posAfterOf(r) === p.name && qualifiedAt(r, p.name)).length,
  }));

  if (mgrNames.length && effAfter < effBefore - 0.1) {
    warnings.push({
      level: 'high',
      text: `管理座（${mgrNames.join(' / ')}）有效度 ${Math.round(effBefore * 100)}% → ${Math.round(effAfter * 100)}%：`
        + `全公司补效会跟着下降，这部分代价已经算进上面每一条的增益里（不再单独加一笔）`,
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
    // 内部候选评分 = 该岗位的官方口径预测（含管理补效）
    const cand = free
      .map((x) => ({ id: x.r.id, name: x.r.name, score: totalAfterOf(x, n, kappa) }))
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

  // 官方数据不全的人不进任何汇总数（否则会让表头凭空跳动）
  if (locked.length) {
    warnings.push({
      level: 'info',
      text: `ℹ ${locked.length} 人官方效能数据不全（total 缺失），未计入合计与比较：${locked.map((l) => l.name).join('、')}`,
    });
  }

  const beforeTotal = rows.reduce((s, r) => s + (info.get(r.id)?.officialTotal ?? 0), 0);
  const gainTotal = moves.reduce((s, m) => s + m.gain, 0);
  const afterTotal = beforeTotal + gainTotal;     // 精确 = 起点 + 逐条之和
  // 为优先岗让出多少总效能 = 不设优先岗时的最优 Σ 总效能 − 本方案（≥ 0）。这是「总效能不是最好、但收益可能更好」
  // 的那笔代价，必须摆到台面上。无优先岗时不算（内部递归一层即返回，不会再进这里）。
  const priorityCost = usePrio
    ? Math.max(0, Math.round((planAllocation({ rows, posMap, staffing }).afterTotal - afterTotal) * 10) / 10)
    : null;
  return {
    staffingCheck,
    moves: moves.sort((a, b) => b.gain - a.gain),
    beforeTotal,
    afterTotal,
    gainTotal,
    vacant,
    warnings,
    locked,
    unmatched,
    priority: priorityOut,
    priorityCost,
    managerBoon: {
      seats: mgrNames,
      k: Math.min(kSeats, Math.max(1, curMgr.length || 1)),
      effBefore, effAfter,
      kappaBefore: kappaNow, kappaAfter,
      gapBefore: sumGap, gapAfter,
      before: boonBefore, after: boonAfter,
      delta: boonAfter - boonBefore,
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
