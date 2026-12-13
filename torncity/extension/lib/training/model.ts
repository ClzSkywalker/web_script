// 训练规划模型层（纯函数，Node 可测）—— 目标规则 / 双模式预测 / 经济测算 / xan 额度
// 口径：docs/训练规划/需求文档.md §4.2~§4.4、技术文档 §4
import { STAT_CONSTANTS, STAT_KEYS, gymDots, type Gym, type StatKey } from './gyms';
import { gainPerTrain, trainsPerDay } from './formula';

export const ONE_B = 1e9;

export interface TrainingSnapshot {
  date: string;                       // 内部日期键（todayKey = Torn 日，UTC 00:00 切）
  ts: number;
  strength: number;
  defense: number;
  speed: number;
  dexterity: number;
  happyCur: number;
  happyMax: number;
  energyMax: number;
  xantaken: number;                   // 终身累计（personalstats）
  exttaken?: number;                  // 终身 Ecstasy 累计（同上；老快照无此字段）
  donator: number;                    // 0/1/2/3（basic）
  gymId: number | null;
  // ── 总仪表盘交叉校验字段（D17 后计数以日志为准，这里只做交叉；老快照无 → undefined = 缺失） ──
  // F2 实测（2026-12-06，v1 personalstats 214 键）：无 busts / offenses 键（bust / 犯罪次数交叉不可行，
  // 以日志为准）；refills = energy refill 累计、nerverefills = nerve refill 累计、traveltimes = 飞行累计
  refills?: number;                   // 终身 energy refill 累计（F2 实测 274）
  nerverefills?: number;              // 终身 nerve refill 累计（F2 实测 1）
  travels?: number;                   // 终身飞行累计（traveltimes，F2 实测 1075）
}

export const statValue = (snap: TrainingSnapshot | undefined | null, stat: StatKey): number =>
  Number(snap?.[stat]) || 0;

/** 默认目标规则：当前值 < 1b → 1b；否则下一个 1b 整数界（严格大于；恰好 2b → 3b） */
export function defaultTarget(stat: number): number {
  const v = Number(stat) || 0;
  if (v < ONE_B) return ONE_B;
  return (Math.floor(v / ONE_B) + 1) * ONE_B;
}

// ── 模式 A：实测外推 ──

export interface GainStats { mean: number; median: number; std: number; samples: number }

/** 快照间隔下限：不足 2 小时的两条快照差值几乎全是随机项与 happy 抖动，不成样本 */
const MIN_GAP_DAYS = 2 / 24;
/** 早期快照没有 ts（历史行）时的默认间隔 */
const DEFAULT_GAP_DAYS = 1;

/**
 * 相邻快照的日均速率统计（≥2 条快照才产出；null = 无法计算）
 *
 * ⚠ 差值必须按**实际间隔**归一化到「每天」：快照是打开页面时顺手记的，间隔通常不是整日。
 * 2026-11-30 实测踩过：11-29 23:52 → 11-30 08:41 只隔 8.8 小时，速度 +1,621,410，
 * 直接当成「一天涨 1.62m」会把公式日均 4.44m 校准成 ×0.36（416 天，实际约 153 天）。
 */
export function dailyGainStats(snaps: TrainingSnapshot[], stat: StatKey): GainStats | null {
  const arr = (snaps || []).filter((s) => s && s.date).sort((a, b) => (a.date < b.date ? -1 : 1));
  const rates: number[] = [];
  for (let i = 1; i < arr.length; i++) {
    const d = statValue(arr[i], stat) - statValue(arr[i - 1], stat);
    if (!Number.isFinite(d)) continue;
    const gapMs = Number(arr[i].ts) - Number(arr[i - 1].ts);
    const gapDays = gapMs > 0 ? gapMs / 86_400_000 : DEFAULT_GAP_DAYS;
    if (gapDays < MIN_GAP_DAYS) continue;
    rates.push(d / gapDays);
  }
  if (!rates.length) return null;
  const sorted = [...rates].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  const median = sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
  const mean = rates.reduce((a, b) => a + b, 0) / rates.length;
  const variance = rates.reduce((a, b) => a + (b - mean) ** 2, 0) / rates.length; // 总体方差
  return { mean, median, std: Math.sqrt(variance), samples: rates.length };
}

export interface ProjectionA { days: number; daysLow: number; daysHigh: number }

/** 模式 A：天数 = ceil(剩余 × 100/有效占比 ÷ 日均)；区间按 mean±σ 反解（σ≥mean 时保守侧封顶） */
export function projectModeA(remaining: number, stats: GainStats, utilPct: number): ProjectionA | null {
  const rem = Number(remaining) || 0;
  if (rem <= 0 || !stats || !(stats.mean > 0)) return null;
  const util = Math.min(100, Math.max(1, Number(utilPct) || 100)) / 100;
  const days = Math.ceil(rem / util / stats.mean);
  const hiMean = stats.mean + stats.std;                       // 乐观：增益偏高 → 天数更少
  const loMean = stats.mean - stats.std;                       // 保守：增益偏低 → 天数更多
  const daysLow = Math.max(1, Math.ceil(rem / util / hiMean));
  const daysHigh = loMean <= 0 ? days : Math.max(days, Math.ceil(rem / util / loMean));  // σ≥mean：保守侧无解，封顶为点估计
  return { days, daysLow, daysHigh };
}

// ── 模式 B：参数模拟 ──

export interface PlanContext {
  stat: StatKey;
  s: number;                // 当前基础属性（快照）
  happy: number;            // 当前 happy（快照或覆盖）
  dots: number;             // 所选健身房该属性 dots（0 = 不可练）
  energyPerTrain: number;   // 单枪能量（健身房表）
  perkMult: number;         // ∏(1+Pᵢ)：perks 自动 × 额外手填
  dailyEnergy: number;      // 计划每日能量
}

/** 模型日均增益（未校准）：floor(每日能量/单枪能量) × 单枪增益 */
export function modelDailyGain(ctx: PlanContext): number {
  const trains = trainsPerDay(ctx.dailyEnergy, ctx.energyPerTrain);
  if (trains <= 0) return 0;
  return trains * gainPerTrain(ctx.s, ctx.happy, ctx.dots, ctx.energyPerTrain, ctx.perkMult, ctx.stat);
}

export interface ProjectionB { days: number; dailyGain: number; calibration: number | null }

export interface ProjectionIter {
  days: number;
  dailyGain: number;        // 起始日（当前属性）日均
  dailyGainEnd: number;     // 到达目标当日日均
}

/**
 * 逐日复利外推：每天用「当天属性」重算单次增益再累加，而不是把当前单次增益
 * 当成未来每一天的固定值（属性越高，单次 train 收益越大，线性外推会高估天数）。
 * calibration：实测日均 ÷ 当前模型日均（无实测 → 按 1）。有校准时有效训练日占比已隐含在
 * 实测日均里，不再重复折算；无校准时按 utilPct 折算。
 */
export function projectIterative(
  remaining: number, ctx: PlanContext, calibration: number | null, utilPct: number, maxDays = 20_000,
): ProjectionIter | null {
  let rem = Number(remaining) || 0;
  if (rem <= 0) return null;
  let s = Number(ctx.s) || 0;
  const util = Math.min(100, Math.max(1, Number(utilPct) || 100)) / 100;
  const cal = calibration != null && calibration > 0 ? calibration : 1;
  const dayFactor = calibration != null && calibration > 0 ? cal : cal * util;
  const gainAt = (stat: number): number => gainPerTrain(
    stat, ctx.happy, ctx.dots, ctx.energyPerTrain, ctx.perkMult, ctx.stat,
  ) * trainsPerDay(ctx.dailyEnergy, ctx.energyPerTrain) * dayFactor;
  const first = gainAt(s);
  if (!(first > 0)) return null;
  let days = 0;
  let last = first;
  while (rem > 0 && days < maxDays) {
    last = gainAt(s);
    if (!(last > 0)) return null;
    rem -= last;
    s += last;
    days++;
  }
  return { days, dailyGain: first, dailyGainEnd: last };
}

/** 模式 B：校准系数 = 实测日均 ÷ 模型日均（无实测 → null，按 1 计） */
export function projectModeB(
  remaining: number, ctx: PlanContext, measuredMean: number | null, utilPct: number,
): ProjectionB | null {
  const rem = Number(remaining) || 0;
  if (rem <= 0) return null;
  const model = modelDailyGain(ctx);
  if (!(model > 0)) return null;
  const calibration = measuredMean != null && measuredMean > 0 ? measuredMean / model : null;
  const gain = model * (calibration ?? 1);
  const util = Math.min(100, Math.max(1, Number(utilPct) || 100)) / 100;
  return { days: Math.ceil(rem / util / gain), dailyGain: gain, calibration };
}

// ── 四维计划对比（天数为主口径） ──

export interface StatPlan {
  stat: StatKey;
  value: number;            // 当前基础属性
  target: number;           // 该属性的目标（自定义优先，否则默认里程碑规则）
  dots: number;             // 本馆该属性 dots（0 = 本馆不可练）
  bonusMult: number;        // 该属性加成乘数 ∏(1+pct/100)（各属性可不同）
  perTrain: number;         // 当前条件下锻炼一次的期望增量
  days: number | null;      // 逐日复利到目标天数（0 = 已达成；null = 算不出）
  dailyGain: number;        // 首日日均（含校准系数）
  dailyGainEnd: number;     // 到达目标当日日均
}

/**
 * 四维各自「到下一个里程碑要几天」，同一馆、同一 Happy、同一计划能量下并排比较。
 * 天数 = 该属性自己的 projectIterative 结果（逐日复利）。
 * calibration 由调用方算一次并四维共用：实测日均里已经含「能量实际投在哪」，逐属性校准会
 * 把「没练这个属性」当成公式偏差，把没分配能量的属性算成几千天（v0.5.12 实测踩过）。
 */
export function statPlanTable(opts: {
  stats: Partial<Record<StatKey, number>>;
  happy: number;
  gym: Gym | null;
  bonusByStat: Partial<Record<StatKey, number>>;
  dailyEnergy: number;
  targets?: Partial<Record<StatKey, number>>;
  calibration?: number | null;
  utilPct?: number;
}): StatPlan[] {
  const gym = opts.gym;
  if (!gym) return [];
  return STAT_KEYS.map((stat) => {
    const value = Number(opts.stats?.[stat]) || 0;
    const dots = gymDots(gym, stat);
    const b = Number(opts.bonusByStat?.[stat]);
    const bonusMult = Number.isFinite(b) && b > 0 ? b : 1;
    const perTrain = gainPerTrain(value, opts.happy, dots, gym.energy, bonusMult, stat);
    const custom = Number(opts.targets?.[stat]);
    const target = Number.isFinite(custom) && custom > 0 ? custom : defaultTarget(value);
    const ctx: PlanContext = {
      stat, s: value, happy: opts.happy, dots, energyPerTrain: gym.energy,
      perkMult: bonusMult, dailyEnergy: opts.dailyEnergy,
    };
    const cal = Number(opts.calibration);
    const remaining = target - value;
    const proj = remaining > 0
      ? projectIterative(remaining, ctx, Number.isFinite(cal) && cal > 0 ? cal : null, opts.utilPct ?? 100)
      : null;
    return {
      stat, value, target, dots, bonusMult, perTrain,
      days: remaining <= 0 ? 0 : (proj ? proj.days : null),
      dailyGain: proj ? proj.dailyGain : 0,
      dailyGainEnd: proj ? proj.dailyGainEnd : 0,
    };
  });
}

/**
 * 单次增益的公式随机项区间（需求 §5）。公式为 dS = S_p/(200000+rand(−C,C)) × G × E × ∏(1+Pᵢ)，
 * 预测用期望值（随机项取 0），所以任何**单次**实测都会落在 期望×(200000/(200000±C)) 之内：
 * 速度 C=1350 → ±0.68%，力量 ±0.35%，敏捷 ±0.50%，防御 ±0.75%。
 * 天数累计用期望值是对的（随机项均值为 0），这里只解释「为什么单枪会偏一点」。
 */
export function gainBand(perTrain: number, stat: StatKey): { lo: number; hi: number; pct: number } {
  const base = Number(perTrain) || 0;
  const c = STAT_CONSTANTS[stat]?.C ?? 0;
  if (base <= 0 || c <= 0) return { lo: 0, hi: 0, pct: 0 };
  return {
    lo: (base * 200_000) / (200_000 + c),
    hi: (base * 200_000) / (200_000 - c),
    pct: c / 200_000,
  };
}

// ── 经济测算 ──

export interface CostSplit { perDay: number; total: number; xanPart: number; refillPart: number }

/** 日成本 = nXan×P(xan) + refill×30×P(point)；总花费 = 日成本 × 预计天数 */
export function economics(
  days: number, xans: number, refill: boolean, xanPrice: number, pointPrice: number, refillPoints: number,
): CostSplit {
  const n = Math.max(0, Math.floor(Number(days) || 0));
  const nx = Math.max(0, Number(xans) || 0);
  const px = Math.max(0, Number(xanPrice) || 0);
  const pp = Math.max(0, Number(pointPrice) || 0);
  const xanPart = nx * px;
  const refillPart = refill ? Math.max(0, Number(refillPoints) || 0) * pp : 0;
  const perDay = xanPart + refillPart;
  return { perDay, total: perDay * n, xanPart, refillPart };
}

// ── xan 终身额度（手册：终身 xan+摇头丸 ≤150，超出触发强制过量机制） ──

export function xanBudget(xantaken: number): { remaining: number; inSteadyState: boolean } {
  const used = Math.max(0, Number(xantaken) || 0);
  const CAP = 150;
  return { remaining: Math.max(0, CAP - used), inSteadyState: used >= CAP };
}

/** 可持续性提示文案（无风险返回 null） */
export function xanBudgetWarn(xantaken: number, xans: number, days: number): string | null {
  const nx = Math.max(0, Math.floor(Number(xans) || 0));
  const n = Math.max(0, Math.ceil(Number(days) || 0));
  if (nx <= 0 || n <= 0) return null;
  const { remaining, inSteadyState } = xanBudget(xantaken);
  if (inSteadyState) {
    return `已累计使用 ${Math.floor(Number(xantaken) || 0)} 颗（≥150 安全阈值），处于强制过量机制稳态，按 ${nx} xan/天推进请自行评估禁练损耗`;
  }
  const need = n * nx;
  if (need > remaining) {
    return `按当前方案到目标约需 ${need} 颗 xan，超出终身安全余额 ${remaining} 颗——超过后将进入强制过量/禁练循环，建议调低 xan 数或分阶段规划`;
  }
  return null;
}

/** 供 UI 的 A/B/C 常数只读引用（避免直接 import gyms 内部结构） */
export const statConstantsOf = (stat: StatKey) => STAT_CONSTANTS[stat];

// ── 总仪表盘：快照差值（docs/总仪表盘/需求文档.md §12.2，D5/D17） ──
// 2026-12-10 起只服务 personalstats 交叉校验；gym 增量改走 aggregateGymDays（当日 Gym 日志），
// 快照四维差保留在结果里仅为兼容/诊断，不再进入 KPI。

/** personalstats 交叉差值：null = 任一侧快照缺该字段（老快照），不可交叉——绝不把缺失当 0 减 */
export type PsCross = {
  [K in 'xantaken' | 'exttaken' | 'refills' | 'nerverefills' | 'travels']: number | null;
};

export interface SnapshotDeltas {
  /** 快照四维差（兼容/诊断用；KPI 不再消费，负值原样返回） */
  stats: Record<StatKey, number>;
  /** personalstats 累计差（交叉校验） */
  ps: PsCross;
  /** 两次采集间隔 ms；todayTs = 今日快照 ts（毫秒） */
  gapMs: number;
  todayTs: number;
}

const psVal = (snap: TrainingSnapshot | null | undefined, key: keyof PsCross): number | null => {
  const v = snap?.[key];
  return v === undefined ? null : Math.max(0, Number(v) || 0);
};
const psMinus = (a: number | null, b: number | null): number | null => (a === null || b === null ? null : a - b);

/**
 * 相邻两日快照差值。yesterday 为 null（今日快照是该日首条）→ 整体 null（§6 降级：显示「—」，
 * 不造 0）。gap 不做最小间隔过滤（dailyGainStats 的 MIN_GAP_DAYS 是日均速率口径，这里如实展示）。
 */
export function snapshotDeltas(today: TrainingSnapshot, yesterday: TrainingSnapshot | null | undefined): SnapshotDeltas | null {
  if (!today || !yesterday) return null;
  const num = (v: number) => (Number.isFinite(Number(v)) ? Number(v) : 0);
  const keys: (keyof PsCross)[] = ['xantaken', 'exttaken', 'refills', 'nerverefills', 'travels'];
  const ps = {} as PsCross;
  for (const k of keys) ps[k] = psMinus(psVal(today, k), psVal(yesterday, k));
  return {
    stats: {
      strength: num(today.strength) - num(yesterday.strength),
      defense: num(today.defense) - num(yesterday.defense),
      speed: num(today.speed) - num(yesterday.speed),
      dexterity: num(today.dexterity) - num(yesterday.dexterity),
    },
    ps,
    gapMs: Math.max(0, num(today.ts) - num(yesterday.ts)),
    todayTs: num(today.ts),
  };
}
