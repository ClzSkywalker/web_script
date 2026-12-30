// 总仪表盘数据层单测（docs/总仪表盘/需求文档.md §12.2/§12.5，D4/D14/D16/D17）
// 三个被测单元：aggregateDay（当日聚合）· snapshotDeltas（快照差值）· buildOverviewLocal（应用层编排）
import { describe, expect, it } from 'vitest';
import { aggregateDay } from '../lib/economy';
import { todayKey } from '../lib/utils/date';
import { snapshotDeltas, type TrainingSnapshot } from '../lib/training';
import { buildOverviewLocal, cdCycleLearn } from '../lib/app/overview';
import type { ItemQuote, RawLogEntry } from '../lib/economy';

const FROM = Math.floor(Date.UTC(2026, 11, 6) / 1000);   // 2026-12-06 00:00 UTC（秒）
const TO = FROM + 86_400;
const T = (min: number) => FROM + min * 60;

let seq = 0;
const entry = (title: string, data: Record<string, unknown> = {}, ts = T(60)): RawLogEntry => ({
  id: `log-${++seq}`,
  timestamp: ts,
  details: { id: 0, title, category: 'Test' },
  data,
});

const quotes = new Map<number, ItemQuote>([
  [430, { itemId: 430, name: '测试毛绒', official: null, market: 500, unitPrice: 500 }],
]);

/** 当日夹具：每类指标一条主线 + 若干「不该计入」的干扰项（nerve/energy 值按 F2 实测形态：data.nerve / data.nerve_used / data.energy_used） */
const ENTRIES: RawLogEntry[] = [
  entry('Item abroad buy', { cost_total: 280_000, item: 430, quantity: 150 }, T(5)),
  entry('Item abroad sell', { total_value: 3_000_000, item: 430, quantity: 100 }, T(10)),
  entry('Item abroad sell', { total_value: 500_000, item: 430, quantity: 50 }, T(20)),
  entry('Crime success money gain', { money_gained: 20_000, nerve: 5 }, T(30)),
  entry('Crime success money gain', { money_gained: 15_000, nerve: 5 }, T(31)),
  entry('Crime success money gain (new)', { money_gained: 5_000, nerve: 5 }, T(32)),
  entry('Crime fail', { nerve: 2 }, T(33)),                                 // 尝试失败：耗 nerve 2，账本不收
  entry('Crime success item gain', { items_gained: { 430: 2 }, nerve: 4 }, T(34)),   // 物品折价 2×500 + nerve 4
  entry('Points energy refill use', { points_used: 50 }, T(40)),
  entry('Points nerve refill use', { points_used: 2 }, T(41)),
  entry('Item use Xanax', { item: 206, quantity: 3 }, T(50)),
  entry('Item use Ecstasy', { item: 197, quantity: 1 }, T(51)),
  entry('Job pay', { pay: 98_000 }, T(60)),
  entry('Trade money incoming', { money: 50_000 }, T(70)),
  entry('Attack mug', { money_mugged: 1_000, energy_used: 25 }, T(80)),
  entry('Attack mug', { money_mugged: 2_000, energy_used: 25 }, T(81)),
  entry('Attack lost', { energy_used: 25 }, T(82)),
  entry('Attack mug receive', { money_mugged: 9_000, energy_used: 25 }, T(83)),     // 对方视角：不算发起攻击
  entry('Bust success', { user: 111, nerve_used: 3 }, T(90)),
  entry('Bust success', { user: 222, nerve_used: 3 }, T(91)),
  entry('Bust failure', { user: 333, nerve_used: 3 }, T(92)),        // 失败不计 busts 次数，但 nerve_used 照计
  entry('Travel depart', { destination: 12, origin: 1 }, T(100)),   // 去开曼：计 1 趟
  entry('Travel depart', { destination: 1, origin: 12 }, T(110)),   // 回 Torn：回程不计
  entry('Travel depart', {}, T(120)),                               // 无 data（异常形态）：保守计入
  entry('Crime skill level up', { crime: 'x', skill_level: 2 }, T(130)),   // 伴随日志：无 nerve 字段，不计
];

describe('aggregateDay —— 当日聚合（D4/D14/D16/D17 口径）', () => {
  const agg = aggregateDay({ entries: ENTRIES, quotes, pointsPrice: 45_000, companyIncome: 280_000, from: FROM, to: TO });

  it('飞花净利 = 当日买入物品市值 − 实付（D4 修订：只看买入腿，归属购买当日；卖出价不参与）', () => {
    // 150 × 500（当前市值）− 280,000（实付）= −205,000：买入价高于市值 → 纸面为负
    expect(agg.flyProfit).toBe(-205_000);
    expect(agg.flyUnpricedQty).toBe(0);
    expect(agg.abroadBuy).toBe(280_000);
  });

  it('飞花净利补充：买入低于市值 → 正利润；无价物品跳过并计件数（缺数据不造 0）', () => {
    const agg2 = aggregateDay({
      entries: [
        entry('Item abroad buy', { cost_total: 1_000, item: 430, quantity: 10 }, T(5)),   // 10×500 − 1,000 = +4,000
        entry('Item abroad buy', { cost_total: 2_000, item: 999, quantity: 5 }, T(6)),    // 无 quote → 跳过
        entry('Item abroad sell', { total_value: 9_999, item: 430, quantity: 1 }, T(7)),  // 卖出腿不参与
      ],
      quotes, pointsPrice: 45_000, companyIncome: 0, from: FROM, to: TO,
    });
    expect(agg2.flyProfit).toBe(4_000);
    expect(agg2.flyUnpricedQty).toBe(5);
    expect(agg2.abroadBuy).toBe(3_000);
  });

  it('crime = 现金净 + 物品折价（D14：物品按公共查价估值）', () => {
    expect(agg.crimeCash).toBe(40_000);
    expect(agg.crimeItemValue).toBe(1_000);
    expect(agg.crimeCash - agg.crimeCost + agg.crimeItemValue).toBe(41_000);
  });

  it('refill 分列（D17）：Energy 1 次 50 点 / Nerve 1 次 2 点', () => {
    expect(agg.refillEnergy).toEqual({ count: 1, points: 50 });
    expect(agg.refillNerve).toEqual({ count: 1, points: 2 });
  });

  it('nerve 消耗（D16 F2 实测口径）：Σ data.nerve + Σ data.nerve_used；攻击耗的是 energy 不是 nerve', () => {
    expect(agg.nerveCrime).toBe(21);    // 5+5+5+2+4（犯罪主结果逐条）
    expect(agg.nerveBust).toBe(9);      // success ×2 + failure ×1，各 nerve_used 3（failure 耗 nerve 但不计次数）
    expect(agg.nerveCrime + agg.nerveBust).toBe(30);
    expect(agg.attackEnergy).toBe(100); // 25×4（mug ×2 + lost + mug receive——被抢方那条也有 energy_used）
  });

  it('bust = Bust success 条数（失败不计）；趟数只数离开主城的 depart，回程不计（D17 日志通道）', () => {
    // 夹具三条 depart：去开曼（dest=12）计、回 Torn（dest=1）不计、无 data（异常形态）保守计入
    expect(agg.busts).toBe(2);
    expect(agg.travelTrips).toBe(2);
  });

  it('吃药 = xan 3 + ext 1（consume 口径）', () => {
    expect(agg.xanTaken).toBe(3);
    expect(agg.extTaken).toBe(1);
  });

  it('净额与 buildReport 同源（钱+物合并恒等式，手算明细见注释）', () => {
    // cashIn = abroad_sell 3.5M + crime 40k + job 98k + trade 50k + mug 3k + company_profit 280k = 3,971,000
    // itemIn = abroad_buy 进项 150×500=75k + crime 物品 1k = 76,000
    // cashOut = abroad_buy 280k + 被抢（Attack mug receive）9k = 289,000
    // itemConsume = refill 点数 52×45,000 = 2,340,000（xan/ext 无 quote → 估值 0 不计）
    // itemTransfer = abroad_sell 流出 150×500 = 75,000
    // net = 3,971,000 + 76,000 − 289,000 − 2,340,000 − 75,000 = 1,343,000
    expect(agg.cashIn).toBe(3_971_000);
    expect(agg.cashOut).toBe(289_000);
    expect(agg.net).toBe(1_343_000);
    // 物品三项必须如实透出（卡片靠它们把「收入 − 支出」画成与主数字闭合的两行）
    expect(agg.itemIn).toBe(76_000);
    expect(agg.itemConsume).toBe(2_340_000);
    expect(agg.itemTransfer).toBe(75_000);
    expect(agg.itemNet).toBe(76_000 - 2_340_000 - 75_000);
    expect(agg.cashIn + agg.itemIn - agg.cashOut - agg.itemConsume - agg.itemTransfer).toBe(agg.net);
  });

  it('coveredTo = 日志覆盖到的最新时刻（新鲜度副标）', () => {
    expect(agg.coveredTo).toBe(T(130));
  });
});

describe('snapshotDeltas —— 快照差值（gym 主口径 + 交叉校验）', () => {
  const snap = (over: Partial<TrainingSnapshot>): TrainingSnapshot => ({
    date: '2026-12-06', ts: FROM, strength: 0, defense: 0, speed: 0, dexterity: 0,
    happyCur: 0, happyMax: 0, energyMax: 0, xantaken: 0, donator: 0, gymId: null, ...over,
  });

  it('四维增量 + personalstats 交叉差值（F2 实测字段：refills/nerverefills/travels）', () => {
    const d = snapshotDeltas(
      snap({ date: '2026-12-06', ts: (FROM + 86_400) * 1000, strength: 200, defense: 150, speed: 180, dexterity: 120, xantaken: 100, refills: 30, nerverefills: 1, travels: 200 }),
      snap({ date: '2026-12-05', ts: FROM * 1000, strength: 100, defense: 100, speed: 100, dexterity: 100, xantaken: 97, refills: 29, nerverefills: 1, travels: 193 }),
    );
    expect(d?.stats).toEqual({ strength: 100, defense: 50, speed: 80, dexterity: 20 });
    expect(d?.ps).toEqual({ xantaken: 3, exttaken: null, refills: 1, nerverefills: 0, travels: 7 });
    expect(d?.gapMs).toBe(86_400_000);
  });

  it('任一侧缺字段 → 该项 null（缺失绝不当 0 减）', () => {
    const d = snapshotDeltas(
      snap({ date: '2026-12-06', exttaken: 10, refills: 30 }),
      snap({ date: '2026-12-05', exttaken: 7 }),        // 老快照无 refills
    );
    expect(d?.ps.exttaken).toBe(3);
    expect(d?.ps.refills).toBeNull();
  });

  it('昨日缺失（今日首条快照）→ 整体 null（§6 不造 0）', () => {
    expect(snapshotDeltas(snap({}), null)).toBeNull();
  });

  it('四维负差原样返回（采集异常信号，视图显示「—」）', () => {
    const d = snapshotDeltas(
      snap({ date: '2026-12-06', strength: 50 }),
      snap({ date: '2026-12-05', strength: 100 }),
    );
    expect(d?.stats.strength).toBe(-50);
  });
});

describe('buildOverviewLocal —— 应用层编排与降级', () => {
  const NOW = FROM + 12 * 3600;   // 当日 12:00 UTC → todayKey = 当日（Torn 日 UTC 00:00 切）
  const tk = todayKey(new Date(NOW * 1000));   // NOW 是秒，与 buildOverviewLocal 内部同款换算
  const snap = (date: string, ts: number, over: Partial<TrainingSnapshot> = {}): TrainingSnapshot => ({
    date, ts, strength: 0, defense: 0, speed: 0, dexterity: 0,
    happyCur: 0, happyMax: 0, energyMax: 0, xantaken: 0, donator: 0, gymId: null, ...over,
  });

  const gym = (title: string, data: Record<string, unknown>, ts = T(60)) => entry(title, data, ts);

  it('gym 增量 = 当日 Gym train 日志 *_increased 之和（与训练规划「实际锻炼记录」同口径）', () => {
    const v = buildOverviewLocal({
      snaps: [],
      entries: [
        gym('Gym train strength', { trains: 2, energy_used: 50, strength_increased: 120 }, T(10)),
        gym('Gym train speed', { trains: 3, energy_used: 75, speed_increased: 500 }, T(20)),
        gym('Gym train speed', { trains: 2, energy_used: 50, speed_increased: 300 }, T(30)),
        gym('Gym train defense', { trains: 1, defense_increased: 40 }, T(40)),
        gym('Gym train addict', { strength_increased: 9999 }, T(41)),   // 不出属性，忽略
        gym('Gym train speed', { speed_increased: 4_700_000 }, T(-10)), // 昨日窗口外，忽略
        gym('Gym train speed', { speed_increased: 4_700_000 }, NOW + 60), // 统计时刻之后，忽略
      ],
      quotes, pointsPrice: null, financeRows: [], profile: null, companyIncome: 0,
      from: FROM, to: TO, coveredAt: null, now: NOW,
    });
    expect(v.gym?.stats).toEqual({ strength: 120, defense: 40, speed: 800, dexterity: 0 });
    expect(v.gym?.at).toBe(NOW);
    expect(v.gymStale).toBe(false);
    // 当日能量总消耗 = 当日窗口内所有带 energy_used 的日志求和（50+75+50；defense/addict 无该字段、窗口外不计）
    expect(v.energyUsed).toBe(175);
  });

  it('当天无 Gym train 日志 → 四维 +0（日志通道确定值，不再因缺快照显示「—」）', () => {
    const v = buildOverviewLocal({
      snaps: [snap('2026-12-04', FROM - 86_400)],
      entries: [], quotes, pointsPrice: null,
      financeRows: [], profile: null, companyIncome: 0,
      from: FROM, to: TO, coveredAt: null, now: NOW,
    });
    expect(v.gym?.stats).toEqual({ strength: 0, defense: 0, speed: 0, dexterity: 0 });
    expect(v.gymStale).toBe(false);
    expect(v.cross).toBeNull();      // cross 仍走快照差：无今日快照 → null
    expect(v.income.companyProfit).toBeNull();
    expect(v.income.companyDate).toBeNull();
  });

  it('快照四维大差值不再驱动 gym KPI（cross 仍保留快照差）', () => {
    const v = buildOverviewLocal({
      snaps: [
        snap('2026-12-04', (NOW - 86_400) * 1000, { strength: 50, speed: 100, xantaken: 97 }),
        snap(tk, (NOW - 3600) * 1000, { strength: 100, speed: 4_700_100, xantaken: 100 }),
      ],
      entries: [gym('Gym train speed', { speed_increased: 50 }, T(30))],
      quotes, pointsPrice: null, financeRows: [], profile: null, companyIncome: 0,
      from: FROM, to: TO, coveredAt: null, now: NOW,
    });
    expect(v.gym?.stats.speed).toBe(50);        // 只认当日日志，不认滚动快照差
    expect(v.cross?.xantaken).toBe(3);          // 交叉校验仍读快照差
  });

  it('当天收入卡：收入/支出两侧与净额闭合，物品三项如实透出（不再用钳零残差冒充物品进项）', () => {
    const v = buildOverviewLocal({
      snaps: [], entries: ENTRIES, quotes, pointsPrice: 45_000,
      financeRows: [], profile: null, companyIncome: 0,
      from: FROM, to: TO, coveredAt: null, now: NOW,
    });
    const i = v.income;
    expect(i.cashIn + i.itemIn - i.cashOut - i.itemConsume - i.itemTransfer).toBe(i.net);
    expect(i.itemIn).toBe(76_000);              // 海外买入 150×500 + crime 掉落 2×500
    expect(i.itemConsume).toBe(2_340_000);      // refill 点数消耗
    expect(i.itemTransfer).toBe(75_000);        // 海外卖出 150×500
    expect(i.itemNet).toBe(i.itemIn - i.itemConsume - i.itemTransfer);
  });

  it('经济配置透传：转给委托人（principalXids）是分成结算，不算支出（与经济页同一份解析）', () => {
    const send = entry('Money send', { money: 2_000_000, receiver: 999 }, T(140));
    const base = {
      snaps: [], quotes, pointsPrice: null, financeRows: [], profile: null, companyIncome: 0,
      from: FROM, to: TO, coveredAt: null, now: NOW,
    };
    const withoutCfg = buildOverviewLocal({ ...base, entries: [send] });
    const withCfg = buildOverviewLocal({ ...base, entries: [send], principalXids: [999] });
    expect(withoutCfg.income.cashOut).toBe(2_000_000);
    expect(withCfg.income.cashOut).toBe(0);      // 内部往来，不计收支
  });

  it('经济配置透传：includeCasino=false 时下注与赢回一起出账（不留下注当纯支出）', () => {
    const bet = entry('Casino lottery bet', { cost: 500_000 }, T(150));
    const win = entry('Casino high-low cash in full', { pot: 300_000 }, T(151));
    const base = {
      snaps: [], quotes, pointsPrice: null, financeRows: [], profile: null, companyIncome: 0,
      from: FROM, to: TO, coveredAt: null, now: NOW,
    };
    const on = buildOverviewLocal({ ...base, entries: [bet, win] });
    const off = buildOverviewLocal({ ...base, entries: [bet, win], includeCasino: false });
    expect(on.income.cashOut).toBe(500_000);
    expect(off.income.cashOut).toBe(0);
  });

  it('公司卡：finance 最新落库行（营收/利润/日期）+ profile 官方口径 + 公司名', () => {
    const rec = (date: string, income: number, profit: number) => ({
      date, ts: 1, source: 'collect' as const,
      cols: { income, wages: 0, ad: 0, cost: 0, profit, effectiveness: 0, produced: 0, sold: 0, stock: 0, price: 0 },
    });
    const v = buildOverviewLocal({
      snaps: [], entries: ENTRIES, quotes, pointsPrice: 45_000,
      financeRows: [rec('2026-12-04', 2_500_000, 900_000), rec('2026-12-05', 2_840_000, 1_100_000)],
      profile: { name: '尽头矿业', daily_income: 1_084_300, weekly_income: 7_690_000 },
      companyIncome: 280_000,
      from: FROM, to: TO, coveredAt: T(130), now: NOW,
    });
    expect(v.income.companyProfit).toBe(1_100_000);
    expect(v.income.companyRevenue).toBe(2_840_000);
    expect(v.income.companyDate).toBe('2026-12-05');
    expect(v.income.officialDaily).toBe(1_084_300);
    expect(v.income.officialWeekly).toBe(7_690_000);
    expect(v.income.companyName).toBe('尽头矿业');
    expect(v.income.companyIncomeDay).toBe(280_000);
    expect(v.income.coveredAt).toBe(T(130));
    // 账本构成里应有 company_profit 分成行（buildReport 注入）
    expect(v.income.categories.some((r) => r.category === 'company_profit' && r.amount === 280_000)).toBe(true);
  });
});

// ── CD 进度条分母 · 本周期峰值学习（D15 v0.23.22，用户反馈「分母疑似 24h」后修订） ──
describe('cdCycleLearn', () => {
  it('首次观测即峰值：进度条从满格开始排空', () => {
    expect(cdCycleLearn({ max: 0, last: null }, 23_608)).toEqual({ max: 23_608, last: 23_608 });
  });
  it('同周期内剩余下降：峰值保持首观测值', () => {
    expect(cdCycleLearn({ max: 23_608, last: 23_608 }, 12_000)).toEqual({ max: 23_608, last: 12_000 });
    expect(cdCycleLearn({ max: 23_608, last: 12_000 }, 300)).toEqual({ max: 23_608, last: 300 });
  });
  it('剩余回升 > 60s = 叠药 / 新周期：峰值从该观测重新起算', () => {
    // 历史 24h 级叠药污染的场景：新周期 6h 级首次观测，峰值归位到当前周期量级
    expect(cdCycleLearn({ max: 86_400, last: 0 }, 23_608)).toEqual({ max: 23_608, last: 23_608 });
    expect(cdCycleLearn({ max: 23_608, last: 300 }, 20_000)).toEqual({ max: 20_000, last: 20_000 });
  });
  it('回升 ≤ 60s 视为时钟微漂：不重置', () => {
    expect(cdCycleLearn({ max: 23_608, last: 12_000 }, 12_040)).toEqual({ max: 23_608, last: 12_040 });
  });
  it('归零后再次观测：从零回升按新周期重置', () => {
    expect(cdCycleLearn({ max: 23_608, last: 5 }, 16_920)).toEqual({ max: 16_920, last: 16_920 });
  });
});
