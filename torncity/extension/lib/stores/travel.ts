// 飞花页状态（docs/飞花/需求文档.md §4/§5）：数据编排 + 本地覆盖参数 + 单趟推荐
//
// 数据分工（D2）：官方 API 提供旅行状态/冷却；Torn Oracle 提供商店库存、补货窗口、落地概率、出口排行。
// 设置分工（D13）：Oracle /settings 只读当默认值，本地只做覆盖、绝不写回。
// 刷新节奏（§8）：商店 15 s、预测 30 s（api 层缓存）、出口排行 60 s；页面不可见时不轮询。
// 候选池取数（逐国 /shop + /forecasts）在应用层 lib/app/travel.ts——store 只留展示态与冻结结果。
import { defineStore } from 'pinia';
import { computed, ref } from 'vue';
import {
  Oracle, TRIP_SORTS, MAX_TRIP_OPTIONS, MAX_TRIP_POOL, rankCandidates, roundTripMs, shopRows, tripOptions,
  exportRows, groupByCountry, STALE_SHELF_MS, friendlyOracle, OracleError, parseTravelEta,
  type Country, type ExportComputed, type ExportRow, type ForecastBatch, type PoolItem, type PoolOpts,
  type Shop, type ShopRow, type ShopSort, type TravelConfig, type TripCfg, type TripOption, type TripSort,
} from '../travel';
import { browser } from '#imports';
import { API } from '../core/api';
import { defineCache } from '../core/cache';
import { CACHE_POLICIES } from '../core/cachePolicies';
import { getSetting, setSetting } from '../core/db';
import { logger } from '../core/log';
import { mirrorCredentials } from '../app/credentialsBackup';
import { buildPool, ensurePool, type PoolState } from '../app/travel';
import { readAlarmLive } from '../app/alarm';

const log = logger('travel');

/** 商店 + 预测快照（一对，缺预测就算不出利润）：开门先画它，网络在后台补 */
interface ShelfSnapshot { shop: Shop; batch: ForecastBatch }
const shelfCache = defineCache<ShelfSnapshot>('travel:shelf', CACHE_POLICIES['travel:shelf']);

const SHOP_MS = 15_000;
const EXPORTS_MS = 60_000;
const OVERRIDE_KEY = 'travel.overrides';
const COUNTRY_KEY = 'travel.country';
/** 存储键沿用旧名：改名 = 用户勾选的国家丢失（功能上早已不是「排行程」） */
const POOL_COUNTRIES_KEY = 'travel.planCountries';
const TRIP_SORT_KEY = 'travel.oneSort';
/** 快照最长能顶多久上屏：超过 10 分钟宁可显示"读取中"，也不拿旧库存冒充现价（§8） */
const SHELF_PAINT_MS = 10 * 60_000;

export type LandMode = 'trip' | 'now' | 'custom';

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

  // 后台扫描实时快照先上屏（alarm.live，SW 每 60s 刷）：打开飞花页立即知道「在飞 + 落地倒计时 + 药品 CD」，
  // 不用等 init 的网络往返。只认未来落地时刻（快照过期 = 已落地 → 不填走 init 正常路径）；init 的实时结果随后覆盖
  void (async () => {
    try {
      const snap = await readAlarmLive();
      const t = snap?.travel;
      if (t?.arrivalAt && t.arrivalAt > Date.now() && !leg.value) {
        leg.value = { destination: t.destination, method: t.method, arrivalAt: t.arrivalAt, timeLeft: t.timeLeft };
      }
      if (!drugCooldownSecs.value && snap?.cds?.drug) {
        drugCooldownSecs.value = Math.max(0, snap.cds.drug - Math.floor((Date.now() - snap.fetchedAt) / 1000));
      }
    } catch { /* 非扩展环境 / 读失败：走 init 正常路径 */ }
  })();

  // ── 界面 ──
  const country = ref<string>('');
  const sort = ref<ShopSort>('margin');
  const landMode = ref<LandMode>('trip');
  const customAt = ref<number | null>(null);
  /** 参与推荐的国家（空 = 全部）；用户可以把不想飞的国家剔掉 */
  const poolCountries = ref<string[]>([]);
  const poolBatches = ref<PoolState['batches']>({});
  /** 推荐用的各国商店快照：候选池 = 每国在售全量物品（不是 /exports 的合同表） */
  const poolShops = ref<PoolState['shops']>({});
  const poolStage = ref('');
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

  /** 出口排行置顶的国家：只在「真的在飞」时有意义（下一站卡已删，不再拿排行第一名冒充） */
  const flyingTo = computed<string | null>(() => {
    const dest = leg.value?.destination;
    return dest && countries.value.some((c) => c.code === dest) ? dest : null;
  });

  const groupedRanks = computed(() => groupByCountry(ranks.value, flyingTo.value));

  const shopAge = computed(() => (shop.value?.observed_at ? now.value - Date.parse(shop.value.observed_at) : null));
  const stale = computed(() => shopAge.value !== null && shopAge.value > STALE_SHELF_MS);

  /** 参与推荐的国家代码：空 = 全部（与界面上的 chips 一致） */
  const poolCodes = computed<string[]>(() => (
    poolCountries.value.length ? poolCountries.value : countries.value.map((c) => c.code)
  ));

  /** 单趟推荐用的配置：只含真正影响「这一趟」的参数 */
  function tripCfg(waitMin: number): TripCfg {
    return {
      now: now.value,
      capacity: cfg.value.capacity,
      extraSlots: cfg.value.extraSlots,
      extraType: cfg.value.extraType,
      maxWaitMs: Math.min(480, Math.max(0, waitMin)) * 60_000,
      deadlineMs: now.value + tripHours() * 3600_000,
      minHit: Math.min(99, Math.max(0, overrides.value.landingTarget ?? oracleCfg.value?.landing_target ?? 75)) / 100,
      doseClearAt: (overrides.value.drugPriority && drugCooldownSecs.value > 0)
        ? now.value + drugCooldownSecs.value * 1000 : null,
      maxDrugWaitMs: (overrides.value.maxDrugWait ?? 30) * 60_000,
      doseGraceMs: (overrides.value.doseGrace ?? 30) * 60_000,
      cash: null,
    };
  }

  /** 只看多少小时内能回城：参数弹窗的「只看 N 小时内能回城的趟」 */
  function tripHours(): number {
    return overrides.value.endHours ?? oracleCfg.value?.end_hours ?? 8;
  }

  /** 影响推荐结果的参数指纹：任何一项变了，旧结果就标「参数已改」 */
  const poolSignature = computed<string>(() => JSON.stringify({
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
    oneWait: overrides.value.oneWait ?? 0,
    dose: [overrides.value.drugPriority ?? false, overrides.value.maxDrugWait ?? 30, overrides.value.doseGrace ?? 30],
    itemTypes: overrides.value.itemTypes ?? oracleCfg.value?.item_types ?? [],
    aim: oracleCfg.value?.landing_aim ?? '',
    countries: poolCodes.value,
  }));

  // ── 单趟推荐：只在用户点「算单趟」时算一次，不跟着时钟实时重算（D21/D22） ──
  interface TripResultStored {
    /** 合格选项池（按算的那一刻的排序口径取前 MAX_TRIP_POOL 条）：大卡片和列表都从这里出 */
    options: TripOption[];
    /** 该口径下一件都没有的国家（不含读取失败的） */
    missing: string[];
    /** 这次读取失败的国家（Oracle 报错/断网），与「没有正利润的货」分开显示 */
    failed: string[];
    note: string | null;
    at: number;
    waitMin: number;
    signature: string;
  }
  const tripResult = ref<TripResultStored | null>(null);
  const tripRunning = ref(false);
  /** 计算已跑了多久（秒）：按钮上显示，免得"转圈不知道在等什么" */
  const tripElapsed = ref(0);
  /** 排序口径（D28）：默认每分钟收益；切换只在前端重排那份池子，不重新联网 */
  const tripSort = ref<TripSort>('ppm');
  /** 列表 = 池子按当前排序切前十：换排序真的会换出别的货，不是把同一批 10 条换个顺序 */
  const tripAlts = computed<TripOption[]>(() => (
    rankCandidates(tripResult.value?.options ?? [], tripSort.value).slice(0, MAX_TRIP_OPTIONS)
  ));
  /** 大卡片 = 列表第 1 条：同一个池子、同一个排序口径。曾经另有一条「先比利润」的推荐线，默认口径下
   *  大卡片和列表第 1 行各说各话（D30）——推荐不再有第二种算法 */
  const tripHero = computed<TripOption | null>(() => tripAlts.value[0] ?? null);
  const tripStale = computed<boolean>(() => (
    !!tripResult.value && tripResult.value.signature !== poolSignature.value
  ));

  /** 候选池的取数参数（卖价口径与筛选一起下发给应用层） */
  function poolOpts(): PoolOpts {
    return {
      sellTo: overrides.value.sellTo ?? oracleCfg.value?.sell_to ?? 'best',
      haircutPct: overrides.value.haircutPct ?? oracleCfg.value?.haircut_pct ?? 5,
      itemTypes: overrides.value.itemTypes ?? oracleCfg.value?.item_types ?? [],
      minMargin: overrides.value.minMargin ?? oracleCfg.value?.min_margin ?? 0,
      maxCost: overrides.value.maxCost ?? oracleCfg.value?.max_cost ?? 0,
    };
  }

  /** 拉齐参与国家的商店 + 预测（应用层），再组装成候选池；缺的国家 / 读取失败的国家分开点名 */
  async function loadPool(force: boolean): Promise<{
    items: PoolItem[]; missing: string[]; failed: string[]; error: string | null;
  }> {
    if (!haveToken.value) return { items: [], missing: [], failed: [], error: null };
    const floor = overrides.value.landingFloor ?? oracleCfg.value?.landing_floor ?? 0.25;
    const target = (overrides.value.landingTarget ?? oracleCfg.value?.landing_target ?? 75) / 100;
    const state: PoolState = { shops: poolShops.value, batches: poolBatches.value };
    const next = await ensurePool(state, {
      codes: poolCodes.value,
      travelType: cfg.value.travelType,
      floor,
      target,
      aim: oracleCfg.value?.landing_aim === 'restock' ? '1' : undefined,
      force,
      onStage: (text) => { poolStage.value = text; },
      countryName,
    });
    poolShops.value = next.shops;
    poolBatches.value = next.batches;
    const pool = buildPool({ shops: next.shops, batches: next.batches }, poolCodes.value, poolOpts());
    return { ...pool, failed: next.failed, error: next.error };
  }

  /** 点「算单趟」：拉一次数据，算出这一趟的全部合格选项（含药品冷却）；大卡片就是排第 1 的那条 */
  async function runTrip(): Promise<void> {
    if (!haveToken.value || tripRunning.value) return;
    tripRunning.value = true;
    tripElapsed.value = 0;
    const startedAt = Date.now();
    const ticker = setInterval(() => { tripElapsed.value = Math.round((Date.now() - startedAt) / 1000); }, 1000);
    try {
      const waitMin = Math.min(480, Math.max(0, overrides.value.oneWait ?? 0));
      // force=false：60 秒内的快照直接复用（参数变了由 poolSig 判过期），
      // 免得每点一次都重拉 11 国 ≈ 22 次请求 / 600 KB
      const { items, missing, failed, error } = await loadPool(false);
      const options = items.length ? tripOptions(items, tripCfg(waitMin), { sort: tripSort.value, limit: MAX_TRIP_POOL }) : [];
      const failedSet = new Set(failed);
      const codes = poolCodes.value;
      let note: string | null = null;
      if (!items.length) {
        if (failed.length && failed.length >= codes.length) {
          note = `Torn Oracle 读取失败：${error || '未知错误'}`;
        } else if (failed.length) {
          note = `没有可推荐的货：${failed.map(countryName).join('、')} 读取失败（${error || '未知错误'}）`;
        } else {
          note = '勾选的国家里没有正利润的货';
        }
      } else if (!options.length) {
        note = `出发窗 ${waitMin} 分钟内没有一趟符合条件（落地下限 / 回城窗口 / 药品冷却）`;
      }
      tripResult.value = {
        options,
        missing: missing.filter((c) => !failedSet.has(c)),
        failed,
        note,
        at: Date.now(),
        waitMin,
        signature: poolSignature.value,
      };
    } catch (e) {
      log.warn('排这一趟失败', (e as Error).message);
      tripResult.value = {
        options: [], missing: [], failed: poolCodes.value.slice(),
        note: e instanceof OracleError ? friendlyOracle(e.code) : (e as Error).message,
        at: Date.now(), waitMin: Math.min(480, Math.max(0, overrides.value.oneWait ?? 0)),
        signature: poolSignature.value,
      };
    } finally {
      clearInterval(ticker);
      tripRunning.value = false;
    }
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
      // 落地时刻统一走 parseTravelEta：v1 无 arrival_at，timestamp 才是落地时刻；只认未来时刻，防不在飞时上次的旧值透传
      const eta = parseTravelEta(t);
      return {
        destination: eta.destination,
        method: t.method ? String(t.method) : null,
        arrivalAt: eta.arrivalMs != null && eta.arrivalMs > Date.now() ? eta.arrivalMs : null,
        timeLeft: eta.timeLeftSec,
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
    const targetPct = Math.min((overrides.value.landingTarget ?? oracleCfg.value?.landing_target ?? 75) / 100, 0.25);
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
      const savedSort = String((await getSetting<string>(TRIP_SORT_KEY, 'ppm')) || 'ppm') as TripSort;
      tripSort.value = TRIP_SORTS.some((x) => x.id === savedSort) ? savedSort : 'ppm';
      poolCountries.value = plain((await getSetting<string[]>(POOL_COUNTRIES_KEY, [])) || []);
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
      // 商店卡先出（有 10 分钟内的快照就先画，网络在后台补），出口排行与推荐数据都往后放
      await loadShop(country.value, false, true);
      void loadExports();
      // 候选池（每国 3–7 KB 商店 + 56 KB 预测）只在点「算单趟」时拉（D21/D23），
      // 否则 15 秒一轮的 tick 会一直在后台读十几个国家的商店与预测，界面看起来像"自己一直在加载"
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
  function setTripSort(key: TripSort): void {
    tripSort.value = key;
    void setSetting(TRIP_SORT_KEY, key);
  }

  function setLandMode(mode: LandMode): void {
    landMode.value = mode;
    if (mode === 'custom' && customAt.value === null) customAt.value = Date.now() + 60 * 60_000;
  }

  function setCustomAt(at: number | null): void { customAt.value = at; }

  /** 勾选/取消一个参与推荐的国家：只存本地；数据在下次点「算单趟」时补拉（不在这里发请求） */
  async function setPoolCountries(codes: string[]): Promise<void> {
    poolCountries.value = plain([...new Set(codes)]);
    await setSetting(POOL_COUNTRIES_KEY, plain(poolCountries.value));
  }

  /** 本地覆盖参数（容量/旅行方式/卖价）：只写本地，不碰 Oracle /settings（D13） */
  async function patchOverrides(patch: TravelOverrides): Promise<void> {
    // 只写本地：参数存盘必须秒回，绝不能吊在网络请求后面（外网一慢，保存按钮就一直转）
    overrides.value = plain({ ...overrides.value, ...patch });
    await setSetting(OVERRIDE_KEY, plain(overrides.value));
    // 只刷新「当前在看那一国」的看板数据；候选池等点按钮再拉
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

  return {
    haveToken, account, countries, shop, batch, exportsRows, leg,
    country, sort, landMode, customAt, poolCountries, poolCodes, poolBatches, poolShops, poolStage,
    drugCooldownSecs,
    loading, refreshing, error, stage, now, updatedAt, forecastsAt,
    oracleCfg, overrides, cfg, countryMeta, flightMinutes, landAt, rows, ranks, groupedRanks,
    flyingTo, shopAge, stale, roundTripMs, tripHours,
    tripResult, tripRunning, tripElapsed, tripStale, tripSort, tripAlts, tripHero, tripSorts: TRIP_SORTS,
    runTrip, setTripSort,
    countryName, countryFlag, init, refresh, setCountry, setSort, setLandMode, setCustomAt,
    setPoolCountries,
    patchOverrides, signInToken, signOut, openTravelPage, startLoops, stopLoops,
  };
});
