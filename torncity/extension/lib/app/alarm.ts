// 提醒闹钟应用层：业务设置存取、后台扫描（航班落地 / CD 完成 / 资源回满）并排提醒、试听、测试预演、启动对账。
// 为什么在 app 层：扫描要读官方 API + 飞花域的 ETA 解析 + 公共闹钟模块（app → 域/公共层 的合法方向）。
// 扫描一次合并多个 selection（travel,cooldowns,bars），请求预算仍是 1 次/分钟，不随业务数翻倍。
import { API } from '../core/api';
import { chromeApi } from '../core/chrome';
import { DB, getSetting, setSetting } from '../core/db';
import { logger } from '../core/log';
import {
  cancelAlarm, fireAlarm, getRecord, playRing, pruneRecords, removeRecord, scheduleAlarm,
  testAlarmRecord, TEST_ALARM_ID, readyAction, upsertRecord, clampVolume, clampLeadSeconds, clampAutoStopSec,
  MAX_USER_RING_BYTES, DEFAULT_RING_FILE, DEFAULT_VOLUME,
  buildLiveSnapshot,
  type AlarmAction, type AlarmSound, type AlarmLiveSnapshot, type AlarmLiveBar,
} from '../core/alarm';
import { parseTravelEta } from '../travel';

const log = logger('alarm');

/** 后台扫描闹钟名（1 分钟一跳）。值沿用旧名 'travel-scan'：改名会让存量用户的 chrome.alarms 闹钟残留；现在它管全部提醒扫描 */
export const ALARM_SCAN_ALARM = 'travel-scan';
/** 各业务 id（注册表/通知 id 共用；命名空间:业务键） */
export const TRAVEL_ALARM_ID = 'travel:arrive';
export const DRUG_ALARM_ID = 'drug:ready';
export const MEDICAL_ALARM_ID = 'medical:ready';
export const BOOSTER_ALARM_ID = 'booster:ready';
export const ENERGY_ALARM_ID = 'energy:full';
export const NERVE_ALARM_ID = 'nerve:full';
const ALL_ALARM_IDS = [TRAVEL_ALARM_ID, DRUG_ALARM_ID, MEDICAL_ALARM_ID, BOOSTER_ALARM_ID, ENERGY_ALARM_ID, NERVE_ALARM_ID];
const K_SETTINGS = 'alarm.settings';
/** 铃声引用前缀：'user:<名>' 指向 IndexedDB rings 表的用户上传铃声 */
const USER_RING_PREFIX = 'user:';

export interface AlarmSettings {
  /** 航班落地提醒 */
  travelEnabled: boolean;
  /** 提前量（秒；只作用于航班落地，CD/资源满类到点即响） */
  leadSeconds: number;
  /** 是否响铃 */
  soundEnabled: boolean;
  /** 自动停止（秒；0 = 只能手动停） */
  autoStopSec: number;
  /** 药品 / 医疗 / 增强剂冷却完成提醒 */
  drugEnabled: boolean;
  medicalEnabled: boolean;
  boosterEnabled: boolean;
  /** 能量 / 神经回满提醒 */
  energyEnabled: boolean;
  nerveEnabled: boolean;
  /** 全局铃声：内置相对路径（'audio/…'）或用户上传（'user:<名>'，IndexedDB rings 表） */
  ringFile: string;
  /** 铃声音量 0–1 */
  volume: number;
  /** 航班落地单独铃声；空串 = 跟随全局（落地与 CD 想区分声音时用） */
  travelRingFile: string;
}

export const DEFAULT_ALARM_SETTINGS: AlarmSettings = {
  travelEnabled: true,
  leadSeconds: 30,
  soundEnabled: true,
  autoStopSec: 60,
  drugEnabled: true,
  medicalEnabled: true,
  boosterEnabled: true,
  energyEnabled: true,
  nerveEnabled: true,
  ringFile: DEFAULT_RING_FILE,
  volume: DEFAULT_VOLUME,
  travelRingFile: '',
};

const num = (v: unknown): number => {
  const n = Number(v);
  return Number.isFinite(n) ? n : 0;
};

export async function getAlarmSettings(): Promise<AlarmSettings> {
  await DB.init();
  const saved = (await getSetting<Partial<AlarmSettings>>(K_SETTINGS, {})) || {};
  return {
    travelEnabled: saved.travelEnabled !== false,
    leadSeconds: clampLeadSeconds(saved.leadSeconds),
    soundEnabled: saved.soundEnabled !== false,
    autoStopSec: clampAutoStopSec(saved.autoStopSec),
    drugEnabled: saved.drugEnabled !== false,
    medicalEnabled: saved.medicalEnabled !== false,
    boosterEnabled: saved.boosterEnabled !== false,
    energyEnabled: saved.energyEnabled !== false,
    nerveEnabled: saved.nerveEnabled !== false,
    // 读侧也过 normalizeRingRef：alarm.settings 进 configSync sync 域，导入他人配置包可写入任意串（最坏是铃声失效）
    ringFile: normalizeRingRef(saved.ringFile, DEFAULT_RING_FILE),
    volume: clampVolume(saved.volume),
    travelRingFile: normalizeRingRef(saved.travelRingFile, ''),
  };
}

export async function saveAlarmSettings(patch: Partial<AlarmSettings>): Promise<AlarmSettings> {
  const current = await getAlarmSettings();
  const merged = { ...current, ...patch };
  const clean: AlarmSettings = {
    travelEnabled: !!merged.travelEnabled,
    leadSeconds: clampLeadSeconds(merged.leadSeconds),
    soundEnabled: !!merged.soundEnabled,
    autoStopSec: clampAutoStopSec(merged.autoStopSec),
    drugEnabled: !!merged.drugEnabled,
    medicalEnabled: !!merged.medicalEnabled,
    boosterEnabled: !!merged.boosterEnabled,
    energyEnabled: !!merged.energyEnabled,
    nerveEnabled: !!merged.nerveEnabled,
    ringFile: normalizeRingRef(merged.ringFile, DEFAULT_RING_FILE),
    volume: clampVolume(merged.volume),
    travelRingFile: normalizeRingRef(merged.travelRingFile, ''),
  };
  await DB.init();
  await setSetting(K_SETTINGS, clean);
  return clean;
}

// ── 后台扫描实时快照（alarm.live）：SW 每轮扫描落一份到 chrome.storage.local。
//  弹出窗打开时先吃它秒上屏（overview 状态卡 / 飞花站位条），驻留期间经 storage.onChanged 跟着扫描自动刷新——
//  「后台自动更新数据」由此成立：后台 60s 一扫本来就在跑，此前结果只进闹钟注册表、弹出窗看不见。

export const ALARM_LIVE_KEY = 'alarm.live';

export async function readAlarmLive(): Promise<AlarmLiveSnapshot | null> {
  try {
    const got = await chromeApi()?.storage?.local?.get(ALARM_LIVE_KEY);
    const v = got?.[ALARM_LIVE_KEY] as AlarmLiveSnapshot | undefined;
    return v && typeof v.fetchedAt === 'number' ? v : null;
  } catch {
    return null;
  }
}

async function writeAlarmLive(snapshot: AlarmLiveSnapshot): Promise<void> {
  await chromeApi()?.storage?.local?.set({ [ALARM_LIVE_KEY]: snapshot });
}

/** 弹出窗打开时请后台立刻扫一次（刷新实时快照；走既有开关与限速闸，提醒全关 / 无 key 时后台自行 no-op）。失败静默。 */
export async function triggerAlarmScanNow(): Promise<void> {
  try {
    await chromeApi()?.runtime?.sendMessage({ type: 'alarm:scan-now' });
  } catch { /* SW 未就绪等：静默，下个 60s tick 自愈 */ }
}

/** 按设置同步「后台扫描闹钟」：任一提醒开启则建（并立刻扫一次）+ 清掉未启用业务的旧闹钟；全部关闭则清扫描与全部业务闹钟 */
export async function configureAlarmScan(): Promise<boolean> {
  const s = await getAlarmSettings();
  const alarms = chromeApi()?.alarms;
  if (!alarms) return false;
  const anyOn = s.travelEnabled || s.drugEnabled || s.medicalEnabled || s.boosterEnabled || s.energyEnabled || s.nerveEnabled;
  if (anyOn) {
    await alarms.create(ALARM_SCAN_ALARM, { periodInMinutes: 1 });
    for (const id of disabledIds(s)) await cancelAlarm(id);
    void scanAlarms();
    return true;
  }
  await alarms.clear(ALARM_SCAN_ALARM);
  for (const id of ALL_ALARM_IDS) await cancelAlarm(id);
  return false;
}

function disabledIds(s: AlarmSettings): string[] {
  const off: string[] = [];
  if (!s.travelEnabled) off.push(TRAVEL_ALARM_ID);
  if (!s.drugEnabled) off.push(DRUG_ALARM_ID);
  if (!s.medicalEnabled) off.push(MEDICAL_ALARM_ID);
  if (!s.boosterEnabled) off.push(BOOSTER_ALARM_ID);
  if (!s.energyEnabled) off.push(ENERGY_ALARM_ID);
  if (!s.nerveEnabled) off.push(NERVE_ALARM_ID);
  return off;
}

// ── 各业务的通知文案与点击去向（只读 + 本地提示；点通知打开页面由用户自己操作） ──

interface ReadySpec { title: string; message: string; onClick: AlarmAction; }

const ITEM_URL = 'https://www.torn.com/item.php';
const READY_SPECS: Record<string, ReadySpec> = {
  [DRUG_ALARM_ID]: { title: '💊 药品冷却已好', message: '药品 CD 结束，可以吃药了', onClick: { url: ITEM_URL } },
  [MEDICAL_ALARM_ID]: { title: '🩹 医疗冷却已好', message: '医疗 CD 结束，可以治疗了', onClick: { url: ITEM_URL } },
  [BOOSTER_ALARM_ID]: { title: '💪 增强剂冷却已好', message: '增强剂 CD 结束', onClick: { url: ITEM_URL } },
  [ENERGY_ALARM_ID]: { title: '⚡ 能量已回满', message: '能量满了，可以去健身房了', onClick: { url: 'https://www.torn.com/gym.php' } },
  [NERVE_ALARM_ID]: { title: '🧠 神经已回满', message: '神经满了', onClick: { url: 'https://www.torn.com/crimes.php' } },
};

/** 单飞：60s 周期 tick / alarm:scan-now（每次开弹窗）/ configureAlarmScan 的立即扫描会并发；
 *  并发会让 registry 的读-改-写丢更新（丢 firedAt → 重复响；丢 travel 记录 → 重排）。重入方等正在跑的那一轮。 */
let scanInflight: Promise<void> | null = null;

/** 扫描一次：按开关拼 selections（一次请求），分发到航班落地 / CD 完成 / 资源回满三个处理器 */
export function scanAlarms(): Promise<void> {
  if (scanInflight) return scanInflight;
  scanInflight = doScanAlarms().finally(() => { scanInflight = null; });
  return scanInflight;
}

async function doScanAlarms(): Promise<void> {
  const s = await getAlarmSettings();
  const parts: string[] = [];
  if (s.travelEnabled) parts.push('travel');
  if (s.drugEnabled || s.medicalEnabled || s.boosterEnabled) parts.push('cooldowns');
  if (s.energyEnabled || s.nerveEnabled) parts.push('bars');
  if (!parts.length) return;
  let payload: Record<string, unknown>;
  try {
    payload = await API.raw('user', parts.join(','));
  } catch (e) {
    // 无 key / 限速 / 网络：静默（下个 60s tick 自愈），debug 级不打扰
    log.debug('读取提醒数据失败（可能无 key / 限速 / 网络）', (e as Error).message);
    return;
  }
  if (payload?.error) return;
  const serverTimeSec = Number(payload.server_time) || undefined;
  const serverMs = serverTimeSec ? serverTimeSec * 1000 : Date.now();
  const travelRaw = (payload.travel ?? null) as Record<string, unknown> | null;
  const eta = s.travelEnabled ? parseTravelEta(travelRaw, { serverTimeSec, now: Date.now() }) : null;
  if (s.travelEnabled) await handleTravel(eta, travelRaw, s);
  const cds = (payload.cooldowns ?? null) as Record<string, unknown> | null;
  if (s.drugEnabled) await scheduleReadyLike(DRUG_ALARM_ID, num(cds?.drug), serverMs, s);
  if (s.medicalEnabled) await scheduleReadyLike(MEDICAL_ALARM_ID, num(cds?.medical), serverMs, s);
  if (s.boosterEnabled) await scheduleReadyLike(BOOSTER_ALARM_ID, num(cds?.booster), serverMs, s);
  if (s.energyEnabled) await scheduleReadyLike(ENERGY_ALARM_ID, barFullIn(payload.energy), serverMs, s);
  if (s.nerveEnabled) await scheduleReadyLike(NERVE_ALARM_ID, barFullIn(payload.nerve), serverMs, s);
  // 实时快照：本轮扫到的域写新值、没扫的保留上一份（§12.6）。请求就是扫描这一条合并 selection，无额外预算
  try {
    const barOf = (v: unknown): AlarmLiveBar => {
      const b = (v ?? null) as Record<string, unknown> | null;
      return { cur: num(b?.current), max: num(b?.maximum), fullSec: num(b?.fulltime) };
    };
    await writeAlarmLive(buildLiveSnapshot({
      prev: await readAlarmLive(),
      now: Date.now(),
      serverTimeSec: serverTimeSec ?? 0,
      travel: s.travelEnabled
        ? {
            destination: eta?.destination ?? null,
            method: travelRaw?.method ? String(travelRaw.method) : null,
            arrivalAt: eta?.flying && eta.arrivalMs ? eta.arrivalMs : null,
            timeLeft: eta?.timeLeftSec ?? null,
          }
        : undefined,
      cds: (s.drugEnabled || s.medicalEnabled || s.boosterEnabled)
        ? { medical: num(cds?.medical), drug: num(cds?.drug), booster: num(cds?.booster) }
        : undefined,
      bars: (s.energyEnabled || s.nerveEnabled)
        ? { energy: barOf(payload.energy), nerve: barOf(payload.nerve), happy: barOf(payload.happy) }
        : undefined,
    }));
  } catch (e) {
    log.debug('实时快照写入失败', (e as Error).message);
  }
}

/** bars 的距满秒数：fulltime（官方剩余秒，overview 已实测口径）；current 已达 maximum 视为已满（传 0） */
function barFullIn(bar: unknown): number {
  const b = (bar ?? null) as Record<string, unknown> | null;
  if (!b) return 0;
  const full = num(b.fulltime);
  if (full > 0 && num(b.current) < num(b.maximum)) return full;
  return 0;
}

async function handleTravel(eta: ReturnType<typeof parseTravelEta> | null, travel: Record<string, unknown> | null, s: AlarmSettings): Promise<void> {
  if (eta && eta.flying && eta.arrivalMs) {
    const dest = eta.destination ?? '目的地';
    await scheduleAlarm({
      id: TRAVEL_ALARM_ID,
      fireAt: eta.arrivalMs,
      leadSeconds: s.leadSeconds,
      title: `✈ 即将落地 · ${dest}`,
      message: `${s.leadSeconds} 秒后落地（${dest}），准备一下`,
      sound: { enabled: s.soundEnabled, loop: true, autoStopSec: s.autoStopSec, volume: s.volume, file: s.travelRingFile || s.ringFile },
      onClick: { popup: '#/travel' },
      showStopButton: true,
    });
  } else {
    await cancelAlarm(TRAVEL_ALARM_ID);
  }
}

/** CD / 资源满类统一处理：fullInSec = 距就绪秒数（≤0 = 已就绪）。fireAt 用 server_time 锚定（与 overview 同口径）。
 *  去重走 readyAction 状态机：同轮已排/已响不动（fireAt 漂移在容忍内不清 firedAt）；就绪未响立即响；漂移大/新轮重排。 */
async function scheduleReadyLike(id: string, fullInSec: number, serverMs: number, s: AlarmSettings): Promise<void> {
  const spec = READY_SPECS[id];
  if (!spec) return;
  const readyNow = !(fullInSec > 0);
  const newFireAt = readyNow ? serverMs : serverMs + fullInSec * 1000;
  const sound: AlarmSound = { enabled: s.soundEnabled, loop: true, autoStopSec: s.autoStopSec, volume: s.volume, file: s.ringFile };
  const existing = await getRecord(id);
  const action = readyAction(existing, newFireAt, readyNow);
  if (action === 'skip') return;
  if (action === 'seed') {
    // 首次观测到已就绪（无基线，如刚开启提醒时 CD 已好 / 能量已满）：写「本轮已响过」记录防立刻响，不调用 fireAlarm
    await upsertRecord({
      id, fireAt: serverMs, leadSeconds: 0, triggerAt: serverMs, createdAt: serverMs,
      title: spec.title, message: spec.message, sound, onClick: spec.onClick, showStopButton: true,
      firedAt: serverMs,
    });
    return;
  }
  if (action === 'fire-now') {
    await upsertRecord({
      id, fireAt: serverMs, leadSeconds: 0, triggerAt: serverMs, createdAt: serverMs,
      title: spec.title, message: spec.message, sound, onClick: spec.onClick, showStopButton: true,
    });
    await fireAlarm(id);
    // 保留 fired 记录防下个 tick 重复响；prune 30 分钟清，状态翻转（新一轮）时重排覆盖
    return;
  }
  await scheduleAlarm({
    id, fireAt: newFireAt, leadSeconds: 0,
    title: spec.title, message: spec.message, sound, onClick: spec.onClick, showStopButton: true,
  });
}

/** 试听铃声（短响，最多 5 秒） */
export async function testAlarmRing(): Promise<boolean> {
  const s = await getAlarmSettings();
  return playRing({ enabled: true, loop: true, autoStopSec: s.autoStopSec > 0 ? Math.min(s.autoStopSec, 5) : 5, volume: s.volume, file: s.ringFile });
}

/** 完整效果预演（必须在 SW 上下文执行，经 alarm:preview 消息路由）：借生产触发路径 fireAlarm
 *  真实走一遍「循环铃声 + 系统通知 + 停止按钮」，点击/按钮路由全部生效；不建 chrome.alarms、
 *  registry 临时行触发后即清。fired = fireAlarm 已处理（铃声/通知的系统层表现由用户肉眼确认）。 */
export async function fireTestAlarm(): Promise<{ fired: boolean }> {
  const s = await getAlarmSettings();
  const record = testAlarmRecord({ soundEnabled: s.soundEnabled, autoStopSec: s.autoStopSec, now: Date.now(), file: s.ringFile, volume: s.volume });
  await upsertRecord(record);
  try {
    await fireAlarm(TEST_ALARM_ID);
    const after = await getRecord(TEST_ALARM_ID);
    return { fired: after?.firedAt != null };
  } finally {
    await removeRecord(TEST_ALARM_ID);
  }
}

/** 启动对账：清陈旧清单行 + 清未启用业务的残留闹钟（设置改过但 configure 没跑到的兜底）；全部关闭时清扫描闹钟 */
export async function reconcileAlarmRegistry(): Promise<void> {
  try { await pruneRecords(Date.now()); } catch (e) { log.warn('清理闹钟清单失败', e); }
  try {
    const s = await getAlarmSettings();
    for (const id of disabledIds(s)) await cancelAlarm(id);
    const anyOn = s.travelEnabled || s.drugEnabled || s.medicalEnabled || s.boosterEnabled || s.energyEnabled || s.nerveEnabled;
    if (!anyOn) await chromeApi()?.alarms?.clear(ALARM_SCAN_ALARM);
  } catch (e) { log.warn('对账未启用业务失败', e); }
}

// ── 用户上传铃声库（IndexedDB rings 表，v16；不进备份域 / 配置同步——音频体积大且属装饰性数据，换设备需重新上传） ──

export interface UserRing { name: string; addedAt: number; }

export async function listUserRings(): Promise<UserRing[]> {
  await DB.init();
  const rows = await DB.getAll<{ name: string; addedAt: number }>('rings');
  return rows.map((r) => ({ name: r.name, addedAt: r.addedAt })).sort((a, b) => b.addedAt - a.addedAt);
}

/** 上传铃声：3MB 以内音频，键 = 文件名（同名覆盖）。返回错误文案，null = 成功 */
export async function saveUserRing(file: File): Promise<string | null> {
  if (!file.size || file.size > MAX_USER_RING_BYTES) {
    return `文件需为 3MB 以内的音频（当前 ${(file.size / 1024 / 1024).toFixed(1)}MB）`;
  }
  // accept="audio/*" 仅是文件选择器提示：这里按 MIME 兜底（部分系统拿不到 type 时放行，体积上限仍在）
  if (file.type && !file.type.startsWith('audio/')) {
    return `仅支持音频文件（当前类型：${file.type}）`;
  }
  await DB.init();
  await DB.put('rings', { name: file.name, blob: file, addedAt: Date.now() });
  return null;
}

export async function deleteUserRing(name: string): Promise<void> {
  await DB.init();
  await DB.remove('rings', name);
}

/** 业务铃声引用：'user:<名>' 原样透传（playRing 读库）；内置路径校验存在性交给 playRing */
export function normalizeRingRef(value: unknown, dflt: string): string {
  const v = typeof value === 'string' ? value.trim() : '';
  if (!v) return dflt;
  if (v.startsWith(USER_RING_PREFIX)) return v;
  if (v.startsWith('audio/')) return v;
  return dflt;
}
