// 股票页状态（Pinia）：配置持久化 + 数据加载（缓存经 stocksRepo）+ 派生视图模型（纯函数在 lib/stocks / lib/app）
// 口径依据 docs/股票/需求文档.md；工程约定 docs/股票/技术文档.md §6。视图只读本 store，不直接发请求/写库。
import { computed, reactive, ref } from 'vue';
import { defineStore } from 'pinia';
import { catalogVersion, parseStockBonus } from '../catalog';
import { ApiError, API } from '../core/api';
import { getSetting, setSetting } from '../core/db';
import { apiErrorText } from '../core/errors';
import { logger } from '../core/log';
import { buildResolver, loadPricing } from '../app/stocks';
import {
  DEFAULT_BACKTEST_SPEC, DEFAULT_CONFIG, DEFAULT_MAX_BLOCKS, DEFAULT_TCI_CONFIG, DEFAULT_VALUATION,
  TCI_STOCK_ID,
  holdingViews, isTciActive, listOpportunities, buildAllStockRows, buildResearchView, buildTciScenario,
  normalizeTciBonusPct, resolveTciDeposit, runBacktest,
  bankMeritLevel, classifyKind, filterResearchRows, hurdleFromBank, nextPicks, researchLabelCounts,
  resolveHurdle, sortResearchRows, summarize,
  stocksRepo,
} from '../stocks';
import type {
  BacktestResult, BacktestSpec, BankRate, DailyBar, HoldingView, ParsedBonus, PortfolioSummary,
  PriceResolver, ResearchFilter, ResearchSortDir, ResearchSortKey, StockDetail, StockRow, StocksConfig,
  TciConfig, TciDepositMode, UserMoney, UserStock, ValuationInputs,
} from '../stocks';
import type { PricePool } from '../itemprices/model';

const log = logger('stocks');
const CONFIG_KEY = 'stocks.config';
const MARKET_MIN_GAP_MS = 60_000;
const HOLDINGS_MIN_GAP_MS = 60_000;
/** 我的钱包 / 定存：需求 §6.4「5 分钟 1 次」——按最近一次「尝试」计时，失败也要冷却 */
const MONEY_MIN_GAP_MS = 5 * 60_000;

export type StocksTab = 'guide' | 'market' | 'my' | 'research';
export type KeyState = 'unknown' | 'none' | 'public' | 'limited' | 'error';
export type StockFilter = 'all' | 'active' | 'passive' | 'low' | 'priced';

const cloneDefaultConfig = (): StocksConfig => ({
  ...DEFAULT_CONFIG,
  valuation: { ...DEFAULT_VALUATION, manualItemValue: {} },
  tci: { ...DEFAULT_TCI_CONFIG },
});

/** 宽容归一化持久化配置：缺字段补默认、非法值夹紧、v 不匹配回落默认（保留可识别字段） */
export function normalizeConfig(raw: unknown): StocksConfig {
  const d = cloneDefaultConfig();
  if (!raw || typeof raw !== 'object') return d;
  const r = raw as Record<string, unknown>;
  const numOr = (v: unknown, dflt: number): number => {
    const n = Number(v);
    return Number.isFinite(n) ? n : dflt;
  };
  const valRaw = (r.valuation && typeof r.valuation === 'object' ? r.valuation : {}) as Record<string, unknown>;
  const manual: Record<number, number | null> = {};
  if (valRaw.manualItemValue && typeof valRaw.manualItemValue === 'object') {
    for (const [k, v] of Object.entries(valRaw.manualItemValue as Record<string, unknown>)) {
      const id = Number(k);
      if (!Number.isFinite(id) || id <= 0) continue;
      const n = Number(v);
      manual[id] = Number.isFinite(n) && n > 0 ? n : null;
    }
  }
  const pointsRaw = Number(valRaw.pointsUnit);
  const tciRaw = (r.tci && typeof r.tci === 'object' ? r.tci : {}) as Record<string, unknown>;
  const depositModeRaw = tciRaw.depositMode;
  const depositMode: TciDepositMode = depositModeRaw === 'oilRig' || depositModeRaw === 'actual' || depositModeRaw === 'manual'
    ? depositModeRaw : 'max';
  const manualDepositRaw = Number(tciRaw.depositManual);
  const termRaw = tciRaw.termDays;
  const termDays = termRaw === null
    ? null
    : (Number.isFinite(Number(termRaw)) && Number(termRaw) > 0 ? Math.floor(Number(termRaw)) : d.tci.termDays);
  const tci: TciConfig = {
    depositMode,
    depositManual: Number.isFinite(manualDepositRaw) && manualDepositRaw > 0 ? manualDepositRaw : null,
    termDays,
    bonusPct: normalizeTciBonusPct(tciRaw.bonusPct ?? d.tci.bonusPct),
  };
  // 配置版本迁移：v1 → v2（2026-12-28）。v2 的门槛默认「银行实时 APR 优先、手填兜底」（需求 D6 / §5.3）。
  // 只有旧配置仍是出厂默认（手填 20%）时才自动升级成「银行」；用户自己改过门槛的保持原样。
  const rawV = Number(r.v);
  const isV1 = !Number.isFinite(rawV) || rawV < 2;
  const rawMode = r.thresholdMode === 'bank' ? 'bank' : r.thresholdMode === 'manual' ? 'manual' : null;
  const rawManualPct = Math.max(0, numOr(r.manualThresholdPct, d.manualThresholdPct));
  const thresholdMode: 'bank' | 'manual' = rawMode === null
    ? d.thresholdMode
    : (isV1 && rawMode === 'manual' && rawManualPct === 20 ? 'bank' : rawMode);
  return {
    v: 2,
    thresholdMode,
    manualThresholdPct: rawManualPct,
    bankMerits: Math.max(0, Math.min(10, Math.floor(numOr(r.bankMerits, d.bankMerits)))),
    hasTci: r.hasTci === true,
    valuation: {
      energyPer100: Math.max(0, numOr(valRaw.energyPer100, d.valuation.energyPer100)),
      nervePer50: Math.max(0, numOr(valRaw.nervePer50, d.valuation.nervePer50)),
      happyPer1000: Math.max(0, numOr(valRaw.happyPer1000, d.valuation.happyPer1000)),
      pointsUnit: Number.isFinite(pointsRaw) && pointsRaw > 0 ? pointsRaw : null,
      itemDiscountPct: Math.max(0, Math.min(100, numOr(valRaw.itemDiscountPct, 0))),
      manualItemValue: manual,
    },
    budget: Number.isFinite(Number(r.budget)) && Number(r.budget) > 0 ? Number(r.budget) : null,
    researchStockId: Number.isFinite(Number(r.researchStockId)) && Number(r.researchStockId) > 0
      ? Math.floor(Number(r.researchStockId)) : d.researchStockId,
    tci,
  };
}

export const useStocksStore = defineStore('stocks', () => {
  // ── 配置（settings['stocks.config']）──
  const config = reactive<StocksConfig>(cloneDefaultConfig());
  const configLoaded = ref(false);

  // ── 行情 / 银行 ──
  const market = ref<StockRow[]>([]);
  const marketAt = ref(0);
  const marketFresh = ref(true);
  const marketErr = ref<string | null>(null);
  const marketLoading = ref(false);
  let lastMarketTry = 0;

  const bankRates = ref<BankRate[]>([]);
  const bankAt = ref(0);
  const bankErr = ref<string | null>(null);
  const meritLevel = ref(0);
  const meritAuto = ref(false);

  // ── 我的 ──
  const keyState = ref<KeyState>('unknown');
  const holdings = ref<UserStock[]>([]);
  const holdingsAt = ref(0);
  const holdingsErr = ref<string | null>(null);
  const holdingsLoading = ref(false);
  const wallet = ref<number | null>(null);
  const walletAt = ref(0);
  /** 钱包 / 定存读取失败原因（null = 正常） */
  const walletErr = ref<string | null>(null);
  /** 当前定存（/user/money city_bank；TCI 专项「我的当前定存」口径） */
  const cityBank = ref<UserMoney['cityBank']>(null);
  let lastHoldingsTry = 0;
  let lastMoneyTry = 0;

  // ── 价格池 / 点数价（估值）──
  const pricePool = ref<PricePool | null>(null);
  const pointsUnitAuto = ref<number | null>(null);
  const pricingLoaded = ref(false);
  const pricingLoading = ref(false);
  const pricingErr = ref<string | null>(null);

  // ── 日线（Tornsy）──
  const series = reactive<Record<string, DailyBar[]>>({});
  const seriesProgress = ref<{ done: number; total: number; failed: number } | null>(null);
  const seriesErr = ref<string | null>(null);
  let seriesRun: Promise<void> | null = null;

  // ── 研究页 ──
  const researchId = ref(config.researchStockId);
  const detail = ref<StockDetail | null>(null);
  const detailAt = ref(0);
  const detailErr = ref<string | null>(null);
  const researchLoading = ref(false);
  let researchToken = 0;
  /** 研究页两种模式：全市场自身历史估值排行（默认）↔ 个股详情 */
  const researchMode = ref<'list' | 'detail'>('list');
  const researchSort = ref<{ key: ResearchSortKey; dir: ResearchSortDir }>({ key: 'pctile', dir: 'asc' });
  const researchFilter = ref<ResearchFilter>('all');

  // ── 抽屉 ──
  const drawerId = ref<number | null>(null);
  const drawerDetail = ref<StockDetail | null>(null);

  // ── UI 状态（不落盘，除 researchStockId / budget）──
  const tab = ref<StocksTab>('guide');
  const marketSub = ref<'rank' | 'all'>('rank');
  const onlyAffordable = ref(false);
  const showAllOpp = ref(false);
  const stockFilter = ref<StockFilter>('all');
  const btOpen = ref(false);
  const btSpec = reactive<BacktestSpec>({ ...DEFAULT_BACKTEST_SPEC });

  // ── 计算属性 ──
  const parsed = computed<Map<number, ParsedBonus>>(() => {
    const m = new Map<number, ParsedBonus>();
    for (const s of market.value) m.set(s.id, classifyKind(parseStockBonus(s.description)));
    return m;
  });

  const resolver = computed<PriceResolver>(() => {
    void catalogVersion.value; // catalog 装载完成后重建（名称 → 物品 id 查表依赖固定信息表）
    return buildResolver(pricePool.value);
  });

  /** 实际用于估值的输入：点数单价优先用自动取到的，否则沿用上次保存的 */
  const effectiveValuation = computed<ValuationInputs>(() => ({
    ...config.valuation,
    manualItemValue: config.valuation.manualItemValue,
    pointsUnit: pointsUnitAuto.value ?? config.valuation.pointsUnit,
  }));

  /** 有效 merit 等级：自动读到用自动值，否则用手填 / 上次保存值 */
  const effectiveMerits = computed(() => (meritAuto.value ? meritLevel.value : config.bankMerits));
  /** TCI 实际持有且已激活（仅 Limited key 且持仓加载成功时有值；否则 null = 用手动勾选） */
  const hasTciActual = computed<boolean | null>(() => {
    if (keyState.value !== 'limited') return null;
    const stock = market.value.find((s) => s.id === TCI_STOCK_ID) ?? null;
    const u = holdings.value.find((h) => h.id === TCI_STOCK_ID) ?? null;
    return !!stock && !!u && isTciActive(stock, u.shares, u.available);
  });
  /** 门槛与 TCI 卡片共用：实际持仓优先，未加载持仓时回退手动勾选 */
  const effectiveHasTci = computed(() => hasTciActual.value ?? config.hasTci);
  const bankHurdle = computed(() => hurdleFromBank(bankRates.value, effectiveMerits.value, effectiveHasTci.value));
  const hurdlePct = computed(() => resolveHurdle(config, bankHurdle.value?.effectiveAprPct ?? null));
  const hurdleSource = computed<'manual' | 'bank' | 'fallback'>(() => {
    if (config.thresholdMode === 'bank') return bankHurdle.value ? 'bank' : 'fallback';
    return 'manual';
  });

  const allRows = computed(() => buildAllStockRows({
    stocks: market.value,
    parsed: parsed.value,
    valuation: effectiveValuation.value,
    resolver: resolver.value,
    thresholdPct: hurdlePct.value,
    seriesBySym: series,
  }));

  const opportunities = computed(() => listOpportunities(
    market.value, parsed.value, effectiveValuation.value, resolver.value,
    { maxBlocks: DEFAULT_MAX_BLOCKS, thresholdPct: hurdlePct.value },
  ));

  const holdingRows = computed<HoldingView[]>(() => holdingViews(
    market.value, holdings.value, parsed.value, effectiveValuation.value, resolver.value,
  ));
  const summary = computed<PortfolioSummary>(() => summarize(holdingRows.value));
  const picks = computed(() => nextPicks(
    market.value, holdings.value, parsed.value, effectiveValuation.value, resolver.value,
    wallet.value, hurdlePct.value,
  ));

  // ── TCI 银行满额加成专项 ──
  const tciRow = computed(() => market.value.find((s) => s.id === TCI_STOCK_ID) ?? null);
  const tciHolding = computed(() => holdingRows.value.find((h) => h.stock.id === TCI_STOCK_ID) ?? null);
  const tciDeposit = computed(() => resolveTciDeposit(
    config.tci.depositMode, config.tci.depositManual, cityBank.value?.principal ?? null,
  ));
  /** 选了「我的当前定存」但没取到 city_bank → 回落满额 $2B，UI 需提示 */
  const tciDepositFallback = computed(() => config.tci.depositMode === 'actual'
    && !(cityBank.value && cityBank.value.principal > 0));
  const tciScenario = computed(() => buildTciScenario({
    stock: tciRow.value,
    rates: bankRates.value,
    meritLevel: effectiveMerits.value,
    deposit: tciDeposit.value,
    termDays: config.tci.termDays,
    bonusPct: config.tci.bonusPct,
  }));

  const researchStock = computed<StockRow | null>(() => {
    const s = market.value.find((x) => x.id === researchId.value);
    if (s) return s;
    const d = detail.value;
    return d ? d : null;
  });

  const researchView = computed(() => {
    const s = researchStock.value;
    if (!s) return null;
    return buildResearchView({
      stock: s,
      detail: detail.value && detail.value.id === s.id ? detail.value : null,
      series: series[s.sym] ?? null,
      parsed: parsed.value.get(s.id) ?? null,
      valuation: effectiveValuation.value,
      resolver: resolver.value,
      thresholdPct: hurdlePct.value,
    });
  });

  /** 研究页 · 全市场列表行（筛选 + 排序；无日线的排尾） */
  const researchRows = computed(() => sortResearchRows(
    filterResearchRows(allRows.value, researchFilter.value),
    researchSort.value.key,
    researchSort.value.dir,
  ));
  /** 五档分布计数（按全部 35 只，不受筛选影响） */
  const researchCounts = computed(() => researchLabelCounts(allRows.value));

  const drawer = computed(() => {
    if (drawerId.value == null) return null;
    const id = drawerId.value;
    const s = market.value.find((x) => x.id === id) ?? null;
    if (!s) return null;
    const row = allRows.value.find((r) => r.stock.id === id) ?? null;
    const view = buildResearchView({
      stock: s,
      detail: drawerDetail.value && drawerDetail.value.id === id ? drawerDetail.value : null,
      series: series[s.sym] ?? null,
      parsed: parsed.value.get(id) ?? null,
      valuation: effectiveValuation.value,
      resolver: resolver.value,
      thresholdPct: hurdlePct.value,
    });
    const holding = holdingRows.value.find((h) => h.stock.id === id) ?? null;
    return { stock: s, parsed: parsed.value.get(id) ?? null, row, view, holding };
  });

  const btResult = computed<BacktestResult | null>(() => {
    if (!btOpen.value) return null;
    if (Object.keys(series).length < 2) return null;
    return runBacktest(series, btSpec);
  });

  // ── 配置持久化 ──
  let saveTimer: ReturnType<typeof setTimeout> | null = null;

  async function flushConfig(): Promise<void> {
    if (saveTimer) {
      clearTimeout(saveTimer);
      saveTimer = null;
    }
    try {
      await setSetting(CONFIG_KEY, JSON.parse(JSON.stringify(config)) as StocksConfig);
    } catch (e) {
      log.warn('保存 stocks.config 失败', e);
    }
  }

  function saveConfig(): void {
    if (saveTimer) clearTimeout(saveTimer);
    saveTimer = setTimeout(() => {
      saveTimer = null;
      void flushConfig();
    }, 300);
  }

  async function loadConfig(): Promise<void> {
    let raw: unknown = null;
    try {
      raw = await getSetting(CONFIG_KEY, null);
    } catch (e) {
      log.warn('读取 stocks.config 失败，使用默认配置', e);
    }
    Object.assign(config, normalizeConfig(raw));
    researchId.value = config.researchStockId;
    configLoaded.value = true;
  }

  // ── 数据加载 ──
  async function refreshMarket(force = false): Promise<void> {
    if (marketLoading.value) return;
    if (!force && market.value.length && Date.now() - lastMarketTry < MARKET_MIN_GAP_MS) return;
    marketLoading.value = true;
    marketErr.value = null;
    lastMarketTry = Date.now();
    try {
      const snap = await stocksRepo.getMarketSnapshot({ force });
      market.value = snap.value;
      marketAt.value = snap.ts;
      marketFresh.value = snap.fresh;
    } catch (e) {
      if (e instanceof ApiError && (e.kind === 'NO_KEY' || e.kind === 'BAD_KEY')) {
        marketErr.value = e.kind === 'NO_KEY' ? 'no-key' : 'bad-key';
      } else {
        marketErr.value = apiErrorText(e);
      }
    } finally {
      marketLoading.value = false;
    }
  }

  async function refreshMerits(force = false): Promise<void> {
    if ((await API.getKey().catch(() => null)) == null) {
      meritAuto.value = false;
      return;
    }
    try {
      const snap = await stocksRepo.getUserMerits({ force });
      meritLevel.value = bankMeritLevel(snap.value);
      meritAuto.value = true;
      if (config.bankMerits !== meritLevel.value) {
        config.bankMerits = meritLevel.value;
        saveConfig();
      }
    } catch {
      meritAuto.value = false; // 拉不到 → 用 config.bankMerits（手填 / 上次保存）
    }
  }

  async function refreshBank(force = false): Promise<void> {
    try {
      const snap = await stocksRepo.getBankRates({ force });
      bankRates.value = snap.value;
      bankAt.value = snap.ts;
      bankErr.value = null;
    } catch (e) {
      bankErr.value = apiErrorText(e);
    }
    await refreshMerits(force);
  }

  async function ensurePricing(force = false): Promise<void> {
    if (pricingLoading.value) return;
    if (pricingLoaded.value && !force) return;
    pricingLoading.value = true;
    pricingErr.value = null;
    try {
      const res = await loadPricing();
      pricePool.value = res.pool;
      pointsUnitAuto.value = res.pointsUnit;
      pricingLoaded.value = true;
      pricingErr.value = res.err;
    } catch (e) {
      pricingErr.value = apiErrorText(e);
    } finally {
      pricingLoading.value = false;
    }
  }

  async function loadHoldings(force = false): Promise<void> {
    if (holdingsLoading.value) return;
    if (!force) {
      // 已知 key 不是 Limited 就直接跳过：/user/stocks 需要 Limited（user:stocks），
      // Public key 调它必然 NO_ACCESS——每次切 tab 重发只会白耗官方 API 配额
      // （需求 §6.4「≥60 秒 1 次」+ 验收 #9「tab 切换不重复拉」）。
      if (keyState.value === 'public' || keyState.value === 'none') return;
      if (Date.now() - lastHoldingsTry < HOLDINGS_MIN_GAP_MS) return;
    }
    holdingsLoading.value = true;
    holdingsErr.value = null;
    lastHoldingsTry = Date.now();
    try {
      const key = await API.getKey().catch(() => null);
      if (!key) {
        keyState.value = 'none';
        holdings.value = [];
        holdingsAt.value = 0;
        return;
      }
      try {
        const snap = await stocksRepo.getUserStocks({ force });
        holdings.value = snap.value;
        holdingsAt.value = snap.ts;
        keyState.value = 'limited';
      } catch (e) {
        if (e instanceof ApiError && (e.kind === 'NO_ACCESS' || e.code === 7 || e.code === 16)) {
          keyState.value = 'public';
          holdings.value = [];
          holdingsErr.value = 'no-access';
        } else if (e instanceof ApiError && (e.kind === 'NO_KEY' || e.kind === 'BAD_KEY')) {
          keyState.value = 'none';
          holdings.value = [];
          holdingsErr.value = e.kind === 'NO_KEY' ? 'no-key' : 'bad-key';
        } else {
          holdingsErr.value = apiErrorText(e);
          if (keyState.value !== 'limited') keyState.value = 'error';
        }
      }
    } finally {
      holdingsLoading.value = false;
    }
  }

  async function loadMoney(force = false): Promise<void> {
    // 5 分钟节流按「最近一次尝试」计时（成功失败都冷却）：否则失败后每次切 tab 都会重发 /user/money。
    if (!force && Date.now() - lastMoneyTry < MONEY_MIN_GAP_MS) return;
    lastMoneyTry = Date.now();
    if ((await API.getKey().catch(() => null)) == null) {
      wallet.value = null;
      return;
    }
    try {
      const snap = await stocksRepo.getUserMoney({ force });
      if (snap.value) {
        wallet.value = snap.value.wallet;
        cityBank.value = snap.value.cityBank ?? null;
        walletAt.value = snap.ts;
        walletErr.value = null;
      }
    } catch (e) {
      // 不静默：推荐卡不显示「现金够」的同时要让用户知道是读取失败（log + 可见状态）
      wallet.value = null;
      walletErr.value = apiErrorText(e);
      log.warn('我的钱包读取失败：', e);
    }
  }

  async function ensureOneSeries(sym: string): Promise<void> {
    const key = String(sym || '').toUpperCase();
    if (!key || series[key]) return;
    try {
      const snap = await stocksRepo.getDailySeries(key);
      series[key] = snap.value;
    } catch (e) {
      /* 单只失败：指标区按「暂无日线」降级，但计数 + 记日志（不静默吞掉） */
      if (seriesProgress.value) seriesProgress.value.failed += 1;
      log.warn(`日线补齐失败 ${key}：`, e);
    }
  }

  async function ensureSeries(force = false): Promise<void> {
    if (seriesRun) return seriesRun;
    const missing = market.value.map((s) => s.sym).filter((sym) => !series[sym]);
    if (!missing.length) return;
    seriesErr.value = null;
    seriesProgress.value = { done: 0, total: missing.length, failed: 0 };
    seriesRun = (async () => {
      try {
        const res = await stocksRepo.ensureDailySeries(missing, (p) => {
          seriesProgress.value = { done: p.done, total: p.total, failed: p.failed };
        }, { force });
        for (const [k, v] of Object.entries(res.series)) series[k] = v;
        if (res.failed.length && res.ok.length === 0) {
          seriesErr.value = `Tornsy 日线拉取失败（${res.failed.length} 只）`;
        } else if (res.failed.length) {
          seriesErr.value = `Tornsy 部分失败（${res.failed.length} 只），已用已有缓存`;
        }
      } catch (e) {
        seriesErr.value = apiErrorText(e);
      } finally {
        seriesProgress.value = null;
        seriesRun = null;
      }
    })();
    return seriesRun;
  }

  async function loadResearch(id: number): Promise<void> {
    researchId.value = id;
    if (config.researchStockId !== id) {
      config.researchStockId = id;
      saveConfig();
    }
    const token = ++researchToken;
    researchLoading.value = true;
    detailErr.value = null;
    try {
      const snap = await stocksRepo.getStockDetail(id);
      if (token !== researchToken) return;
      detail.value = snap.value;
      detailAt.value = snap.ts;
    } catch (e) {
      if (token !== researchToken) return;
      detail.value = null;
      detailErr.value = apiErrorText(e);
    } finally {
      if (token === researchToken) researchLoading.value = false;
    }
    const sym = market.value.find((s) => s.id === id)?.sym ?? detail.value?.sym;
    if (sym) await ensureOneSeries(sym);
  }

  async function openDrawer(id: number): Promise<void> {
    drawerId.value = id;
    drawerDetail.value = null;
    try {
      const snap = await stocksRepo.getStockDetail(id);
      if (drawerId.value === id) drawerDetail.value = snap.value;
    } catch {
      /* 抽屉缺六窗口时不崩：只少一段位置条 */
    }
    const sym = market.value.find((s) => s.id === id)?.sym;
    if (sym) await ensureOneSeries(sym);
  }

  function closeDrawer(): void {
    drawerId.value = null;
    drawerDetail.value = null;
  }

  // ── tab / 懒加载 ──
  function setTab(t: StocksTab): void {
    tab.value = t;
    void ensureForTab(t);
  }

  async function ensureForTab(t: StocksTab): Promise<void> {
    if (t === 'guide') return;
    if (t === 'market') {
      await Promise.all([ensurePricing(), refreshMarket()]);
      // 顺带拉一次持仓（60s 缓存、失败静默）：TCI 专项卡按实际持仓识别已持有/已激活
      void loadHoldings();
      if (marketSub.value === 'all') void ensureSeries();
      return;
    }
    if (t === 'my') {
      await Promise.all([ensurePricing(), refreshMarket()]);
      await loadHoldings();
      await loadMoney();
      return;
    }
    if (t === 'research') {
      await Promise.all([ensurePricing(), refreshMarket()]);
      void ensureSeries(); // 全市场列表的指标依赖 35 只日线（已缓存的直接命中）
      if (researchMode.value === 'detail') await loadResearch(researchId.value);
    }
  }

  /** 手动刷新：行情/银行强制重取，并把当前 tab 的数据也刷一遍（持仓用 force，研究页重拉详情与日线） */
  async function refreshAll(): Promise<void> {
    await Promise.all([ensurePricing(true), refreshMarket(true), refreshBank(true)]);
    if (tab.value === 'market') {
      if (marketSub.value === 'all') void ensureSeries();
    } else if (tab.value === 'my') {
      await Promise.all([loadHoldings(true), loadMoney(true)]);
    } else if (tab.value === 'research') {
      await loadResearch(researchId.value);
    }
  }

  function setMarketSub(sub: 'rank' | 'all'): void {
    marketSub.value = sub;
    if (sub === 'all') void ensureSeries();
  }

  function setResearchId(id: number): void {
    void loadResearch(id);
  }

  function setResearchSort(key: ResearchSortKey): void {
    const cur = researchSort.value;
    researchSort.value = cur.key === key ? { key, dir: cur.dir === 'asc' ? 'desc' : 'asc' } : { key, dir: 'asc' };
  }

  function setResearchFilter(f: ResearchFilter): void {
    researchFilter.value = f;
  }

  /** 列表点行 → 进入个股详情（拉详情 + 该股日线） */
  function openResearchDetail(id: number): void {
    researchMode.value = 'detail';
    btOpen.value = false;
    void loadResearch(id);
  }

  function backResearchList(): void {
    researchMode.value = 'list';
  }

  function toggleBt(): void {
    btOpen.value = !btOpen.value;
    if (btOpen.value) void ensureSeries();
  }

  function setBtSpec(patch: Partial<BacktestSpec>): void {
    Object.assign(btSpec, patch);
  }

  // ── 配置修改（改完即重算；写盘防抖）──
  function setThresholdMode(mode: 'manual' | 'bank'): void {
    config.thresholdMode = mode;
    saveConfig();
  }

  function setManualThreshold(pct: number): void {
    const n = Number(pct);
    config.manualThresholdPct = Number.isFinite(n) ? Math.max(0, Math.min(200, n)) : 0;
    saveConfig();
  }

  function setBudget(v: number | null): void {
    if (v == null || !Number.isFinite(v) || v <= 0) config.budget = null;
    else config.budget = Math.floor(v);
    saveConfig();
  }

  function setValuation(patch: Partial<ValuationInputs>): void {
    const v = config.valuation;
    if (patch.energyPer100 != null) v.energyPer100 = Math.max(0, Number(patch.energyPer100) || 0);
    if (patch.nervePer50 != null) v.nervePer50 = Math.max(0, Number(patch.nervePer50) || 0);
    if (patch.happyPer1000 != null) v.happyPer1000 = Math.max(0, Number(patch.happyPer1000) || 0);
    if ('pointsUnit' in patch) {
      const n = Number(patch.pointsUnit);
      v.pointsUnit = Number.isFinite(n) && n > 0 ? n : null;
    }
    if (patch.itemDiscountPct != null) {
      v.itemDiscountPct = Math.max(0, Math.min(100, Number(patch.itemDiscountPct) || 0));
    }
    if (patch.manualItemValue) {
      const next: Record<number, number | null> = { ...v.manualItemValue };
      for (const [k, val] of Object.entries(patch.manualItemValue)) {
        const id = Number(k);
        if (!Number.isFinite(id)) continue;
        const n = Number(val);
        next[id] = Number.isFinite(n) && n > 0 ? n : null;
      }
      v.manualItemValue = next;
    }
    saveConfig();
  }

  function setManualItemValue(stockId: number, value: number | null): void {
    setValuation({ manualItemValue: { [stockId]: value } });
  }

  function setBankMerits(level: number): void {
    const n = Number(level);
    config.bankMerits = Number.isFinite(n) ? Math.max(0, Math.min(10, Math.floor(n))) : 0;
    saveConfig();
  }

  function setHasTci(v: boolean): void {
    config.hasTci = v === true;
    saveConfig();
  }

  // ── TCI 专项配置（改完即重算；写盘防抖）──
  function setTciDepositMode(mode: TciDepositMode): void {
    config.tci.depositMode = mode === 'oilRig' || mode === 'actual' || mode === 'manual' ? mode : 'max';
    saveConfig();
  }

  function setTciDepositManual(v: number | null): void {
    const n = Number(v);
    config.tci.depositManual = v != null && Number.isFinite(n) && n > 0 ? n : null;
    saveConfig();
  }

  function setTciTermDays(days: number | null): void {
    if (days == null) {
      config.tci.termDays = null;
      saveConfig();
      return;
    }
    const n = Number(days);
    config.tci.termDays = Number.isFinite(n) && n > 0 ? Math.floor(n) : DEFAULT_TCI_CONFIG.termDays;
    saveConfig();
  }

  function setTciBonusPct(pct: number): void {
    config.tci.bonusPct = normalizeTciBonusPct(pct);
    saveConfig();
  }

  function toggleAffordable(): void { onlyAffordable.value = !onlyAffordable.value; }
  function setShowAllOpp(v: boolean): void { showAllOpp.value = v; }
  function setStockFilter(f: StockFilter): void { stockFilter.value = f; }

  async function init(): Promise<void> {
    if (initialized) return;
    initialized = true;
    await loadConfig();
    await Promise.all([refreshMarket(), refreshBank()]);
    void ensureForTab(tab.value);
  }

  let initialized = false;

  return {
    // 配置
    config, configLoaded,
    // 数据
    market, marketAt, marketFresh, marketErr, marketLoading,
    bankRates, bankAt, bankErr, meritLevel, meritAuto,
    keyState, holdings, holdingsAt, holdingsErr, holdingsLoading, wallet, walletAt, walletErr, cityBank,
    pricePool, pointsUnitAuto, pricingLoaded, pricingLoading, pricingErr,
    series, seriesProgress, seriesErr,
    researchId, detail, detailAt, detailErr, researchLoading, researchMode, researchSort, researchFilter,
    drawerId, drawerDetail,
    // UI
    tab, marketSub, onlyAffordable, showAllOpp, stockFilter, btOpen, btSpec,
    // 计算属性
    parsed, resolver, effectiveValuation, effectiveMerits, hasTciActual, effectiveHasTci, bankHurdle, hurdlePct, hurdleSource,
    allRows, opportunities, holdingRows, summary, picks, tciRow, tciHolding, tciDeposit, tciDepositFallback, tciScenario,
    researchStock, researchView, researchRows, researchCounts, drawer, btResult,
    // 动作
    init, refreshAll, refreshMarket, refreshBank, ensurePricing, loadHoldings, loadMoney,
    ensureSeries, loadResearch, openDrawer, closeDrawer,
    setTab, setMarketSub, setResearchId, setResearchSort, setResearchFilter, openResearchDetail, backResearchList, toggleBt, setBtSpec,
    setThresholdMode, setManualThreshold, setBudget, setValuation, setManualItemValue,
    setBankMerits, setHasTci, setTciDepositMode, setTciDepositManual, setTciTermDays, setTciBonusPct,
    toggleAffordable, setShowAllOpp, setStockFilter,
    saveConfig, flushConfig, loadConfig,
  };
});
