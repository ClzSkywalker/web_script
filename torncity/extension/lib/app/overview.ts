// 应用层用例：总仪表盘（本地可算部分）—— 跨域编排的唯一位置（DDD 应用服务，同 lib/app/dashboard.ts 的角色）
// 状态栏的实时数据（user/bars,cooldowns,status,travel 合并 selection）不在这里：store 层拉取后与本视图合并。
// 数据通道（docs/总仪表盘/需求文档.md §12.2）：当日计数走日志聚合（aggregateDay，D17）；
// gym 属性增量与训练规划「实际锻炼记录」同源——aggregateGymDays 按 Torn 日切当日 Gym train 日志求和；
// 快照差值保留给 personalstats 交叉校验，不再驱动 KPI（2026-12-10 用户裁定：滚动快照窗口不等于“今日”）。
import { todayKey } from '../utils/date';
import { aggregateDay } from '../economy';
import { aggregateGymDays, snapshotDeltas, STAT_KEYS, type PsCross, type StatKey, type TrainingSnapshot } from '../training';
import { buildRows, type FinanceRecord } from '../finance';
import type { ItemQuote, RawLogEntry } from '../economy';

export interface OverviewLocalInput {
  /** 训练日快照（升序由本函数防御排序） */
  snaps: TrainingSnapshot[];
  /** 当日 UTC 窗口 [from, to] 的日志行（store 层经 readLogs 映射成 RawLogEntry） */
  entries: RawLogEntry[];
  quotes: Map<number, ItemQuote>;
  pointsPrice: number | null;
  /** 经营记录（finance 域 FinanceRecord，buildRows 内部按 raw/cols 取数） */
  financeRows: FinanceRecord[];
  /** 公司 profile（员工域弱类型口径，同 buildKpis 直读 daily_income / weekly_income / name） */
  profile: Record<string, any> | null;
  /** 当日公司利润分成（经济账本 company_profit 项的输入，老板全额 / 代持分成由 store 按配置算） */
  companyIncome: number;
  /** 当日 UTC 窗口 [from, to]（秒） */
  from: number;
  to: number;
  /** 日志覆盖到的最新时刻（新鲜度副标「账本截至 HH:MM」，store 从 coverage 表取） */
  coveredAt: number | null;
  /** 当前时刻（秒，与 from/to 同单位；内部换算 todayKey 的毫秒） */
  now: number;
  /**
   * 经济模块配置透传（与经济收益页同源）：不传就会用默认值解析，
   * 同一份日志在两张表上会算出不同的净额——「转给老板的分成」被记成支出、
   * 帮派物资被记成自己的物品、赌场开关不一致，都是从这里来的。
   */
  includeCasino?: boolean;
  principalXids?: number[];
  memoOverrides?: Record<string, 'faction' | 'own'>;
  companyMode?: 'director' | 'proxy' | 'none';
}

/** gym 当日增量（四维，来自官方 Gym train 日志的 *_increased 之和） */
export type GymDelta = { [K in StatKey]: number };

export interface OverviewLocal {
  /** gym 属性增量（Torn 日 00:00 → 统计时刻，与训练规划「实际锻炼记录」同口径）。null = 日志未就绪 */
  gym: { stats: GymDelta; /** 统计窗口截止时刻（秒，UTC） */ at: number } | null;
  /** 兼容字段：日志口径不存在“四维回退”，恒 false（视图保留降级分支） */
  gymStale: boolean;
  /** personalstats 交叉差值（null = 不可交叉）。与日志计数对不上时以日志为准并 log（store 层职责） */
  cross: PsCross | null;
  /** 飞花净利（D4，2026-12-07 修订：当日买入物品按当前市值 − 实付，归属购买当日；卖出价不参与）；机票费不计入口径 */
  flyProfit: number;
  /** 当日海外买入中查不到市值的物品件数（未计入 flyProfit，视图如实标注） */
  flyUnpricedQty: number;
  /** 飞行趟数（D17 日志通道：Travel depart 条数） */
  trips: number;
  /** crime 收入（D14：现金净 + 物品折价）与 crime 维度 nerve（Σ data.nerve，F2 实测口径） */
  crime: { cashNet: number; itemValue: number; total: number; nerve: number };
  /** 吃药个数（xan / ext） */
  drugs: { xan: number; ext: number; total: number };
  /** refill 分列（D17：Energy / Nerve） */
  refills: { energy: { count: number; points: number }; nerve: { count: number; points: number } };
  /** nerve 消耗（D16 F2 实测口径：犯罪 Σ data.nerve + bust Σ data.nerve_used） */
  nerve: { crime: number; bust: number; total: number };
  /** 发起攻击的能量消耗（F2 实测：Attack* 日志 data.energy_used；D6 energy 卡备用） */
  attackEnergy: number;
  /** 当日 bust（越狱成功，D17 日志通道） */
  busts: number;
  income: {
    /** 钱+物合并净额（口径 B，D14）= cashIn + itemIn − cashOut − itemConsume − itemTransfer */
    net: number;
    cashIn: number;
    cashOut: number;
    /** 物品流入市值（收入侧，与经济页「收入 = 现金 + 物品流入」同一项） */
    itemIn: number;
    /** 物品消耗市值（自用 / 损失） */
    itemConsume: number;
    /** 物品流出市值（卖出 / 赠予） */
    itemTransfer: number;
    /** 物品净变动 = itemIn − itemConsume − itemTransfer */
    itemNet: number;
    /** 分类构成原料（现金账分类行，UI 取收入侧 top；飞花净利在 aggregate 层按买入腿算好直接给） */
    categories: { label: string; category: string; dir: 'in' | 'out'; amount: number }[];
    /** 公司卡：最新落库日报的营收与利润（§3.3，落库日期如实标注） */
    companyProfit: number | null;
    companyRevenue: number | null;
    companyDate: string | null;
    /** 官方日报结算 / 周滚动（公司数据缓存，弱类型直读同 buildKpis 口径） */
    officialDaily: number | null;
    officialWeekly: number | null;
    companyName: string | null;
    /** 当日公司利润分成（构成条 company_profit 项） */
    companyIncomeDay: number;
    coveredAt: number | null;
  };
}

/**
 * 总仪表盘本地视图：训练快照（训练域）+ 当日账本（经济域）+ 经营数据（经营域）+ 公司 profile（员工域）
 * → 视图模型。companyIncome 由 store 按经济模块 companyIncomeFor 同款口径算好传入（老板全额 / 代持分成）。
 */
export function buildOverviewLocal(input: OverviewLocalInput) {
  const snaps = [...(input.snaps || [])].filter((s) => s && s.date).sort((a, b) => (a.date < b.date ? -1 : 1));
  const tk = todayKey(new Date(input.now * 1000));   // input.now 是秒（与 from/to 同单位），todayKey 吃毫秒
  const todayIdx = snaps.findIndex((s) => s.date === tk);
  // 快照差只服务 cross（personalstats 交叉校验）；KPI 不再消费它——滚动采集窗口 ≠ Torn 当日。
  const todaySnap = todayIdx >= 0 ? snaps[todayIdx] : null;
  const yesterdaySnap = todayIdx > 0 ? snaps[todayIdx - 1] : null;
  const deltas = todaySnap ? snapshotDeltas(todaySnap, yesterdaySnap) : null;

  // gym 当日增量：与训练规划「实际锻炼记录」共用聚合器，窗口 = Torn 日 00:00 → input.now（秒）
  const gymToday = aggregateGymDays(input.entries || [], 1, input.now * 1000).rows[0] ?? null;

  const day = aggregateDay({
    entries: input.entries,
    quotes: input.quotes,
    pointsPrice: input.pointsPrice,
    companyIncome: input.companyIncome,
    from: input.from,
    to: input.to,
    includeCasino: input.includeCasino,
    principalXids: input.principalXids,
    memoOverrides: input.memoOverrides,
    companyMode: input.companyMode,
  });

  // gym 增量取当日 Gym train 日志的四维 *_increased 之和；官方值非负，钳零防脏数据
  const gymStats: GymDelta | null = gymToday
    ? Object.fromEntries(STAT_KEYS.map((k) => [k, Math.max(0, Number(gymToday[k]) || 0)])) as GymDelta
    : null;

  // 公司卡：finance 最新落库行（buildRows 按 date 升序 → 末条）
  const financeRows = buildRows(input.financeRows || []);
  const latest = financeRows.length ? financeRows[financeRows.length - 1] : null;
  const p = input.profile;
  const num = (v: unknown): number | null => (Number.isFinite(Number(v)) && v !== null && v !== undefined && v !== '' ? Number(v) : null);

  return {
    gym: gymStats ? { stats: gymStats, at: input.now } : null,
    gymStale: false,
    cross: deltas?.ps ?? null,
    flyProfit: day.flyProfit,
    flyUnpricedQty: day.flyUnpricedQty,
    trips: day.travelTrips,
    crime: {
      cashNet: day.crimeCash - day.crimeCost,
      itemValue: day.crimeItemValue,
      total: day.crimeCash - day.crimeCost + day.crimeItemValue,
      nerve: day.nerveCrime,
    },
    drugs: { xan: day.xanTaken, ext: day.extTaken, total: day.xanTaken + day.extTaken },
    refills: { energy: day.refillEnergy, nerve: day.refillNerve },
    nerve: { crime: day.nerveCrime, bust: day.nerveBust, total: day.nerveCrime + day.nerveBust },
    busts: day.busts,
    attackEnergy: day.attackEnergy,
    income: {
      net: day.net,
      cashIn: day.cashIn,
      cashOut: day.cashOut,
      itemIn: day.itemIn,
      itemConsume: day.itemConsume,
      itemTransfer: day.itemTransfer,
      itemNet: day.itemNet,
      categories: day.cashRows,
      companyProfit: latest ? num(latest.profit) : null,
      companyRevenue: latest ? num(latest.income) : null,
      companyDate: latest?.date ?? null,
      officialDaily: num(p?.daily_income),
      officialWeekly: num(p?.weekly_income),
      companyName: typeof p?.name === 'string' && p.name ? p.name : null,
      companyIncomeDay: input.companyIncome,
      coveredAt: input.coveredAt ?? day.coveredTo,
    },
  } satisfies OverviewLocal;
}
