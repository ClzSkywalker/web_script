// 训练规划纯函数锚点（口径：docs/训练规划/需求文档.md §5；数字锚点 = 运动科学手册明示值 + 手算链）
import { describe, it, expect } from 'vitest';
import { parseLowestPrice } from '../lib/core/prices';
import { GYM_TABLE, STAT_CONSTANTS, gymById, gymDots, gainPerTrain, listGymGainPerks, parseGymGainPerks, parsePerkLine, softCapS, spTerm, trainsPerDay, dailyGainStats, defaultTarget, economics, gainBand, modelDailyGain, projectIterative, projectModeA, projectModeB, statPlanTable, statValue, xanBudgetWarn, type PlanContext, type TrainingSnapshot, snapshotFromApi, snapshotHasStats, parseGymInfoV2, bonusMultiplier, bonusPctSum, buildBonusRows, perkSourceName } from '../lib/training';
import { must } from './must';

// 手算锚：softCapS(1.3e9) = 50m + 1.25e9/(8.77635×log10(1.3e9)) = 50m + 15,627,516 ≈ 65,627,516
describe('Vladar 公式（需求 §5）', () => {
  it('softCapS：软上限 / 恒等区', () => {
    const x = softCapS(1.3e9);
    expect(Math.abs(x - 65_627_516) / 65_627_516).toBeLessThan(0.0005);
    expect(softCapS(5e7)).toBe(5e7);             // 边界恒等
    expect(softCapS(4_999_999)).toBe(4_999_999); // <50m 恒等
    expect(softCapS(0)).toBe(0);
    expect(softCapS(Number.NaN)).toBe(0);
  });

  it('手册锚点 §2.2.2：f(200,13410)/f(200,5025)（Def 常数）≈ 2.76', () => {
    const f = (h: number) => spTerm(200, h, 'defense');
    expect(f(13410) / f(5025)).toBeGreaterThan(2.7);
    expect(f(13410) / f(5025)).toBeLessThan(2.8);
  });

  // 手册示例值 140,472 是按「Happy 取整档」算的；2026-11-29 用真实 8 枪日志证伪取整（见连练锚点），
  // 连续 ln 口径在同参数下为 146,071（+4.0%，仍在手册自述的 ~5% 量级误差内）。
  it('单枪增益锚：1.3e9 力量 / H1000 / G8.0 / E50 / P1 ≈ 146,071（连续 Happy 口径）', () => {
    const g = gainPerTrain(1.3e9, 1000, 8.0, 50, 1, 'strength');
    expect(Math.abs(g - 146_071) / 146_071).toBeLessThan(0.005);
  });

  // 真实锚点（2026-11-29，用户 Frontline Fitness 连练 8 枪，速度 267.14m→267.73m，25e/枪）：
  // Happy 4,710 → 4,616（每枪消耗 10-15），单枪实得 73,736.86 → 73,672.46，每次约 −11 点。
  // 连续 ln 口径能复现这个下滑；取整档口径会把每枪算成同值，累积 +72 点漂移。
  it('连练锚点：happy 逐枪下降 → 增益逐枪下降（连续口径残差平坦）', () => {
    const gains = [73736.86, 73732.43, 73721.67, 73710.57, 73699.40, 73694.46, 73684.76, 73672.46];
    const cost = [13, 15, 15, 15, 13, 13, 13, 10];
    const happy: number[] = new Array(8).fill(0);
    happy[7] = 4606 + cost[7];
    for (let i = 6; i >= 0; i--) happy[i] = happy[i + 1] + cost[i + 1];
    let stat = 267136420.80;
    const rows = gains.map((g, i) => { const r = { stat, happy: happy[i], gain: g }; stat += g; return r; });
    const mult = rows[0].gain * 200000 / (spTerm(rows[0].stat, rows[0].happy, 'speed') * 7.5 * 25);
    for (const r of rows) {
      const pred = spTerm(r.stat, r.happy, 'speed') / 200000 * 7.5 * 25 * mult;
      expect(Math.abs(pred - r.gain)).toBeLessThan(20);        // 单枪误差 < 0.03%
    }
    const per1000 = rows[0].gain
      - spTerm(rows[0].stat, rows[0].happy - 1000, 'speed') / 200000 * 7.5 * 25 * mult;
    expect(per1000).toBeGreaterThan(500);                      // 每降 1,000 happy 掉几百点 = 用户观察到的量级
    expect(per1000).toBeLessThan(1500);
  });

  it('dots=0（该馆不可练）或能量/乘数无效 → 0', () => {
    expect(gainPerTrain(1.3e9, 1000, 0, 50, 1, 'speed')).toBe(0);
    expect(gainPerTrain(1.3e9, 1000, 8, 0, 1, 'speed')).toBe(0);
    expect(gainPerTrain(1.3e9, 1000, 8, 50, 0, 'speed')).toBe(0);
  });

  it('trainsPerDay：能量线性叠加，尾数不计', () => {
    expect(trainsPerDay(1500, 50)).toBe(30);
    expect(trainsPerDay(1499, 50)).toBe(29);
    expect(trainsPerDay(0, 50)).toBe(0);
  });

  it('parseGymGainPerks：带属性词只作用该属性，不带作用全部，连乘', () => {
    const m = parseGymGainPerks({
      job_perks: ['+ 10% strength gym gains'],
      education_perks: ['+5% gym gains'],
      merit_perks: ['+2% defense gym gains'],
      faction_perks: ['unrelated perk text'],
    });
    expect(m.strength).toBeCloseTo(1.1 * 1.05, 6);
    expect(m.defense).toBeCloseTo(1.05 * 1.02, 6);
    expect(m.speed).toBeCloseTo(1.05, 6);
    expect(m.dexterity).toBeCloseTo(1.05, 6);
    expect(parseGymGainPerks(null).strength).toBe(1);
  });

  it('parseGymGainPerks：2026-11-29 用户真实 perks 锚点（帮派/住房/教育三层连乘）', () => {    // 真实响应子集：无关 perk（能量饮料/被动属性/merit nerve 等）必须不被误匹配
    const m = parseGymGainPerks({
      faction_perks: [
        '+ 15% dexterity gym gains', '+ 10% defense gym gains', '+ 18% speed gym gains', '+ 10% strength gym gains',
        '+ 50% energy gain from energy drinks', '+ 50% happy gain from candy',
      ],
      property_perks: ['+ Access to airstrip', '+ 1% life regeneration', '+ 2% damage', '+ 2% gym gains'],
      education_perks: [
        '+ 1% strength gym gains', '+ 1% speed gym gains', '+ 1% defense gym gains', '+ 1% dexterity gym gains',
        '+ 1% gym gains', '+ 2% passive strength', '+ 2% passive speed',
      ],
      merit_perks: ['+ 10 maximum nerve', '+ 3.5% critical hit rate'],
      book_perks: [],
    });
    expect(m.strength).toBeCloseTo(1.1 * 1.02 * 1.01 * 1.01, 6);   // ≈1.1446
    expect(m.speed).toBeCloseTo(1.18 * 1.02 * 1.01 * 1.01, 6);    // ≈1.2278
    expect(m.defense).toBeCloseTo(1.1 * 1.02 * 1.01 * 1.01, 6);
    expect(m.dexterity).toBeCloseTo(1.15 * 1.02 * 1.01 * 1.01, 6); // ≈1.1966
  });

  it('parsePerkLine：三种真实文案写法全覆盖（API / wiki / 教育课程）', () => {
    // ① API 实际文案
    expect(parsePerkLine('+ 10% strength gym gains')).toEqual({ pct: 10, stat: 'strength' });
    expect(parsePerkLine('+ 2% gym gains')).toEqual({ pct: 2, stat: null });
    // ② 官方 wiki 倒装写法（旧正则漏匹配）
    expect(parsePerkLine('+ Increases Strength gym gains by 30% for 31 days')).toEqual({ pct: 30, stat: 'strength' });
    expect(parsePerkLine('Increases Dexterity gym gains by 30% for 31 days')).toEqual({ pct: 30, stat: 'dexterity' });
    expect(parsePerkLine('+ Increases all gym gains by 20% for 31 days')).toEqual({ pct: 20, stat: null });
    // ③ 教育课程写法（旧正则漏匹配）
    expect(parsePerkLine('Gain a 1% bonus to strength gains in the gym')).toEqual({ pct: 1, stat: 'strength' });
    expect(parsePerkLine('Gain a further 1% boost in all gym gains')).toEqual({ pct: 1, stat: null });
    // 带 all / 带 to
    expect(parsePerkLine('+ 20% all gym gains')).toEqual({ pct: 20, stat: null });
    expect(parsePerkLine('+ 5% to strength gym gains')).toEqual({ pct: 5, stat: 'strength' });
    // 减益
    expect(parsePerkLine('- 5% strength gym gains')).toEqual({ pct: -5, stat: 'strength' });
  });

  it('parsePerkLine：被动属性加成与无关 perk 必须不匹配', () => {
    // 被动属性提高属性本身，不是训练增益——混进来会重复计算
    expect(parsePerkLine('Gain a 1% passive bonus to strength')).toBeNull();
    expect(parsePerkLine('Gain a 2% passive bonus to strength')).toBeNull();
    expect(parsePerkLine('+ 50% energy gain from energy drinks')).toBeNull();
    expect(parsePerkLine('+ 2% damage')).toBeNull();
    expect(parsePerkLine('+ 10 maximum nerve')).toBeNull();
    expect(parsePerkLine('+ 50% happy gain from candy')).toBeNull();
    expect(parsePerkLine('')).toBeNull();
  });

  it('listGymGainPerks：带来源组，供 UI 对账', () => {
    const hits = listGymGainPerks({
      faction_perks: ['+ 10% strength gym gains', '+ 50% energy gain from energy drinks'],
      education_perks: ['Gain a 1% bonus to strength gains in the gym'],
      book_perks: ['+ Increases all gym gains by 20% for 31 days'],
    });
    expect(hits.length).toBe(3);
    expect(hits[0]).toMatchObject({ group: 'faction_perks', pct: 10, stat: 'strength' });
    expect(hits[1]).toMatchObject({ group: 'education_perks', pct: 1, stat: 'strength' });
    expect(hits[2]).toMatchObject({ group: 'book_perks', pct: 20, stat: null });
    expect(listGymGainPerks(null)).toEqual([]);
  });
});

// ── 目标规则 / 预测 / 经济 ──
const mkSnap = (date: string, strength: number): TrainingSnapshot => ({
  date, ts: 0, strength, defense: 0, speed: 0, dexterity: 0,
  happyCur: 1000, happyMax: 1000, energyMax: 150, xantaken: 0, donator: 1, gymId: 24,
});

describe('加成来源清单（bonuses.ts）', () => {
  const hits = [
    { group: 'faction_perks', text: '+ 10% strength gym gains', pct: 10, stat: 'strength' as const },
    { group: 'property_perks', text: '+ 2% gym gains', pct: 2, stat: null },
  ];

  it('API 检出的默认勾选，未检出的书本默认不勾选', () => {
    const rows = buildBonusRows(hits, {}, 0);
    const apiRows = rows.filter((r) => r.detected);
    expect(apiRows.length).toBe(2);
    expect(apiRows.every((r) => r.enabled)).toBe(true);
    const bookRows = rows.filter((r) => r.groupLabel === '书本');
    expect(bookRows.length).toBe(5);                       // 全部 +20% 与四维各 +30%
    expect(bookRows.every((r) => !r.enabled)).toBe(true);
  });

  it('乘数按作用域相乘，只计已勾选', () => {
    const rows = buildBonusRows(hits, {}, 0);
    // 力量：帮派 10% × 房产 2% = 1.122
    expect(bonusMultiplier(rows, 'strength')).toBeCloseTo(1.1 * 1.02, 6);
    // 速度：只有房产 2%
    expect(bonusMultiplier(rows, 'speed')).toBeCloseTo(1.02, 6);
  });

  it('勾选书本后计入，且是相乘不是相加', () => {
    const rows = buildBonusRows(hits, { book_str30: { enabled: true } }, 0);
    // 力量：1.1 × 1.02 × 1.30
    expect(bonusMultiplier(rows, 'strength')).toBeCloseTo(1.1 * 1.02 * 1.3, 6);
    // 速度不受力量书影响
    expect(bonusMultiplier(rows, 'speed')).toBeCloseTo(1.02, 6);
    // 幅度和仅展示用 = 10+2+30
    expect(bonusPctSum(rows, 'strength')).toBeCloseTo(42, 6);
  });

  it('覆盖可改幅度与取消勾选', () => {
    const rows = buildBonusRows(hits, { 'api:0': { enabled: false }, 'api:1': { pct: 5 } }, 0);
    expect(bonusMultiplier(rows, 'strength')).toBeCloseTo(1.05, 6);   // 帮派取消，房产改 5%
    expect(bonusMultiplier(rows, 'speed')).toBeCloseTo(1.05, 6);
  });

  it('API 已返回书本时，同作用域的手填行不重复列出', () => {
    const withBook = [...hits, { group: 'book_perks', text: '+ 20% all gym gains', pct: 20, stat: null }];
    const rows = buildBonusRows(withBook, {}, 0);
    const bookRows = rows.filter((r) => r.groupLabel === '书本');
    // 「全部 +20%」已被 API 覆盖 → 该行不再手填；四本单属性书仍是独立条目
    expect(bookRows.filter((r) => r.detected).length).toBe(1);
    expect(bookRows.filter((r) => r.scope === 'all').length).toBe(1);
    expect(bookRows.filter((r) => !r.detected).length).toBe(4);
    // 全部属性书自动勾选并计入：1.1(力量) × 1.02 × 1.2
    expect(bonusMultiplier(rows, 'strength')).toBeCloseTo(1.1 * 1.02 * 1.2, 6);
  });

  it('其他手填项随 extraMultPct 默认勾选', () => {
    const rows = buildBonusRows([], {}, 15);
    const manual = must(rows.find((r) => r.id === 'manual:extra'));
    expect(manual.enabled).toBe(true);
    expect(manual.pct).toBe(15);
    expect(bonusMultiplier(rows, 'strength')).toBeCloseTo(1.15, 6);
  });
});

// ── 加成来源的具体名字（2026-12-03 用户反馈：不要「帮派 / 书本」这种笼统标签）──
describe('加成来源的具体名字（bonuses.ts）', () => {
  it('perkSourceName：帮派 / 教育 / 公司 / 房产 / 书本都反查到官方条目，未知组返回 null', () => {
    // 帮派 Steadfast 四维训练线（幅度可变，按属性查）
    expect(perkSourceName('faction_perks', 18, 'speed')).toContain('Speed Training');
    expect(perkSourceName('faction_perks', 10, 'strength')).toContain('Strength Training');
    // 教育 Sports Science：四门单维课 + 学士（幅度固定 1%，按「幅度|属性」查）
    expect(perkSourceName('education_perks', 1, 'speed')).toContain('SPT2450');
    expect(perkSourceName('education_perks', 1, 'dexterity')).toContain('SPT2470');
    expect(perkSourceName('education_perks', 1, 'all')).toContain('Bachelor of Sports Science');
    // 公司特技（job_perks 与 company_perks 同表）
    expect(perkSourceName('company_perks', 10, 'dexterity')).toContain('Pilates');
    expect(perkSourceName('job_perks', 3, 'all')).toContain('Training Regime');
    // 房产设施 / 书本 / 增强剂
    expect(perkSourceName('property_perks', 2, 'all')).toContain('Swimming Pool');
    expect(perkSourceName('book_perks', 30, 'strength')).toContain('Gym Grunting');
    expect(perkSourceName('enhancer_perks', 5, 'speed')).toContain('Sports Sneakers');
    // 幅度对不上的不算命中（不猜），未知组也不猜
    expect(perkSourceName('company_perks', 7, 'dexterity')).toBeNull();
    expect(perkSourceName('stock_perks', 5, 'speed')).toBeNull();
  });

  it('buildBonusRows：API 行给具体名字 + 原始文案，书本行用真实书名', () => {
    const rows = buildBonusRows([
      { group: 'faction_perks', text: '+ 18% speed gym gains', pct: 18, stat: 'speed' },
      { group: 'education_perks', text: '+ 1% strength gym gains', pct: 1, stat: 'strength' },
      { group: 'property_perks', text: '+ 2% gym gains', pct: 2, stat: null },
    ], {}, 0);

    const faction = must(rows.find((r) => r.id === 'api:0'));
    expect(faction.groupLabel).toBe('帮派');
    expect(faction.sourceName).toContain('Speed Training');
    expect(faction.detail).toBe('+ 18% speed gym gains');     // 原文案保留，供对账
    expect(must(rows.find((r) => r.id === 'api:1')).sourceName).toContain('SPT2440');
    expect(must(rows.find((r) => r.id === 'api:2')).sourceName).toContain('Swimming Pool');
    // 未检出的手填书本也是具体书名，不是「书本 +20%」
    expect(must(rows.find((r) => r.id === 'book_str30')).sourceName).toContain('Gym Grunting');
    expect(must(rows.find((r) => r.id === 'book_all20')).sourceName).toContain('Get Hard Or Go Home');
    expect(must(rows.find((r) => r.id === 'item:sneakers')).sourceName).toContain('Sports Sneakers');
  });

  it('buildBonusRows：映射不上时不编名字，标「未识别」并保留原文', () => {
    const rows = buildBonusRows([
      { group: 'stock_perks', text: '+ 5% speed gym gains', pct: 5, stat: 'speed' },
    ], {}, 0);
    expect(rows[0].sourceName).toContain('未识别');
    expect(rows[0].detail).toBe('+ 5% speed gym gains');
  });

  it('buildBonusRows：enhancer_perks 已给出运动鞋时不再重复列手填行', () => {
    const rows = buildBonusRows([
      { group: 'enhancer_perks', text: '+ 5% speed gym gains', pct: 5, stat: 'speed' },
    ], {}, 0);
    expect(rows.some((r) => r.id === 'item:sneakers')).toBe(false);
    expect(rows[0].sourceName).toContain('Sports Sneakers');
  });

  it('物品 / 增强剂文案（Increases speed gains in the gym by 5%）也能识别', () => {
    expect(parsePerkLine('Increases speed gains in the gym by 5%.')).toEqual({ pct: 5, stat: 'speed' });
    expect(parsePerkLine('Increases all gym gains by 20% for 31 days.')).toEqual({ pct: 20, stat: null });
  });
});

describe('目标规则（需求 §4.2）', () => {
  it('<1b → 1b；1.3b → 2b；恰好 2b → 3b', () => {
    expect(defaultTarget(870e6)).toBe(1e9);
    expect(defaultTarget(1.3e9)).toBe(2e9);
    expect(defaultTarget(2e9)).toBe(3e9);
    expect(defaultTarget(500e6)).toBe(1e9);
  });
});

describe('模式 A：实测外推', () => {
  it('逐日差值 mean/median/std', () => {
    const snaps = [mkSnap('2026-11-26', 10e6), mkSnap('2026-11-27', 12e6), mkSnap('2026-11-28', 15e6), mkSnap('2026-11-29', 20e6)];
    const s = must(dailyGainStats(snaps, 'strength'));
    expect(s.samples).toBe(3);
    expect(s.mean).toBeCloseTo(10e6 / 3, 0);
    expect(s.median).toBe(3e6);
    expect(s.std).toBeCloseTo(1.2472e6, -3);
  });

  // 真实锚点（2026-11-30 用户快照）：两条快照只隔 8.81 小时，速度 +1,621,410。
  // 按实际间隔归一 → 日均 ≈4.42m（与公式 4.44m 相符）；按「一天」算会得到 1.62m，
  // 把校准压到 ×0.36、天数从 ~153 天抬到 416 天（用户报的「天数不对」）。
  it('间隔不足一天时按实际时长归一（8.81 小时 +1,621,410 → 日均 ≈4.42m）', () => {
    const a: TrainingSnapshot = {
      ...mkSnap('2026-11-29', 0), speed: 267_726_073,
      ts: Date.UTC(2026, 10, 29, 15, 52, 57),
    };
    const b: TrainingSnapshot = {
      ...mkSnap('2026-11-30', 0), speed: 269_347_483,
      ts: Date.UTC(2026, 10, 30, 0, 41, 24),
    };
    const s = must(dailyGainStats([a, b], 'speed'));
    expect(s.samples).toBe(1);
    expect(s.mean).toBeCloseTo(1_621_410 / (8.8075 / 24), -4);   // ≈4.418m
    expect(s.mean).toBeGreaterThan(4.4e6);
    expect(s.mean / (1_621_410 / (8.8075 / 24))).toBeCloseTo(1, 6);
  });

  it('间隔不足 2 小时的相邻快照不成样本', () => {
    const a: TrainingSnapshot = { ...mkSnap('2026-11-29', 0), speed: 1e6, ts: Date.UTC(2026, 10, 29, 10, 0, 0) };
    const b: TrainingSnapshot = { ...mkSnap('2026-11-30', 0), speed: 1.2e6, ts: Date.UTC(2026, 10, 29, 11, 0, 0) };
    expect(dailyGainStats([a, b], 'speed')).toBeNull();
  });

  it('projectModeA：天数/有效占比/σ 区间', () => {
    const s = { mean: 5e6, median: 5e6, std: 1e6, samples: 10 };
    const p = must(projectModeA(100e6, s, 100));
    expect(p.days).toBe(20);
    expect(p.daysLow).toBe(17);           // ceil(100m/(5+1)m)
    expect(p.daysHigh).toBe(25);          // ceil(100m/(5-1)m)
    expect(must(projectModeA(100e6, s, 90)).days).toBe(23);  // ceil(100m/0.9/5m)
  });

  it('projectModeA：σ≥mean 时保守侧无解 → 封顶为点估计', () => {
    const p = must(projectModeA(100e6, { mean: 5e6, median: 5e6, std: 6e6, samples: 5 }, 100));
    expect(p.days).toBe(20);
    expect(p.daysLow).toBe(10);           // ceil(100m/11m)
    expect(p.daysHigh).toBe(20);          // loMean<0 → 封顶
    expect(projectModeA(100e6, { mean: 0, median: 0, std: 0, samples: 5 }, 100)).toBeNull();
  });
});

describe('模式 B：参数模拟与校准', () => {
  const ctx = { stat: 'strength' as const, s: 1.3e9, happy: 1000, dots: 8.0, energyPerTrain: 50, perkMult: 1, dailyEnergy: 1500 };
  it('modelDailyGain = 次数 × 单次增益', () => {
    expect(modelDailyGain(ctx)).toBeCloseTo(30 * gainPerTrain(1.3e9, 1000, 8, 50, 1, 'strength'), 6);
  });
  it('校准系数 = 实测 ÷ 模型；无实测按 1', () => {
    const model = modelDailyGain(ctx);
    const p = must(projectModeB(model * 1.1 * 9.5, ctx, model * 1.1, 100));
    expect(p.calibration).toBeCloseTo(1.1, 6);
    expect(p.days).toBe(10);              // ceil(9.5)
    expect(must(projectModeB(1.1e6, ctx, null, 100)).calibration).toBeNull();
    expect(projectModeB(1.1e6, { ...ctx, dots: 0 }, null, 100)).toBeNull();  // 不可练
  });
});

describe('逐日复利外推（属性增长 → 单次增益增长）', () => {
  const ctx = { stat: 'strength' as const, s: 1.3e9, happy: 5025, dots: 8.0, energyPerTrain: 50, perkMult: 1, dailyEnergy: 1500 };

  it('天数少于「固定日均」线性外推（属性越高单次收益越高）', () => {
    const rem = 700e6;
    const linear = must(projectModeB(rem, ctx, null, 100));
    const iter = must(projectIterative(rem, ctx, null, 100));
    expect(iter.days).toBeLessThan(linear.days);
    expect(iter.dailyGainEnd).toBeGreaterThan(iter.dailyGain);   // 末日日均 > 首日日均
  });

  it('校准系数按比例缩放天数；无校准 + 有效占比 50% 天数约翻倍', () => {
    const rem = 700e6;
    const base = must(projectIterative(rem, ctx, null, 100));
    const half = must(projectIterative(rem, ctx, null, 50));
    expect(half.days).toBeGreaterThan(base.days * 1.7);
    const cal = must(projectIterative(rem, ctx, 2, 100));
    expect(cal.days).toBeLessThan(base.days);
  });

  it('不可练 / 剩余为 0 → null', () => {
    expect(projectIterative(0, ctx, null, 100)).toBeNull();
    expect(projectIterative(1e6, { ...ctx, dots: 0 }, null, 100)).toBeNull();
  });
});

describe('四维计划对比（statPlanTable，天数口径）', () => {
  const lab = must(gymById(31));       // The Sports Science Lab · 9.0 全属性 · 25e/次
  const gym3000 = must(gymById(27));   // 仅力量 8.0 · 50e/次
  const stats = { strength: 3e8, defense: 3e8, speed: 3e8, dexterity: 3e8 };
  const flat = { strength: 1, defense: 1, speed: 1, dexterity: 1 };
  const base = { happy: 5025, bonusByStat: flat, dailyEnergy: 1500 };
  const ctxOf = (stat: 'strength' | 'defense' | 'speed' | 'dexterity'): PlanContext => ({
    stat, s: 3e8, happy: 5025, dots: 9, energyPerTrain: 25, perkMult: 1, dailyEnergy: 1500,
  });

  it('四行一条属性；目标走默认里程碑；天数与 projectIterative 同源', () => {
    const rows = statPlanTable({ ...base, stats, gym: lab });
    expect(rows.map((r) => r.stat)).toEqual(['strength', 'defense', 'speed', 'dexterity']);
    const str = rows[0];
    expect(str.target).toBe(1e9);
    expect(str.perTrain).toBe(gainPerTrain(3e8, 5025, 9, 25, 1, 'strength'));
    expect(str.days).toBe(must(projectIterative(1e9 - 3e8, ctxOf('strength'), null, 100)).days);
  });

  it('本馆不可练：dots 0 → 单次增益 0、天数 null', () => {
    const rows = statPlanTable({ ...base, stats, gym: gym3000 });
    const str = must(rows.find((r) => r.stat === 'strength'));
    expect(str.perTrain).toBeGreaterThan(0);
    expect(str.days).toBeGreaterThan(0);
    for (const r of rows.filter((x) => x.stat !== 'strength')) {
      expect(r.dots).toBe(0);
      expect(r.perTrain).toBe(0);
      expect(r.days).toBeNull();
    }
  });

  it('加成越高天数越短；自定义目标与已达成', () => {
    const plain = statPlanTable({ ...base, stats, gym: lab });
    const boosted = statPlanTable({ ...base, stats, gym: lab, bonusByStat: { ...flat, speed: 1.5 } });
    const sp = (rows: typeof plain) => must(rows.find((r) => r.stat === 'speed'));
    expect(sp(boosted).perTrain / sp(plain).perTrain).toBeCloseTo(1.5, 6);
    expect(must(sp(boosted).days)).toBeLessThan(must(sp(plain).days));

    const custom = statPlanTable({ ...base, stats, gym: lab, targets: { strength: 2e9 } });
    expect(custom[0].target).toBe(2e9);
    expect(must(custom[0].days)).toBeGreaterThan(must(plain[0].days));

    const done = statPlanTable({ ...base, stats, gym: lab, targets: { strength: 1e8 } });
    expect(done[0].days).toBe(0);
  });

  it('校准系数四维共用（账号级漂移），传 null 等于不校准', () => {
    const plain = statPlanTable({ ...base, stats, gym: lab });
    const cal = statPlanTable({ ...base, stats, gym: lab, calibration: 2 });
    for (const row of cal) {
      const same = must(plain.find((r) => r.stat === row.stat));
      expect(must(row.days)).toBeLessThan(must(same.days));   // 实测比模型快一倍 → 天数更短
    }
    expect(statPlanTable({ ...base, stats, gym: lab, calibration: null })[0].days)
      .toBe(plain[0].days);
  });

  it('未识别健身房 → 空表（UI 给提示，不出假数字）', () => {
    expect(statPlanTable({ ...base, stats, gym: null })).toEqual([]);
  });
});

describe('经济测算与 xan 额度（需求 §4.4）', () => {
  it('日成本/总花费构成', () => {
    const c = economics(10, 3, true, 45_000, 37_500, 30);
    expect(c.xanPart).toBe(135_000);
    expect(c.refillPart).toBe(1_125_000);
    expect(c.perDay).toBe(1_260_000);
    expect(c.total).toBe(12_600_000);
    expect(economics(10, 3, false, 45_000, 37_500, 30).refillPart).toBe(0);
  });

  it('xanBudgetWarn：超额警示 / 稳态 / 无风险', () => {
    expect(xanBudgetWarn(0, 3, 60)).toContain('超出终身安全余额 150');
    expect(xanBudgetWarn(200, 3, 10)).toContain('稳态');
    expect(xanBudgetWarn(0, 3, 10)).toBeNull();
    expect(xanBudgetWarn(0, 0, 60)).toBeNull();
  });
});

// ── 静态数据与解析 ──
describe('健身房表（冰蛙 Jt 2026-11 抽取）', () => {
  it('33 家、id 唯一、能量档位合法', () => {
    expect(GYM_TABLE.length).toBe(33);
    expect(new Set(GYM_TABLE.map((g) => g.id)).size).toBe(33);
    for (const g of GYM_TABLE) expect([5, 10, 25, 50]).toContain(g.energy);
  });
  it("George's 7.3 全属性；Gym 3000 仅力量 8.0；special=8", () => {
    const george = must(gymById(24));
    for (const s of ['strength', 'defense', 'speed', 'dexterity'] as const) expect(gymDots(george, s)).toBe(7.3);
    const g3000 = must(gymById(27));
    expect(gymDots(g3000, 'strength')).toBe(8.0);
    expect(gymDots(g3000, 'defense')).toBe(0);
    expect(GYM_TABLE.filter((g) => g.special).length).toBe(8);
    expect(gymById(0)).toBeNull();
    expect(gymById(null)).toBeNull();
  });
  it('A/B/C 常数（手册 §2.1）', () => {
    expect(STAT_CONSTANTS.strength).toEqual({ A: 1600, B: 1700, C: 700 });
    expect(STAT_CONSTANTS.defense).toEqual({ A: 2100, B: -600, C: 1500 });
  });
});

describe('快照归一（snapshotFromApi，v1 平铺/嵌套混用形态——2026-11-29 用户实测响应锚点）', () => {
  it('battlestats/bars/basic 平铺 + personalstats 嵌套（真实响应子集）', () => {
    const s = snapshotFromApi({
      strength: 269389813, speed: 266841606, dexterity: 16, defense: 94711, total: 536326146,
      strength_modifier: -31,
      strength_info: ['+2% to Strength from Education', '-8% to Strength from Addiction', '-25% to Strength from Drug'],
      energy: { current: 50, maximum: 150, increment: 5, interval: 600, ticktime: 75, fulltime: 11475 },
      happy: { current: 4646, maximum: 5025, increment: 5, interval: 900, ticktime: 375, fulltime: 67875 },
      personalstats: { xantaken: 1000 },
      donator: 2,
    }, '2026-11-29', 12345);
    expect(s.strength).toBe(269389813);
    expect(s.speed).toBe(266841606);
    expect(s.happyCur).toBe(4646);
    expect(s.happyMax).toBe(5025);
    expect(s.energyMax).toBe(150);
    expect(s.xantaken).toBe(1000);
    expect(s.donator).toBe(2);
    expect(statValue(s, 'strength')).toBe(269389813);
    expect(snapshotHasStats(s)).toBe(true);
  });

  it('全 0 快照 → snapshotHasStats=false（有效性门槛：不落库、不预测）', () => {
    const bad = snapshotFromApi({}, '2026-11-29', 1);
    expect(bad.strength).toBe(0);
    expect(bad.date).toBe('2026-11-29');
    expect(snapshotHasStats(bad)).toBe(false);
  });
});

describe('parseLowestPrice（公共价格模块防御解析）', () => {
  it('listings 包裹 / 裸数组 / 深层包裹取最小价', () => {
    expect(parseLowestPrice({ itemmarket: { listings: [{ price: 100, quantity: 5 }, { price: 80, quantity: 1 }] } })).toBe(80);
    expect(parseLowestPrice([{ price: 300 }, { price: 250 }])).toBe(250);
    expect(parseLowestPrice({ data: { listings: [{ price: 37_455 }] } })).toBe(37_455);
    expect(parseLowestPrice({ pointsmarket: [{ price: 40_000 }, { price: 39_999 }] })).toBe(39_999);
  });
  it('pointsmarket 实测形态：单价字段为 cost，total_cost 不误采（2026-11-29 用户实测锚点）', () => {
    const j = {
      pointsmarket: [
        { id: 21950432, quantity: 2000, cost: 33_449, total_cost: 66_898_000 },
        { id: 21950428, quantity: 3000, cost: 33_450, total_cost: 100_350_000 },
        { id: 21950421, quantity: 30, cost: 33_494, total_cost: 1_004_820 },
      ],
    };
    expect(parseLowestPrice(j)).toBe(33_449);
  });
  it('错误体/无价格字段 → null', () => {
    expect(parseLowestPrice({ error: { code: 5, error: 'rate limit' } })).toBeNull();
    expect(parseLowestPrice({})).toBeNull();
    expect(parseLowestPrice({ itemmarket: [{ price: 0 }, { price: -5 }] })).toBeNull(); // 非正价不采纳
  });
});

describe('单次增益随机项区间（gainBand，需求 §5）', () => {
  it('对称区间 = 期望 × 200000/(200000±C)', () => {
    const b = gainBand(73804, 'speed');       // 速度 C=1350
    expect(b.pct).toBeCloseTo(1350 / 200000, 10);
    expect(b.lo).toBeCloseTo((73804 * 200000) / 201350, 4);
    expect(b.hi).toBeCloseTo((73804 * 200000) / 198650, 4);
    expect(b.lo).toBeLessThan(73804);
    expect(b.hi).toBeGreaterThan(73804);
  });

  it('各属性区间宽度按 C 递增：力量 < 敏捷 < 速度 < 防御', () => {
    const pct = (k: 'strength' | 'dexterity' | 'speed' | 'defense') => gainBand(1000, k).pct;
    expect(pct('strength')).toBeLessThan(pct('dexterity'));
    expect(pct('dexterity')).toBeLessThan(pct('speed'));
    expect(pct('speed')).toBeLessThan(pct('defense'));
  });

  it('实测锚点：2026-11-29 用户单次速度 +73,736.86 vs 预测 +73,804 落在区间内', () => {
    const b = gainBand(73804, 'speed');
    expect(73736.86).toBeGreaterThan(b.lo);
    expect(73736.86).toBeLessThan(b.hi);
    // 反解随机项：dS/(期望) = 200000/(200000+r) → r ≈ +182，远小于 C=1350
    const r = 200000 * (73804 / 73736.86 - 1);
    expect(r).toBeGreaterThan(0);
    expect(r).toBeLessThan(1350);
  });

  it('perTrain ≤ 0 或无效 → 空区间', () => {
    expect(gainBand(0, 'speed')).toEqual({ lo: 0, hi: 0, pct: 0 });
    expect(gainBand(-5, 'strength')).toEqual({ lo: 0, hi: 0, pct: 0 });
  });
});

describe('parseGymInfoV2：v2 /user/gym 归一', () => {
  it('标准形态：id/name + available=true 的已解锁健身房', () => {
    expect(parseGymInfoV2({
      gym: {
        id: 24,
        name: 'George IV',
        unlocked_gyms: [{ id: 1, available: true }, { id: 2, available: false }, { id: 3, available: true }],
      },
    })).toEqual({ gymId: 24, gymName: 'George IV', unlockedIds: [1, 3] });
  });

  it('无 gym / id 无效 → 全 null（调用方回退 v1 active_gym 与 settings）', () => {
    const empty = { gymId: null, gymName: null, unlockedIds: null };
    expect(parseGymInfoV2(null)).toEqual(empty);
    expect(parseGymInfoV2({})).toEqual(empty);
    expect(parseGymInfoV2({ gym: { id: 0 } })).toEqual(empty);
  });

  it('unlocked_gyms 缺失 → unlockedIds null（下拉框不做未解锁标记）', () => {
    expect(parseGymInfoV2({ gym: { id: 4, name: 'Premier' } })).toEqual({ gymId: 4, gymName: 'Premier', unlockedIds: null });
  });
});

describe('当前健身房的数据来源（v0.9.10 回归）', () => {
  it('gym id 不进长 TTL 缓存，只缓存 perks 文案', async () => {
    const { CACHE_POLICIES } = await import('../lib/core/cachePolicies');
    // 旧实现把「当前健身房 + perks」打包缓存 24h（training:gymPerks）：换馆后页面按旧馆
    // 的 dots / e 算一整天，「锻炼一次」与实测差一倍多（George's 7.3×10e vs Frontline 7.5×25e）
    expect(Object.keys(CACHE_POLICIES)).not.toContain('training:gymPerks');
    expect(Object.keys(CACHE_POLICIES)).toContain('training:perks');
  });

  it('两馆同参数下的量级差（用于对照用户实测 73.7k）', () => {
    const S = 282_222_514, H = 4944, P = 1.2275;
    const frontline = gainPerTrain(S, H, gymDots(must(gymById(26)), 'speed'), 25, P, 'speed');
    const georges = gainPerTrain(S, H, gymDots(must(gymById(24)), 'speed'), 10, P, 'speed');
    expect(frontline).toBeCloseTo(74_201, -1.5);   // 25e，与 11-29 实测 73,736 同量级
    expect(georges).toBeCloseTo(28_889, -1.5);     // 10e，用户看到的 28,892 就是这个
    expect(frontline / georges).toBeGreaterThan(2.5);
  });
});
