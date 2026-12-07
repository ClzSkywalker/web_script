// 训练规划页状态与动作（需求 docs/训练规划/需求文档.md §4/§6；计算推导走 lib/training 纯函数，视图层 computed）
import { defineStore } from 'pinia';
import { ref, watch } from 'vue';
import { CONFIG } from '../core/config';
import { DB, getSetting, setSetting } from '../core/db';
import { getItemPrice, getPointsPrice, XAN_ITEM_ID, type PriceRec } from '../core/prices';
import { toast } from '../../components/toast';
import { onLogUpdated, readRange } from '../loghub';
import {
  ensureDailySnapshot, fetchGymPerkInfo, lastKnownGymId, loadSnapshots,
  aggregateGymDays, gymLogWindowOf,
  type GymDayView, type GymPerkInfo, STAT_KEYS, type StatKey, type TrainingSnapshot, type BonusOverrides,
} from '../training';

const PARAMS_KEY = 'training:params';

/** 可持久化参数（显式「保存参数」整体落 settings；非敏感键，随 settings 备份域走） */
export interface TrainingParams {
  gymId: number | null;                       // null = 自动（API 当前馆 / 上次已知）
  dailyEnergy: number;                        // 计划每日能量
  xans: number;                               // 每日 xan 数
  refill: boolean;                            // 每日 1 次 point refill
  happyOverride: number | null;               // null = 快照当前值
  extraMultPct: number;                       // 额外加成 %（书本/运动鞋等物品类，perks 拿不到）
  bonusOverrides: BonusOverrides;             // 加成来源清单的勾选/幅度覆盖（API 检出的默认勾选）
  utilizationPct: number;                     // 有效训练日占比 %
  customTargets: Partial<Record<StatKey, number>>;
  xanPriceManual: number | null;              // null = 自动（公共价格模块）
  pointPriceManual: number | null;
}

export function defaultParams(): TrainingParams {
  return {
    gymId: null,
    dailyEnergy: CONFIG.TRAINING_DAILY_ENERGY_DEFAULT,
    xans: CONFIG.TRAINING_XANS_DEFAULT,
    refill: true,
    happyOverride: null,
    extraMultPct: 0,
    bonusOverrides: {},
    utilizationPct: 100,
    customTargets: {},
    xanPriceManual: null,
    pointPriceManual: null,
  };
}

export const useTrainingStore = defineStore('training', () => {
  const snapshots = ref<TrainingSnapshot[]>([]);
  const params = ref<TrainingParams>(defaultParams());
  const gymInfo = ref<GymPerkInfo>({ gymId: null, gymName: null, unlockedIds: null, perkMult: { strength: 1, defense: 1, speed: 1, dexterity: 1 }, perkHits: [], perkRaw: null });
  const xanPrice = ref<PriceRec>({ price: null, ts: 0, source: 'cache' });
  const pointPrice = ref<PriceRec>({ price: null, ts: 0, source: 'cache' });
  const loading = ref(false);
  const collecting = ref(false);
  const focus = ref<StatKey>('strength');           // 聚焦属性（切换即时持久化）
  /** 实际锻炼记录：只读本地已采集的官方日志，不触发任何补采 API */
  const gymLogDays = ref<7 | 14 | 30>(7);
  const gymLogView = ref<GymDayView | null>(null);
  const gymLogLoading = ref(false);
  let lastAutoCollect = 0;
  let gymLogSeq = 0;

  async function loadParams() {
    const saved = await getSetting<Partial<TrainingParams>>(PARAMS_KEY);
    params.value = { ...defaultParams(), ...(saved && typeof saved === 'object' ? saved : {}) };
    // 防御：customTargets 只保留四维合法键 + 正数
    const ct: Partial<Record<StatKey, number>> = {};
    for (const k of STAT_KEYS) {
      const v = Number(params.value.customTargets?.[k]);
      if (Number.isFinite(v) && v > 0) ct[k] = v;
    }
    params.value.customTargets = ct;
  }

  async function load() {
    await DB.init();
    snapshots.value = await loadSnapshots();
  }

  /** 近 N 天实际锻炼量：只读 loghub 已落库的日志行；任何模块补采到新日志后自动重算 */
  async function loadGymLogs(): Promise<void> {
    const seq = ++gymLogSeq;
    gymLogLoading.value = true;
    try {
      const { from, to } = gymLogWindowOf(gymLogDays.value);
      const rows = await readRange(from, to);
      if (seq !== gymLogSeq) return;               // 切换天数/重复触发时丢弃旧结果
      gymLogView.value = aggregateGymDays(rows, gymLogDays.value);
    } finally {
      if (seq === gymLogSeq) gymLogLoading.value = false;
    }
  }

  /** 每日闸门快照（自动路径 5 分钟节流；结果 toast 口径与经营数据采集一致） */
  async function tryCollect(manual: boolean): Promise<void> {
    collecting.value = true;
    try {
      const r = await ensureDailySnapshot(false);
      if (r === 'collected') {
        await load();
        toast('今日训练快照已记录', 'success');
        if (manual) void maybeRefreshGymInfo();
      } else if (manual) {
        toast(r === 'exists' ? '今日已有快照（可点「覆盖重拍」更新）' : '快照失败：检查 API key 与网络', r === 'exists' ? 'info' : 'warning', 4500);
      }
    } finally {
      collecting.value = false;
    }
  }

  /** 手动覆盖重拍当日快照 */
  async function recollectToday(): Promise<void> {
    collecting.value = true;
    try {
      const r = await ensureDailySnapshot(true);
      if (r === 'collected') {
        await load();
        void maybeRefreshGymInfo();
        toast('今日快照已覆盖更新', 'success');
      } else {
        toast('覆盖失败：检查 API key 与网络', 'warning', 4500);
      }
    } finally {
      collecting.value = false;
    }
  }

  /** gym/perks 低频信息（store 级 5 分钟节流；快照采集成功后顺带刷新） */
  let gymInfoAt = 0;
  async function maybeRefreshGymInfo(force = false): Promise<void> {
    if (!force && Date.now() - gymInfoAt < 5 * 60_000) return;
    gymInfoAt = Date.now();
    gymInfo.value = await fetchGymPerkInfo();
  }

  /** 价格（自动路径；手填值在视图层优先展示，不落公共缓存） */
  async function loadPrices(): Promise<void> {
    const [x, p] = await Promise.all([getItemPrice(XAN_ITEM_ID), getPointsPrice()]);
    xanPrice.value = x;
    pointPrice.value = p;
  }

  /** 页面打开：参数 → 聚焦属性 → 快照 → 自动采集（节流） → gym/perks → 价格 */
  async function init() {
    loading.value = true;
    try {
      await loadParams();
      const savedFocus = await getSetting<StatKey>('training:focus');
      if (savedFocus && STAT_KEYS.includes(savedFocus)) focus.value = savedFocus;
      await load();
      void loadGymLogs();
      await lastKnownGymId().then((id) => { if (id && !params.value.gymId) gymInfo.value = { ...gymInfo.value, gymId: id }; });
      if (Date.now() - lastAutoCollect > 5 * 60_000) {
        lastAutoCollect = Date.now();
        await tryCollect(false);
      }
      void maybeRefreshGymInfo(true);
      void loadPrices();
    } finally {
      loading.value = false;
    }
  }

  async function saveParams(): Promise<boolean> {
    const p = params.value;
    // 输入防御：负数/NaN 归位默认（与设置页 saveXan 同风格）
    p.dailyEnergy = Number(p.dailyEnergy) > 0 ? Math.floor(Number(p.dailyEnergy)) : CONFIG.TRAINING_DAILY_ENERGY_DEFAULT;
    p.xans = Number.isFinite(Number(p.xans)) ? Math.max(0, Math.min(10, Math.floor(Number(p.xans)))) : CONFIG.TRAINING_XANS_DEFAULT;
    p.extraMultPct = Number(p.extraMultPct) >= 0 ? Number(p.extraMultPct) : 0;
    // bonusOverrides 防御：只保留对象形态的合法覆盖
    if (!p.bonusOverrides || typeof p.bonusOverrides !== 'object') p.bonusOverrides = {};
    p.utilizationPct = Number(p.utilizationPct) > 0 ? Math.min(100, Number(p.utilizationPct)) : 100;
    p.xanPriceManual = Number(p.xanPriceManual) > 0 ? Number(p.xanPriceManual) : null;
    p.pointPriceManual = Number(p.pointPriceManual) > 0 ? Number(p.pointPriceManual) : null;
    if (p.gymId != null && !(Number(p.gymId) > 0)) p.gymId = null;
    await setSetting(PARAMS_KEY, JSON.parse(JSON.stringify(p)));
    toast('训练参数已保存', 'success');
    return true;
  }

  /** 聚焦属性即时持久化（不入参数表单语义） */
  async function setFocus(stat: StatKey): Promise<void> {
    focus.value = stat;
    await setSetting('training:focus', stat);
  }

  /** 顶栏刷新按钮（App.vue onRefresh 转发） */
  async function refresh() {
    await load();
    void loadGymLogs();
    await tryCollect(false);
    void maybeRefreshGymInfo(true);
    void loadPrices();
  }

  // 天数切换即时重算；其他模块（经济页 / 后台闹钟）抓到新日志后此表同步刷新
  watch(gymLogDays, () => { void loadGymLogs(); });
  onLogUpdated(() => { void loadGymLogs(); });

  return {
    snapshots, params, gymInfo, xanPrice, pointPrice, loading, collecting, focus,
    gymLogDays, gymLogView, gymLogLoading,
    init, refresh, saveParams, tryCollect, recollectToday, setFocus, loadPrices, loadGymLogs,
  };
});
