// 训练规划 · 视图模型（纯函数，Node 可测）
//
// 从 views/TrainingView.vue 的 computed 里抽出（审核 R2）：天数是这套工具的主结论，之前只靠「打开页面」
// 才验证得到，`tests/` 一条都没覆盖。抽出来后视图只做渲染与转发，派生逻辑在这里被单测锁住。
//
// 入参全是普通数据（快照 / 参数 / gymInfo / 价格），不碰 Vue 响应式、不碰 DOM、不发请求。
// `TrainingViewParams` 是 store 的 `TrainingParams` 的结构子集——域不能依赖 stores（eslint 规则 B），
// 用结构化类型让两边各自演进。
import {
  GYM_TABLE, STAT_KEYS, STAT_LABELS, evaluateGymReq, gymById, gymDots, gymRequirementText,
  type Gym, type GymReqEval, type StatKey,
} from './gyms';
import {
  dailyGainStats, defaultTarget, economics, gainBand, projectModeA, statPlanTable, statValue, xanBudget,
  type StatPlan, type TrainingSnapshot,
} from './model';
import { gainPerTrain, trainsPerDay } from './formula';
import { bonusMultiplier, buildBonusRows, type BonusRow, type BonusOverrides } from './bonuses';

/** 视图参数（store 的 TrainingParams 的结构子集） */
export interface TrainingViewParams {
  gymId: number | null;
  dailyEnergy: number;
  xans: number;
  refill: boolean;
  happyOverride: number | null;
  extraMultPct: number;
  bonusOverrides: BonusOverrides;
  utilizationPct: number;
  customTargets: Partial<Record<StatKey, number>>;
  xanPriceManual: number | null;
  pointPriceManual: number | null;
}

/** gymInfo（snapshot.ts 的 GymPerkInfo 的结构子集） */
export interface GymInfoLike {
  gymId: number | null;
  gymName: string | null;
  unlockedIds: number[] | null;
  perkMult: Record<StatKey, number> | null;
  perkHits: Array<{ group: string; text: string }> | null;
  perkRaw: unknown;
}

export interface GymReqContextInput {
  stats: Record<StatKey, number> | null;
  drugs: { xan: number; ext: number } | null;
  unlockedIds: number[] | null;
}

/** 健身房选择表的一行 */
export interface GymRow {
  key: string;
  id: number | null;                     // null = 自动（跟随当前馆）
  name: string;
  dots: Record<StatKey, number> | null;  // null = 当前馆未识别
  energy: number | null;
  special: boolean;
  unlocked: boolean;
  selected: boolean;                     // 计划当前按这家馆算（点行切换）
  isCurrent: boolean;                    // 游戏里真正所在的馆（来自 /user/gym）
  sim: boolean;                          // 正在模拟别家馆：selected 但不是 isCurrent
  cost: number | null;                   // 解锁会费（$）
  reqText: string;
  req: GymReqEval | null;
  note: string;                          // 行内第二行：会费 + 门槛要点（只在需要时非空）
}

export interface TrainingViewInput {
  snapshots: TrainingSnapshot[];
  params: TrainingViewParams;
  gymInfo: GymInfoLike;
  focus: StatKey;
  xanPrice: number | null;
  pointPrice: number | null;
  refillPoints: number;
  now?: number;
}

// ── 小工具（视图与测试共用） ──

/** 会费文案：0 → 「免费」，否则紧凑金额 */
export function moneyShort(v: number): string {
  if (!(v > 0)) return '免费';
  const a = v;
  const s = a >= 1e9 ? (a / 1e9).toFixed(2) + 'b'
    : a >= 1e6 ? (a / 1e6).toFixed(2) + 'm'
      : a >= 1e3 ? (a / 1e3).toFixed(1) + 'k'
        : String(Math.round(a));
  return '$' + s.replace(/\.00(?=[a-z]?$)/, '');
}

/** 门槛结论用词：标准馆是「已/未解锁」，专业馆才是「条件达标/不达标」（两件事，别混） */
export function reqStateText(e: GymReqEval | null, isExp = false): string {
  if (!e) return '门槛待判定';
  if (isExp) return e.met ? '已解锁' : '未解锁';
  return e.met === null ? '门槛待判定' : e.met ? '条件达标' : '条件不达标';
}

// ── 基础量 ──

export function latestOf(snapshots: TrainingSnapshot[]): TrainingSnapshot | null {
  return snapshots.length ? snapshots[snapshots.length - 1] : null;
}

export function statsOf(snapshot: TrainingSnapshot | null): Record<StatKey, number> {
  const out = {} as Record<StatKey, number>;
  for (const k of STAT_KEYS) out[k] = statValue(snapshot, k);
  return out;
}

export function validOf(snapshot: TrainingSnapshot | null): boolean {
  return !!snapshot && STAT_KEYS.some((k) => statValue(snapshot, k) > 0);
}

// ── 健身房 / 加成 ──

export function effectiveGymOf(params: TrainingViewParams, gymInfo: GymInfoLike): Gym | null {
  return gymById(params.gymId ?? gymInfo.gymId);
}

export function autoGymNameOf(gymInfo: GymInfoLike): string {
  return gymInfo.gymName ?? gymById(gymInfo.gymId)?.name ?? '未识别';
}

/** 正在模拟别家馆（点选了不是游戏里当前馆的那家）——所有结论都要为此加一句说明 */
export function simGymOf(params: TrainingViewParams, gymInfo: GymInfoLike): Gym | null {
  const g = effectiveGymOf(params, gymInfo);
  if (!g || params.gymId == null || g.id === gymInfo.gymId) return null;
  return g;
}

export function isUnlockedIn(gymInfo: GymInfoLike, gymId: number): boolean {
  return !(gymInfo.unlockedIds?.includes(gymId) === false);
}

export function bonusRowsOf(gymInfo: GymInfoLike, params: TrainingViewParams): BonusRow[] {
  return buildBonusRows((gymInfo.perkHits ?? []) as never, params.bonusOverrides ?? {}, Number(params.extraMultPct) || 0);
}

export function bonusByStatOf(rows: BonusRow[]): Record<StatKey, number> {
  const out = {} as Record<StatKey, number>;
  for (const k of STAT_KEYS) out[k] = bonusMultiplier(rows, k);
  return out;
}

/** 「锻炼一次」的 Happy：留空取快照当前值（Happy 项是连续 ln，掉一点就少一点） */
export function happyNextOf(snapshot: TrainingSnapshot | null, params: TrainingViewParams): number {
  const o = Number(params.happyOverride);
  if (Number.isFinite(o) && o > 0) return o;
  return snapshot?.happyCur || snapshot?.happyMax || 1000;
}

/** 一切长线计算（天数/日成本/到目标花费/校准）的 Happy：留空取满状态 */
export function happyPlanOf(snapshot: TrainingSnapshot | null, params: TrainingViewParams): number {
  const o = Number(params.happyOverride);
  if (Number.isFinite(o) && o > 0) return o;
  return snapshot?.happyMax || snapshot?.happyCur || 1000;
}

export function happySrcOf(snapshot: TrainingSnapshot | null, params: TrainingViewParams, now: number): string {
  if (Number(params.happyOverride) > 0) return '手填覆盖';
  const ts = snapshot?.ts;
  if (!ts) return '快照';
  const mins = Math.max(0, Math.round((now - ts) / 60000));
  return mins < 60 ? `快照 ${mins} 分钟前` : `快照 ${(mins / 60).toFixed(1)} 小时前`;
}

/** 单枪期望增益（按「当前」happy 口径） */
export function nextPerTrainOf(
  snapshot: TrainingSnapshot | null, gym: Gym | null, focus: StatKey, happy: number, bonusByStat: Record<StatKey, number>,
): number {
  if (!gym) return 0;
  return gainPerTrain(statValue(snapshot, focus), happy, gymDots(gym, focus), gym.energy, bonusByStat[focus] ?? 1, focus);
}

/** 「happy 每降 1,000 单枪少多少」（ln 项斜率随 happy 变，直接两次求值） */
export function happySensitivityOf(
  snapshot: TrainingSnapshot | null, gym: Gym | null, focus: StatKey, happy: number, bonusByStat: Record<StatKey, number>,
): number {
  const p = nextPerTrainOf(snapshot, gym, focus, happy, bonusByStat);
  if (p <= 0 || !gym) return 0;
  const below = Math.max(0, happy - 1000);
  const g = gainPerTrain(statValue(snapshot, focus), below, gymDots(gym, focus), gym.energy, bonusByStat[focus] ?? 1, focus);
  return Math.max(0, p - g);
}

/** 单次实测区间（公式随机项 ±C） */
export function focusBandOf(perTrain: number, focus: StatKey): { lo: number; hi: number; pct: number } | null {
  const b = gainBand(perTrain, focus);
  return b.pct > 0 && b.hi > 0 ? b : null;
}

// ── 四维计划 ──

export function plansOf(input: {
  snapshot: TrainingSnapshot[] extends never ? never : TrainingSnapshot | null;
  gym: Gym | null;
  happy: number;
  bonusByStat: Record<StatKey, number>;
  params: TrainingViewParams;
}): StatPlan[] {
  const { snapshot, gym, happy, bonusByStat, params } = input;
  return statPlanTable({
    stats: statsOf(snapshot),
    happy,
    gym,
    bonusByStat,
    dailyEnergy: params.dailyEnergy,
    targets: params.customTargets,
    utilPct: params.utilizationPct,
  });
}

export function focusPlanOf(plans: StatPlan[], focus: StatKey): StatPlan | null {
  return plans.find((p) => p.stat === focus) ?? null;
}

export function fastestOf(plans: StatPlan[]): number | null {
  const d = plans.filter((p) => p.days != null && p.days > 0).map((p) => p.days as number);
  return d.length ? Math.min(...d) : null;
}

export function progressOf(p: StatPlan): number {
  return p.target > 0 ? Math.min(100, (p.value / p.target) * 100) : 0;
}

/** 每属性实测日均（模式 A；只用于对账，不参与天数） */
export function measuredMeansOf(snapshots: TrainingSnapshot[], valid: boolean): Partial<Record<StatKey, number | null>> {
  const out: Partial<Record<StatKey, number | null>> = {};
  for (const s of STAT_KEYS) out[s] = valid ? (dailyGainStats(snapshots, s)?.mean ?? null) : null;
  return out;
}

/**
 * 实测日均 ÷ 当前参数模型日均：只用于对账提示，不参与天数（用户口径 2026-12-01）。
 * 取实测日均最大的属性（数据最厚的一维）。
 */
export function driftOf(input: {
  snapshots: TrainingSnapshot[]; valid: boolean; gym: Gym | null; happy: number; params: TrainingViewParams;
  bonusByStat: Record<StatKey, number>;
}): { ratio: number; stat: StatKey } | null {
  const { snapshots, valid, gym, happy, params, bonusByStat } = input;
  if (!gym) return null;
  const trains = trainsPerDay(params.dailyEnergy, gym.energy);
  if (!(trains > 0)) return null;
  const means = measuredMeansOf(snapshots, valid);
  const latest = latestOf(snapshots);
  let best: { mean: number; ratio: number; stat: StatKey } | null = null;
  for (const s of STAT_KEYS) {
    const mean = means[s] ?? 0;
    if (!(mean > 0)) continue;
    const model = gainPerTrain(statValue(latest, s), happy, gymDots(gym, s), gym.energy, bonusByStat[s] ?? 1, s) * trains;
    if (model > 0 && (!best || mean > best.mean)) best = { mean, ratio: mean / model, stat: s };
  }
  return best ? { ratio: best.ratio, stat: best.stat } : null;
}

/** 聚焦属性实测日均 + 对照行（不参与天数） */
export function measLineOf(input: {
  snapshots: TrainingSnapshot[]; valid: boolean; focus: StatKey; plan: StatPlan | null;
  params: TrainingViewParams; drift: { ratio: number; stat: StatKey } | null; fmtShort: (n: unknown) => string;
}): string {
  const { snapshots, valid, focus, plan, params, drift, fmtShort } = input;
  if (!valid) return '';
  const s = dailyGainStats(snapshots, focus);
  if (!s) return '';
  const driftLine = drift ? `与当前参数模型日均相差 ${((drift.ratio - 1) * 100).toFixed(1)}%（按${STAT_LABELS[drift.stat]}实测）` : '';
  const warn = drift && Math.abs(drift.ratio - 1) > 0.1
    ? '⚠ 偏差超过 10%：实际能量 / Happy / 加成多半与参数不一致，天数仍按参数模拟，请核对参数'
    : '';
  const a = plan && plan.target - plan.value > 0 ? projectModeA(plan.target - plan.value, s, params.utilizationPct) : null;
  const alt = a ? `按实测日均外推 ${a.days} 天（区间 ${a.daysLow}~${a.daysHigh}）` : '';
  return [`实测日均 ${fmtShort(s.mean)}/天（σ ${fmtShort(s.std)}，${s.samples} 个差值样本）`, driftLine, alt, warn]
    .filter(Boolean).join(' · ');
}

/** 到达日（本地日历） */
export function etaOf(days: number | null | undefined, now: number): string {
  if (!days) return '—';
  const dt = new Date(now);
  dt.setDate(dt.getDate() + days);
  const p = (n: number) => String(n).padStart(2, '0');
  return `${dt.getFullYear()}-${p(dt.getMonth() + 1)}-${p(dt.getDate())}`;
}

export function noForecastReasonOf(gym: Gym | null, focusDots: number, dailyEnergy: number): string {
  if (!gym) return '未识别当前健身房（下方计划里手选）';
  if (focusDots <= 0) return '所选健身房不能训练该属性';
  if (!(dailyEnergy > 0)) return '每日能量需大于 0';
  return '数据不足';
}

// ── xan 终身额度 ──

export function xanNeedOf(days: number | null | undefined, xans: number): number {
  return (days ?? 0) * Math.max(0, Math.floor(xans));
}

export function xanPctOf(xantaken: number, cap: number): number {
  return Math.min(100, (Math.min(xantaken, cap) / cap) * 100);
}

export function xanNoteOf(input: {
  xans: number; days: number | null | undefined; xantaken: number; fmtInt: (n: unknown) => string;
}): string {
  const { xans, days, xantaken, fmtInt } = input;
  if (xans <= 0) return '纯自然回复，不耗 xan';
  const budget = xanBudget(xantaken);
  const need = xanNeedOf(days, xans);
  if (budget.inSteadyState) return `已越过安全阈值，处于强制过量机制稳态（到目标约需 ${fmtInt(need)} 颗）`;
  if (need > budget.remaining) return `到目标需 ${fmtInt(need)} 颗，超出安全余额 ${budget.remaining} 颗 → 将进入强制过量机制`;
  return `到目标需 ${fmtInt(need)} 颗，在安全余额内`;
}

// ── 经济 ──

export function costPerDayOf(input: {
  params: TrainingViewParams; xanPrice: number | null; pointPrice: number | null; refillPoints: number;
}): number {
  const { params, xanPrice, pointPrice, refillPoints } = input;
  const xan = params.xanPriceManual ?? xanPrice ?? 0;
  const point = params.pointPriceManual ?? pointPrice ?? 0;
  return economics(1, params.xans, params.refill, xan, point, refillPoints).perDay;
}

/** 未识别当前健身房 / 自动价缺失（只在异常时非空） */
export function issuesOf(input: {
  latest: TrainingSnapshot | null; valid: boolean; gym: Gym | null;
  xan: number | null; point: number | null;
}): string[] {
  const { latest, valid, gym, xan, point } = input;
  const out: string[] = [];
  if (latest && !valid) out.push('四维读取失败（快照全 0）：点「更多数据 → 覆盖」重拍；反复失败请换 Minimal 级 key（battlestats 需要）');
  if (!gym) out.push('未识别当前健身房——下方计划里手选即可');
  if (xan == null) out.push('xan 自动价缺失——计划里手填单价');
  if (point == null) out.push('点数自动价缺失——计划里手填每点单价');
  return out;
}

// ── 健身房选择表 ──

export function gymRowsOf(input: {
  gymInfo: GymInfoLike; params: TrainingViewParams; stats: Record<StatKey, number> | null; drugs: { xan: number; ext: number } | null; autoName: string;
}): GymRow[] {
  const { gymInfo, params, stats, drugs, autoName } = input;
  const ctx = { stats, drugs, unlockedIds: gymInfo.unlockedIds };
  const build = (g: Gym | null, unlocked: boolean, key: string, id: number | null, name: string): GymRow => {
    const req = g ? evaluateGymReq(g, ctx) : null;
    const reqText = g ? gymRequirementText(g) : '';
    let note = '';
    if (g && req && (!unlocked || g.special)) {
      const head = !unlocked && g.req.kind === 'exp' ? `需 Gym EXP ${moneyShort(g.req.exp)}` : reqStateText(req, g.req.kind === 'exp');
      note = `${moneyShort(g.cost)} · ${head}`;
    }
    return {
      key, id, name,
      dots: g ? g.dots : null,
      energy: g?.energy ?? null,
      special: !!g?.special,
      unlocked,
      selected: (params.gymId ?? null) === id,
      isCurrent: !!g && g.id === gymInfo.gymId,
      sim: (params.gymId ?? null) === id && !!g && g.id !== gymInfo.gymId,
      cost: g?.cost ?? null,
      reqText,
      req,
      note,
    };
  };
  const cur = gymById(gymInfo.gymId);
  const rows: GymRow[] = [build(cur, true, 'auto', null, `自动 · 当前 ${autoName}`)];
  for (const g of GYM_TABLE) rows.push(build(g, isUnlockedIn(gymInfo, g.id), String(g.id), g.id, `#${g.id} ${g.name}`));
  return rows;
}

/** 选中馆的门槛判定（结论区提示「按当前数据不满足」用） */
export function selectedRowOf(rows: GymRow[]): GymRow | null {
  return rows.find((r) => r.selected) ?? null;
}

/** 标准馆的「已/未解锁」、邀请馆的「仅限邀请」已说明一切，不再重复 detail */
export function selectedDetailOf(row: GymRow | null, gym: Gym | null): string {
  if (!row?.req || !gym) return '';
  return gym.req.kind === 'exp' || gym.req.kind === 'invite' ? '' : row.req.detail;
}

/** 不满足门槛时的提示：未解锁（还没开过会员）与「掉档会被踢出」是两回事 */
export function selectedWarnOf(row: GymRow | null, gym: Gym | null): string {
  if (!row || !gym || row.req?.met !== false) return '';
  if (!row.unlocked) return `⚠ 这家馆还没解锁（${gym.special ? '前置馆或属性条件未满足' : 'Gym EXP 未达标'}）；下面的天数仍按该馆 dots 模拟`;
  return '⚠ 按当前数据不满足该馆门槛——已有会员会被踢出、也开不了新会员；下面的天数仍按该馆 dots 模拟';
}

/** 历史（近 30 条，含聚焦属性 Δ；倒序） */
export function histRowsOf(snapshots: TrainingSnapshot[], focus: StatKey): Array<{ snap: TrainingSnapshot; delta: number | null }> {
  const chrono = snapshots.slice(-30);
  const rows = chrono.map((snap, i) => ({
    snap,
    delta: i > 0 ? statValue(snap, focus) - statValue(chrono[i - 1], focus) : null,
  }));
  return rows.reverse();
}

/** 目标输入框的默认值（下一个 1b 里程碑） */
export function defaultTargetOf(snapshot: TrainingSnapshot | null, focus: StatKey): number {
  return defaultTarget(statValue(snapshot, focus));
}

