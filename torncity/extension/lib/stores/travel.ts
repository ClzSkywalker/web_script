// 飞花页状态（docs/飞花/需求文档.md §4/§5）：数据编排 + 本地覆盖参数 + 行程
//
// 数据分工（D2）：官方 API 提供旅行状态/冷却；Torn Oracle 提供商店库存、补货窗口、落地概率、出口排行。
// 设置分工（D13）：Oracle /settings 只读当默认值，本地只做覆盖、绝不写回。
// 刷新节奏（§8）：商店 15 s、预测 30 s（api 层缓存）、出口排行 60 s；页面不可见时不轮询。
import { defineStore } from 'pinia';
import { computed, ref } from 'vue';
import {
  Oracle, capacityFor, candidatesAt, exportRows, groupByCountry, marginPerItem, MAX_ONE_OPTIONS, MAX_ONE_POOL, ONE_SORTS,
  oneOptions, planDay, prepareFromShops, rankCandidates, roundTripMs, shopRows, totals, unitSell,
  STALE_SHELF_MS, friendlyOracle, OracleError,
  type Candidate, type Country, type ExportComputed, type ExportRow, type ForecastBatch, type Leg, type OneSort, type PlanCfg,
  type PlanPrep, type Shop, type ShopRow, type WaitMode,
  type ShopSort, type TravelConfig,
} from '../travel';
import { browser } from '#imports';
import { API } from '../core/api';
import { defineCache } from '../core/cache';
import { CACHE_POLICIES } from '../core/cachePolicies';
import { getSetting, setSetting } from '../core/db';
import { logger } from '../core/log';
import { mirrorCredentials } from '../app/credentialsBackup';

const log = logger('travel');

/** 商店 + 预测快照（一对，缺预测就算不出利润）：开门先画它，网络在后台补 */
interface ShelfSnapshot { shop: Shop; batch: ForecastBatch }
const shelfCache = defineCache<ShelfSnapshot>('travel:shelf', CACHE_POLICIES['travel:shelf']);

const SHOP_MS = 15_000;
const EXPORTS_MS = 60_000;
const OVERRIDE_KEY = 'travel.overrides';
const COUNTRY_KEY = 'travel.country';
const PLAN_MODE_KEY = 'travel.planMode';
const ONE_SORT_KEY = 'travel.oneSort';
const PLAN_COUNTRIES_KEY = 'travel.planCountries';
/** 快照最长能顶多久上屏：超过 10 分钟宁可显示"读取中"，也不拿旧库存冒充现价（§8） */
const SHELF_PAINT_MS = 10 * 60_000;
const PLAN_BATCH_MS = 60_000;   // 各国预测的复用窗口（服务端 max-age=30，取 60 秒免抖动）
const PLAN_SHOP_MS = 60_000;    // 行程用的各国商店快照复用窗口（与预测同一节奏，避免库存/预测错位）
/** 取数据的把握门槛：故意压低（25%），判决仍用 landing_target。见 D19 —— 服务器对够不上
 *  门槛的物品**整行返回 null**，用 75% 去要数据等于让服务器替我们删掉"等一会儿就够格"的货 */
const FETCH_TARGET = 0.25;

export type LandMode = 'trip' | 'now' | 'custom';
/** 行程起点：立即出发（当成在家） / 按当前状态（在飞、在海外都算进去） */
export type PlanMode = 'now' | 'state';

export interface TravelOverrides {
  capacity?: number;
  travelType?: string;
  sellTo?: TravelConfig['sellTo'];
  haircutPct?: number;
  extraSlots?: number;
  extraType?: string;
  /** 以下为飞花参数弹窗的本地覆盖（Oracle /settings 同名项只当默认值） */
  endHours?: number;
  minMargin?: number;
  maxCost?: number;
  landingTarget?: number;
  landingFloor?: number;
  itemTypes?: string[];
  drugPriority?: boolean;
  maxDrugWait?: number;
  /** 回城比冷却结束晚多少分钟内仍算赶上吃药（分钟，默认 30） */
  doseGrace?: number;
  /** 等待策略：立即出发 / 利润优先 / 平衡（默认利润优先） */
  waitMode?: WaitMode;
  /** 两次出发之间最多等多久（分钟，默认 30）；now 模式忽略 */
  maxWait?: number;
  /** 「这一趟」的出发窗：0 = 立即出发；N = 最多等 N 分钟再飞（默认 0） */
  oneWait?: number;
}

export interface TravelLeg {
  destination: string | null;
  method: string | null;
  arrivalAt: number | null;
  timeLeft: number | null;
}

/** 落 IndexedDB 前转成普通对象：响应式代理会触发 DataCloneError（could not be cloned） */
const plain = <T>(value: T): T => JSON.parse(JSON.stringify(value)) as T;

const clock = (t: number | null): string => (t
  ? new Date(t).toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit', hour12: false })
  : '—');

export const useTravelStore = defineStore('travel', () => {
  // ── 账号 ──
  const haveToken = ref(false);
  const account = ref<Oracle.OracleAccount | null>(null);

  // ── 数据 ──
  const countries = ref<Country[]>([]);
  const shop = ref<Shop | null>(null);
  const batch = ref<ForecastBatch | null>(null);
  const exportsRows = ref<ExportRow[]>([]);
  const leg = ref<TravelLeg | null>(null);
  const drugCooldownSecs = ref(0);

  // ── 界面 ──
  const country = ref<string>('');
  const sort = ref<ShopSort>('margin');
  const landMode = ref<LandMode>('trip');
  const customAt = ref<number | null>(null);
  const planMode = ref<PlanMode>('now');
  /** 参与排行程的国家（空 = 全部）；用户可以把不想飞的国家剔掉 */
  const planCountries = ref<string[]>([]);
  const planBatches = ref<Record<string, { batch: ForecastBatch; at: number }>>({});
  /** 行程用的各国商店快照：候选池 = 每国在售全量物品（不是 /exports 的合同表） */
  const planShops = ref<Record<string, { shop: Shop; at: number }>>({});
  const planStage = ref('');
  const loading = ref(false);
  const refreshing = ref(false);
  const error = ref<string | null>(null);
  const stage = ref('');
  const now = ref(Date.now());
  const updatedAt = ref(0);
  const forecastsAt = ref(0);

  // ── 参数（Oracle 默认值 + 本地覆盖） ──
  const oracleCfg = ref<Oracle.OracleSettings | null>(null);
  const overrides = ref<TravelOverrides>({});

  let timer: ReturnType<typeof setInterval> | undefined;
  let clockTimer: ReturnType<typeof setInterval> | undefined;
  let lastExports = 0;

  const cfg = computed<TravelConfig>(() => {
    const o = oracleCfg.value;
    const v = overrides.value;
    return {
      capacity: v.capacity ?? o?.capacity ?? 28,
      extraSlots: v.extraSlots ?? o?.extra_slots ?? 0,
      extraType: v.extraType ?? o?.extra_type ?? 'Flower',
      sellTo: v.sellTo ?? o?.sell_to ?? 'best',
      haircutPct: v.haircutPct ?? o?.haircut_pct ?? 5,
      travelType: v.travelType ?? o?.travel_type ?? 'airstrip',
    };
  });

  const countryMeta = computed(() => countries.value.find((c) => c.code === country.value) || null);
  const flightMinutes = computed(() => countryMeta.value?.flight_minutes ?? null);

  /** 落地时刻：在飞时用真实 arrival_at；否则「现在 + 单程」或手选 */
  const landAt = computed<number | null>(() => {
    if (landMode.value === 'custom') return customAt.value;
    if (landMode.value === 'now') return now.value + (flightMinutes.value || 0) * 60_000;
    const tripArrival = leg.value?.arrivalAt;
    if (tripArrival) return tripArrival;
    const serverAt = batch.value?.land_at ? Date.parse(batch.value.land_at) : NaN;
    return Number.isFinite(serverAt) ? serverAt : null;
  });

  const rows = computed<ShopRow[]>(() => {
    const s = shop.value;
    if (!s) return [];
    return shopRows(s, batch.value, cfg.value, {
      flightMinutes: flightMinutes.value, landAt: landAt.value, now: now.value, sort: sort.value,
    });
  });

  const ranks = computed<ExportComputed[]>(() => {
    if (!exportsRows.value.length) return [];
    const byCountry: Record<string, number | null> = {};
    for (const c of countries.value) byCountry[c.code] = c.flight_minutes;
    return exportRows(exportsRows.value, cfg.value, byCountry);
  });

  const nextCountry = computed<string | null>(() => {
    if (leg.value?.destination && countries.value.some((c) => c.code === leg.value?.destination)) {
      return leg.value.destination;
    }
    return ranks.value[0]?.country ?? country.value ?? null;
  });

  const groupedRanks = computed(() => groupByCountry(ranks.value, nextCountry.value));

  const shopAge = computed(() => (shop.value?.observed_at ? now.value - Date.parse(shop.value.observed_at) : null));
  const stale = computed(() => shopAge.value !== null && shopAge.value > STALE_SHELF_MS);

  /** 行程从哪一刻开始：立即出发 = 现在；按当前状态 = 先把手上的航程走完 */
  const planStart = computed<number>(() => {
    if (planMode.value === 'now') return now.value;
    const dest = leg.value?.destination;
    const arrive = leg.value?.arrivalAt;
    if (dest === 'Torn' && arrive) return arrive;
    if (dest && arrive) return arrive + (flightMinutes.value || 0) * 60_000;
    return now.value;
  });

  /** 行程开始前你已经花掉的那一段（「按当前状态」时的一句交代） */
  const planLead = computed<string | null>(() => {
    if (planMode.value === 'now') return null;
    const dest = leg.value?.destination;
    const arrive = leg.value?.arrivalAt;
    if (dest === 'Torn' && arrive) return `正在飞回 Torn：${clock(arrive)} 落地后开始排`;
    if (dest && arrive) {
      const home = arrive + (flightMinutes.value || 0) * 60_000;
      return `现在在 ${countryName(dest)}：落地买货，${clock(home)} 回 Torn，之后按家里排`;
    }
    return '现在在 Torn，按家里排';
  });

  /** 计划国家里已拿到预测的批次 → 规划输入（看板与行程共用这一份） */
  const planPreps = computed<PlanPrep[]>(() => {
    const shops: Shop[] = [];
    const batches: ForecastBatch[] = [];
    for (const c of planCodes.value) {
      const s = planShops.value[c]?.shop;
      const b = planBatches.value[c]?.batch;
      if (!s || !b) continue;                    // 商店或预测缺一份，这国不参与
      shops.push(s);
      batches.push(b);
    }
    if (!batches.length) return [];
    return prepareFromShops(shops, batches, {
      sellTo: overrides.value.sellTo ?? oracleCfg.value?.sell_to ?? 'best',
      haircutPct: overrides.value.haircutPct ?? oracleCfg.value?.haircut_pct ?? 5,
      itemTypes: overrides.value.itemTypes ?? oracleCfg.value?.item_types ?? [],
      minMargin: overrides.value.minMargin ?? oracleCfg.value?.min_margin ?? 0,
      maxCost: overrides.value.maxCost ?? oracleCfg.value?.max_cost ?? 0,
    });
  });

  // ── 行程：只在用户点「算行程」时算一次，不跟着时钟实时重算（D21） ──
  interface PlanResultStored {
    legs: Leg[];
    profit: number;
    homeAt: number | null;
    note: string | null;
    candidates: Candidate[];
    missing: string[];
    /** 算于何时（ms）与当时的参数指纹：参数一动就标「已过期」，不自动重排 */
    at: number;
    signature: string;
    hours: number;
  }
  const planResult = ref<PlanResultStored | null>(null);
  const planRunning = ref(false);
  /** 计算已跑了多久（秒）：按钮上显示，免得"转圈不知道在等什么" */
  const planElapsed = ref(0);

  /** 「单趟推荐」是独立的一次计算：只推荐一趟，不接后续（D22） */
  interface OneResultStored {
    /** 合格选项池（按算的那一刻的排序口径取前 MAX_ONE_POOL 条）：大卡片和列表都从这里出 */
    alts: Candidate[];
    missing: string[];
    note: string | null;
    at: number;
    waitMin: number;
    signature: string;
  }
  const oneResult = ref<OneResultStored | null>(null);
  const oneRunning = ref(false);
  const oneElapsed = ref(0);
  /** 排序口径（D28）：默认每分钟收益；切换只在前端重排那份池子，不重新联网 */
  const oneSort = ref<OneSort>('ppm');
  /** 列表 = 池子按当前排序切前十：换排序真的会换出别的货，不是把同一批 10 条换个顺序 */
  const oneAlts = computed<Candidate[]>(() => (
    rankCandidates(oneResult.value?.alts ?? [], oneSort.value).slice(0, MAX_ONE_OPTIONS)
  ));
  /** 大卡片 = 列表第 1 条：同一个池子、同一个排序口径。曾经另有一条「先比利润」的推荐线，默认口径下
   *  大卡片和列表第 1 行各说各话（D30）——推荐不再有第二种算法 */
  const oneHero = computed<Candidate | null>(() => oneAlts.value[0] ?? null);
  const oneStale = computed<boolean>(() => (
    !!oneResult.value && oneResult.value.signature !== planSignature.value
  ));

  /** 拉齐计划国家的商店 + 预测，建成规划输入；缺的国家单独点名 */
  async function collectPlanInputs(): Promise<{ preps: PlanPrep[]; missing: string[] }> {
    await ensurePlanBatches(true);
    const shops: Shop[] = [];
    const batches: ForecastBatch[] = [];
    for (const c of planCodes.value) {
      const snap = planShops.value[c]?.shop;
      const b = planBatches.value[c]?.batch;
      if (!snap || !b) continue;
      shops.push(snap);
      batches.push(b);
    }
    if (!batches.length) return { preps: [], missing: planCodes.value.slice() };
    const preps = prepareFromShops(shops, batches, {
      sellTo: overrides.value.sellTo ?? oracleCfg.value?.sell_to ?? 'best',
      haircutPct: overrides.value.haircutPct ?? oracleCfg.value?.haircut_pct ?? 5,
      itemTypes: overrides.value.itemTypes ?? oracleCfg.value?.item_types ?? [],
      minMargin: overrides.value.minMargin ?? oracleCfg.value?.min_margin ?? 0,
      maxCost: overrides.value.maxCost ?? oracleCfg.value?.max_cost ?? 0,
    });
    const have = new Set(preps.map((p) => p.country));
    return { preps, missing: planCodes.value.filter((c) => !have.has(c)) };
  }

  /** 排程配置；`waitMin` 给了就按「这一趟」的出发窗收窄（不跟随全局等待模式） */
  function basePlanCfg(waitMin?: number): PlanCfg {
    return {
      now: planStart.value,
      cash: null,
      capacity: cfg.value.capacity,
      extraSlots: cfg.value.extraSlots,
      extraType: cfg.value.extraType,
      endTime: Math.max(planStart.value, now.value) + planHours() * 3600_000,
      waitMode: waitMin === undefined ? (overrides.value.waitMode ?? 'profit') : 'profit',
      maxWaitMs: (waitMin === undefined
        ? Math.min(480, Math.max(0, overrides.value.maxWait ?? 30))
        : Math.min(480, Math.max(0, waitMin))) * 60_000,
      minHit: Math.min(99, Math.max(0, overrides.value.landingTarget ?? oracleCfg.value?.landing_target ?? 75)) / 100,
      doseClearAt: (overrides.value.drugPriority && drugCooldownSecs.value > 0)
        ? now.value + drugCooldownSecs.value * 1000 : null,
      maxDrugWaitMs: (overrides.value.maxDrugWait ?? 30) * 60_000,
      doseGraceMs: (overrides.value.doseGrace ?? 30) * 60_000,
    };
  }

  /** 点「算单趟」：拉一次数据，算出这一趟的全部合格选项（含药品冷却）；大卡片就是排第 1 的那条，结果单独冻着 */
  async function runOneNow(): Promise<void> {
    if (!haveToken.value || oneRunning.value) return;
    oneRunning.value = true;
    oneElapsed.value = 0;
    const startedAt = Date.now();
    const ticker = setInterval(() => { oneElapsed.value = Math.round((Date.now() - startedAt) / 1000); }, 1000);
    try {
      const waitMin = Math.min(480, Math.max(0, overrides.value.oneWait ?? 0));
      const { preps, missing } = await collectPlanInputs();
      const alts = preps.length ? oneOptions(preps, basePlanCfg(waitMin), { sort: oneSort.value, limit: MAX_ONE_POOL }) : [];
      oneResult.value = {
        alts,
        missing,
        note: preps.length
          ? (alts.length ? null : `出发窗 ${waitMin} 分钟内没有一趟能达到落地下限`)
          : (planStage.value || '勾选的国家里没有正利润的货'),
        at: Date.now(),
        waitMin,
        signature: planSignature.value,
      };
    } catch (e) {
      log.warn('排这一趟失败', (e as Error).message);
      oneResult.value = {
        alts: [], missing: planCodes.value.slice(),
        note: e instanceof OracleError ? friendlyOracle(e.code) : (e as Error).message,
        at: Date.now(), waitMin: overrides.value.oneWait ?? 0, signature: planSignature.value,
      };
    } finally {
      clearInterval(ticker);
      oneRunning.value = false;
    }
  }

  /** 规划跨度（小时）：参数弹窗的「排到几小时后」 */
  function planHours(): number {
    return overrides.value.endHours ?? oracleCfg.value?.end_hours ?? 8;
  }

  /** 参与排程的参数指纹：任何一项变了，旧结果就过期 */
  const planSignature = computed<string>(() => JSON.stringify({
    planMode: planMode.value,
    endHours: overrides.value.endHours ?? oracleCfg.value?.end_hours ?? 8,
    capacity: cfg.value.capacity,
    extraSlots: cfg.value.extraSlots,
    extraType: cfg.value.extraType,
    travelType: cfg.value.travelType,
    sellTo: overrides.value.sellTo ?? oracleCfg.value?.sell_to ?? 'best',
    haircutPct: overrides.value.haircutPct ?? oracleCfg.value?.haircut_pct ?? 5,
    minMargin: overrides.value.minMargin ?? oracleCfg.value?.min_margin ?? 0,
    maxCost: overrides.value.maxCost ?? oracleCfg.value?.max_cost ?? 0,
    landingTarget: overrides.value.landingTarget ?? oracleCfg.value?.landing_target ?? 0.75,
    landingFloor: overrides.value.landingFloor ?? oracleCfg.value?.landing_floor ?? 0.25,
    waitMode: overrides.value.waitMode ?? 'profit',
    maxWait: overrides.value.maxWait ?? 30,
    oneWait: overrides.value.oneWait ?? 0,
    dose: [overrides.value.drugPriority ?? false, overrides.value.maxDrugWait ?? 30, overrides.value.doseGrace ?? 30],
    itemTypes: overrides.value.itemTypes ?? oracleCfg.value?.item_types ?? [],
    countries: planCodes.value,
  }));

  const planStale = computed<boolean>(() => (
    !!planResult.value && planResult.value.signature !== planSignature.value
  ));

  /** 展示用的行程：没有结果就是空，绝不在渲染期重算 */
  const plan = computed<{ legs: Leg[]; profit: number; homeAt: number | null; note: string | null }>(() => (
    planResult.value
      ? { legs: planResult.value.legs, profit: planResult.value.profit, homeAt: planResult.value.homeAt, note: planResult.value.note }
      : { legs: [], profit: 0, homeAt: null, note: null }
  ));
  const planCandidates = computed<Candidate[]>(() => planResult.value?.candidates ?? []);
  const planMissing = computed<string[]>(() => planResult.value?.missing ?? []);

  /** 点「算行程」：先把商店/预测补齐，再跑一次规划器，结果冻在这里 */
  async function runPlanNow(): Promise<void> {
    if (!haveToken.value || planRunning.value) return;
    planRunning.value = true;
    planElapsed.value = 0;
    const startedAt = Date.now();
    const ticker = setInterval(() => { planElapsed.value = Math.round((Date.now() - startedAt) / 1000); }, 1000);
    try {
      await ensurePlanBatches(true);
      const shops: Shop[] = [];
      const batches: ForecastBatch[] = [];
      for (const c of planCodes.value) {
        const snap = planShops.value[c]?.shop;
        const b = planBatches.value[c]?.batch;
        if (!snap || !b) continue;
        shops.push(snap);
        batches.push(b);
      }
      if (!batches.length) {
        planResult.value = {
          legs: [], profit: 0, homeAt: null,
          note: planStage.value || '还没有预测数据——点「算行程」会先拉一次商店与预测',
          candidates: [], missing: planCodes.value.slice(), at: Date.now(),
          signature: planSignature.value, hours: 8,
        };
        return;
      }

      const preps = prepareFromShops(shops, batches, {
        sellTo: overrides.value.sellTo ?? oracleCfg.value?.sell_to ?? 'best',
        haircutPct: overrides.value.haircutPct ?? oracleCfg.value?.haircut_pct ?? 5,
        itemTypes: overrides.value.itemTypes ?? oracleCfg.value?.item_types ?? [],
        minMargin: overrides.value.minMargin ?? oracleCfg.value?.min_margin ?? 0,
        maxCost: overrides.value.maxCost ?? oracleCfg.value?.max_cost ?? 0,
      });
      const have = new Set(preps.map((p) => p.country));
      const missing = planCodes.value.filter((c) => !have.has(c));

      const cfgNow: PlanCfg = {
        now: planStart.value,
        cash: null,
        capacity: cfg.value.capacity,
        extraSlots: cfg.value.extraSlots,
        extraType: cfg.value.extraType,
        endTime: Math.max(planStart.value, now.value) + planHours() * 3600_000,
        waitMode: overrides.value.waitMode ?? 'profit',
        maxWaitMs: Math.min(480, Math.max(0, overrides.value.maxWait ?? 30)) * 60_000,
        minHit: Math.min(99, Math.max(0, overrides.value.landingTarget ?? oracleCfg.value?.landing_target ?? 75)) / 100,
        doseClearAt: (overrides.value.drugPriority && drugCooldownSecs.value > 0)
          ? now.value + drugCooldownSecs.value * 1000 : null,
        maxDrugWaitMs: (overrides.value.maxDrugWait ?? 30) * 60_000,
        doseGraceMs: (overrides.value.doseGrace ?? 30) * 60_000,
      };

      const hours = planHours();
      const legs = preps.length ? planDay(preps, cfgNow) : [];
      const t = totals(legs);
      planResult.value = {
        legs,
        profit: t.profit,
        homeAt: t.homeAt,
        note: preps.length
          ? (legs.length ? null : `未来 ${hours} 小时内没有一趟能达到落地下限`)
          : '勾选的国家里没有正利润的货',
        candidates: preps.length ? candidatesAt(preps, cfgNow) : [],
        missing,
        at: Date.now(),
        signature: planSignature.value,
        hours,
      };
    } catch (e) {
      log.warn('排行程失败', (e as Error).message);
      planResult.value = {
        legs: [], profit: 0, homeAt: null,
        note: e instanceof OracleError ? friendlyOracle(e.code) : (e as Error).message,
        candidates: [], missing: planCodes.value.slice(), at: Date.now(),
        signature: planSignature.value, hours: planHours(),
      };
    } finally {
      clearInterval(ticker);
      planRunning.value = false;
    }
  }

  /** 实际参与排行程的国家：用户勾选的；一个没勾 = 全部 */
  const planCodes = computed<string[]>(() => (planCountries.value.length
    ? planCountries.value.filter((c) => countries.value.some((x) => x.code === c))
    : countries.value.map((c) => c.code)));

  /** 逐国拉 /forecasts（单国约 56 KB / 2.6 s）：只拉勾选的国家，命中缓存就复用 */
  async function ensurePlanBatches(force = false): Promise<void> {
    if (!haveToken.value) return;
    const codes = planCodes.value;
    const staleShop = codes.filter((c) => force
      || !planShops.value[c] || Date.now() - planShops.value[c].at > PLAN_SHOP_MS);
    const missing = codes.filter((c) => force
      || !planBatches.value[c] || Date.now() - planBatches.value[c].at > PLAN_BATCH_MS);
    if (!missing.length && !staleShop.length) return;
    const floor = overrides.value.landingFloor ?? oracleCfg.value?.landing_floor ?? 0.25;
    const target = overrides.value.landingTarget ?? oracleCfg.value?.landing_target ?? 0.75;
    const fetchTarget = Math.min(target / 100, FETCH_TARGET);
    const aim = oracleCfg.value?.landing_aim === 'restock' ? '1' : undefined;
    // 先把缺的商店快照补齐：候选池来自 /shop，不补就算不出这批货
    for (let i = 0; i < staleShop.length; i += 1) {
      const code = staleShop[i];
      planStage.value = `读取商店 ${i + 1}/${staleShop.length}（${countryName(code)}）…`;
      try {
        const snap = await Oracle.shop(code);
        planShops.value = { ...planShops.value, [code]: { shop: snap, at: Date.now() } };
      } catch (e) {
        log.warn('商店读取失败 ' + code, (e as Error).message);
      }
    }

    for (let i = 0; i < missing.length; i += 1) {
      const code = missing[i];
      planStage.value = `读取预测 ${i + 1}/${missing.length}（${countryName(code)}）…`;
      try {
        const batch = await Oracle.forecasts(code, { travel: cfg.value.travelType, floor, target: fetchTarget, aim });
        planBatches.value = { ...planBatches.value, [code]: { batch, at: Date.now() } };
      } catch (e) {
        log.warn('预测读取失败 ' + code, (e as Error).message);
      }
    }
    planStage.value = '';
  }

  function countryName(code: string | null): string {
    if (!code) return '—';
    return countries.value.find((c) => c.code === code)?.name || code.toUpperCase();
  }

  function countryFlag(code: string | null): string {
    if (!code) return '🏳️';
    return countries.value.find((c) => c.code === code)?.flag || '🏳️';
  }

  // ── 载入 ──

  async function readLeg(): Promise<TravelLeg | null> {
    try {
      const payload = (await API.raw('user', 'travel')) as Record<string, unknown>;
      if (payload && payload.error) return null;
      const t = (payload?.travel || {}) as Record<string, unknown>;
      const arrival = Number(t.arrival_at);
      const left = Number(t.time_left);
      return {
        destination: t.destination ? String(t.destination) : null,
        method: t.method ? String(t.method) : null,
        arrivalAt: Number.isFinite(arrival) && arrival > 0 ? arrival * 1000 : null,
        timeLeft: Number.isFinite(left) && left > 0 ? left : null,
      };
    } catch (e) {
      log.debug('读旅行状态失败', (e as Error).message);
      return null;
    }
  }

  /** 药品冷却剩余秒数（官方 user/cooldowns；读不到按 0） */
  async function readCooldowns(): Promise<number> {
    try {
      const payload = (await API.raw('user', 'cooldowns')) as Record<string, unknown>;
      const cds = (payload?.cooldowns || payload || {}) as Record<string, unknown>;
      const drug = Number(cds.drug);
      return Number.isFinite(drug) && drug > 0 ? drug : 0;
    } catch {
      return 0;
    }
  }

  async function pickCountry(): Promise<string> {
    const dest = leg.value?.destination;
    if (dest && countries.value.some((c) => c.code === dest)) return dest;
    const saved = country.value || ((await getSetting<string>(COUNTRY_KEY, '')) || '');
    if (saved && countries.value.some((c) => c.code === saved)) return saved;
    const planned = oracleCfg.value?.plan_countries?.[0];
    if (planned && countries.value.some((c) => c.code === planned)) return planned;
    return countries.value[0]?.code || 'mex';
  }

  async function loadShop(target = country.value, force = false, paint = false): Promise<void> {
    const code = target || 'mex';
    const useLand = landMode.value === 'trip' ? (leg.value?.arrivalAt || null) : null;
    const floor = overrides.value.landingFloor ?? oracleCfg.value?.landing_floor ?? 0.25;
    const targetPct = Math.min((overrides.value.landingTarget ?? oracleCfg.value?.landing_target ?? 75) / 100, FETCH_TARGET);
    const aimRestock = oracleCfg.value?.landing_aim === 'restock' ? '1' : '';
    // 快照的键就是这几个参数（落地时刻变了，预测就换了，不能拿旧的顶）
    const key = [code, cfg.value.travelType, useLand ?? '', floor, targetPct, aimRestock].join('|');

    // ① 打开页面先把 10 分钟内那次的结果画出来，别让用户对着空白等闸门（§8）
    if (paint) {
      const hit = await shelfCache.get(key);
      if (hit?.value && Date.now() - hit.ts <= SHELF_PAINT_MS) {
        shop.value = hit.value.shop;
        batch.value = hit.value.batch;
        updatedAt.value = hit.ts;
        forecastsAt.value = hit.ts;
        country.value = code;
      }
    }

    stage.value = '读取商店与预测…';
    try {
      const s = await Oracle.shop(code, force);
      shop.value = { ...s, items: (s.items || []).filter((i) => i.cost > 0) };
      updatedAt.value = Date.now();
      const b = await Oracle.forecasts(code, {
        travel: cfg.value.travelType,
        landAt: useLand,
        floor,
        target: targetPct,
        aim: aimRestock ? '1' : undefined,
      });
      batch.value = b;
      forecastsAt.value = Date.now();
      error.value = null;
      country.value = code;
      await shelfCache.set(key, plain({ shop: shop.value, batch: b }));
    } catch (e) {
      error.value = e instanceof OracleError ? friendlyOracle(e.code) : (e as Error).message;
      throw e;
    } finally {
      stage.value = '';
    }
  }

  async function loadExports(force = false): Promise<void> {
    try {
      exportsRows.value = await Oracle.exports(force);
    } catch (e) {
      log.warn('出口排行读取失败', (e as Error).message);
    }
  }

  async function init(): Promise<void> {
    haveToken.value = await Oracle.haveToken();
    if (!haveToken.value) return;
    loading.value = true;
    try {
      planMode.value = ((await getSetting<string>(PLAN_MODE_KEY, 'now')) === 'state') ? 'state' : 'now';
      const savedSort = String((await getSetting<string>(ONE_SORT_KEY, 'ppm')) || 'ppm') as OneSort;
      oneSort.value = ONE_SORTS.some((x) => x.id === savedSort) ? savedSort : 'ppm';
      planCountries.value = plain((await getSetting<string[]>(PLAN_COUNTRIES_KEY, [])) || []);
      const saved = plain((await getSetting<TravelOverrides>(OVERRIDE_KEY, {})) || {});
      if (Object.keys(saved).length && !Object.keys(overrides.value).length) overrides.value = saved;

      // 官方 lane 与 Oracle lane 互不相干：一起发，闸门各自排队即可，不再一条条串着等
      // （用户 2026-12-04 报「打开好慢」：原来这里 6 个 await 串成一串，光是排队就是 4–6 秒）
      stage.value = '读取站点数据…';
      const [ctry, acc, scfg, lg, cd] = await Promise.all([
        countries.value.length ? countries.value : Oracle.countries(cfg.value.travelType)
          .catch((e) => { log.warn('国家表读取失败', (e as Error).message); return countries.value; }),
        account.value ?? Oracle.me().catch(() => null),
        oracleCfg.value ?? Oracle.settings().catch(() => null),
        readLeg(),
        readCooldowns(),
      ]);
      countries.value = ctry;
      account.value = acc;
      oracleCfg.value = scfg;
      leg.value = lg;
      drugCooldownSecs.value = cd;
      if (!country.value) country.value = await pickCountry();
      // 商店卡先出（有 10 分钟内的快照就先画，网络在后台补），出口排行与计划数据都往后放
      await loadShop(country.value, false, true);
      void loadExports();
      // 计划数据（每国 3–7 KB 商店 + 56 KB 预测）只在点「算行程 / 算这一趟」时拉（D21），
      // 否则 15 秒一轮的 tick 会一直在后台读 7 个国家的商店与预测，界面看起来像"自己一直在加载"

    } catch (e) {
      error.value = e instanceof OracleError ? friendlyOracle(e.code) : (e as Error).message;
    } finally {
      loading.value = false;
      stage.value = '';
    }
    startLoops();
  }

  function startLoops(): void {
    stopLoops();
    timer = setInterval(() => {
      if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return;
      void tick();
    }, SHOP_MS);
    clockTimer = setInterval(() => { now.value = Date.now(); }, 1000);
  }

  function stopLoops(): void {
    if (timer) clearInterval(timer);
    if (clockTimer) clearInterval(clockTimer);
    timer = undefined;
    clockTimer = undefined;
  }

  async function tick(): Promise<void> {
    if (!haveToken.value || refreshing.value) return;
    refreshing.value = true;
    try {
      leg.value = await readLeg();
      drugCooldownSecs.value = await readCooldowns();
      await loadShop(country.value);
      if (Date.now() - lastExports > EXPORTS_MS) { lastExports = Date.now(); await loadExports(); }
    } catch (e) {
      // 旧数据留着（不清 rows/batch），但失败要写进横幅：魔法中途掉了的话，用户得知道
      // 现在屏幕上是几分钟前的数字——横幅自己会补「（以下为已缓存数据）」。
      error.value = e instanceof OracleError ? friendlyOracle(e.code) : (e as Error).message;
    } finally {
      refreshing.value = false;
    }
  }

  async function refresh(force = true): Promise<void> {
    if (!haveToken.value) { await init(); return; }
    refreshing.value = true;
    try {
      countries.value = await Oracle.countries(cfg.value.travelType);
      leg.value = await readLeg();
      drugCooldownSecs.value = await readCooldowns();
      await Promise.all([loadShop(country.value, force), loadExports(force)]);
    } catch { /* keep */ } finally {
      refreshing.value = false;
    }
  }

  async function setCountry(code: string): Promise<void> {
    if (!code || code === country.value) return;
    country.value = code;
    await setSetting(COUNTRY_KEY, code);
    loading.value = true;
    try { await loadShop(code, true); } catch { /* keep */ } finally { loading.value = false; }
  }

  function setSort(key: ShopSort): void { sort.value = key; }

  /** 换「单趟推荐」的排序：只重排已有池子（不联网），大卡片跟着换成新的第 1 条；下次点按钮时按新口径重新取 */
  function setOneSort(key: OneSort): void {
    oneSort.value = key;
    void setSetting(ONE_SORT_KEY, key);
  }

  function setLandMode(mode: LandMode): void {
    landMode.value = mode;
    if (mode === 'custom' && customAt.value === null) customAt.value = Date.now() + 60 * 60_000;
  }

  function setCustomAt(at: number | null): void { customAt.value = at; }

  function setPlanMode(mode: PlanMode): void {
    planMode.value = mode;
    void setSetting(PLAN_MODE_KEY, mode);
  }

  /** 勾选/取消一个国家：只存本地；数据在下次点「算行程」时补拉（不在这里发请求） */
  async function setPlanCountries(codes: string[]): Promise<void> {
    planCountries.value = plain([...new Set(codes)]);
    await setSetting(PLAN_COUNTRIES_KEY, plain(planCountries.value));
  }

  /** 本地覆盖参数（容量/旅行方式/卖价）：只写本地，不碰 Oracle /settings（D13） */
  async function patchOverrides(patch: TravelOverrides): Promise<void> {
    // 只写本地：参数存盘必须秒回，绝不能吊在网络请求后面（外网一慢，保存按钮就一直转）
    overrides.value = plain({ ...overrides.value, ...patch });
    await setSetting(OVERRIDE_KEY, plain(overrides.value));
    // 只刷新「当前在看那一国」的看板数据；计划国家那一套等点按钮再拉
    void (async () => {
      if (patch.travelType) {
        try { countries.value = await Oracle.countries(patch.travelType); } catch { /* keep */ }
      }
      await loadShop(country.value, true).catch(() => {});
    })();
  }

  async function signInToken(token: string): Promise<boolean> {
    await Oracle.setToken(token);
    haveToken.value = await Oracle.haveToken();
    if (haveToken.value) { await mirrorCredentials(); await init(); return true; }
    return false;
  }

  async function signOut(): Promise<void> {
    await Oracle.setToken(null);
    await mirrorCredentials();
    haveToken.value = false;
    account.value = null;
    shop.value = null;
    batch.value = null;
    exportsRows.value = [];
    stopLoops();
  }

  /** 打开 Torn 的 Travel 页（只跳转，不代玩家操作） */
  async function openTravelPage(): Promise<void> {
    const url = 'https://www.torn.com/page.php?sid=travel';
    try {
      if (browser?.tabs?.create) { await browser.tabs.create({ url }); return; }
    } catch { /* 非扩展环境 */ }
    if (typeof window !== 'undefined') window.open(url, '_blank', 'noopener');
  }

  function explainSell(item: Shop['items'][number]): { sell: number | null; margin: number | null; units: number } {
    return { sell: unitSell(cfg.value, item), margin: marginPerItem(cfg.value, item), units: capacityFor(cfg.value, item) };
  }

  return {
    haveToken, account, countries, shop, batch, exportsRows, leg,
    country, sort, landMode, customAt, planMode, planCountries, planCodes, planBatches, planShops, planStage,
    drugCooldownSecs, planStart, planLead,
    loading, refreshing, error, stage, now, updatedAt, forecastsAt,
    oracleCfg, overrides, cfg, countryMeta, flightMinutes, landAt, rows, ranks, groupedRanks,
    nextCountry, shopAge, stale, plan, planResult, planRunning, planElapsed, planStale, planPreps, roundTripMs,
    planCandidates, planMissing, planHours, runPlanNow,
    oneResult, oneRunning, oneElapsed, oneStale, oneSort, oneAlts, oneHero, oneSorts: ONE_SORTS, runOneNow, setOneSort,
    countryName, countryFlag, init, refresh, setCountry, setSort, setLandMode, setCustomAt, setPlanMode,
    setPlanCountries, ensurePlanBatches,
    patchOverrides, signInToken, signOut, openTravelPage, explainSell, startLoops, stopLoops,
  };
});
