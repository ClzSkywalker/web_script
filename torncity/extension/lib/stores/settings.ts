// 设置页状态与动作（旧 js/pages/settings.js 的 store 化）
// 行为等价，一处有意修复：旧版静默校验（init 时输入框为空）会误弹「请输入 API key」警告 toast——
// 新版静默路径改用已存 key 校验，且成功时不 toast（免每次进设置页都弹）。
import { defineStore } from 'pinia';
import { ref } from 'vue';
import { API } from '../core/api';
import { getSetting, setSetting } from '../core/db';
import { CONFIG } from '../core/config';
import { toast } from '../../components/toast';
import { useAppStore } from './app';
import { storageGetFFKey, storageSetFFKey, checkFFKey, ensureFfPermission, type FfKeyInfo } from '../faction-war';
import { checkLogAccess } from '../economy/collect';
import { DM_BRIDGE_KEY, isDmBridgeEnabled } from '../torn-site/chatClient';
import { Oracle, ensureOraclePermission, friendlyOracle, type OracleError } from '../travel';
import { validateW3bKey, w3bKeyStore } from '../deals';
import { mirrorCredentials } from '../app/credentialsBackup';
import {
  DEFAULT_DISPLAY_TZ, DISPLAY_TZ_KEY, isValidTimeZone, resetDisplayTimezone, setDisplayTimezone,
} from '../utils/timezone';

/** key 权限级别（官方 key/info 的 access_level）：1 Public Only / 2 Minimal / 3 Limited / 4 Full */
export const ACCESS_LEVEL = { FULL: 4 } as const;
export const ACCESS_LEVEL_NAME: Record<number, string> = { 1: 'Public Only', 2: 'Minimal Access', 3: 'Limited Access', 4: 'Full Access' };

export interface KeyInfo {
  user_id?: number;
  access_level?: number;
  name?: string;
}

export const useSettingsStore = defineStore('settings', () => {
  const keyInfo = ref<KeyInfo | null>(null);
  const validating = ref(false);
  const keyInput = ref('');
  const xanRed = ref<number>(CONFIG.XAN_RED_DEFAULT);
  const xanYellow = ref<number>(CONFIG.XAN_YELLOW_DEFAULT);
  /** 界面时间展示时区（IANA 名）。只影响展示，不影响归属日 / 日窗口 */
  const displayTz = ref<string>(DEFAULT_DISPLAY_TZ);
  // —— FF Scouter Key（帮派战目标看板 · 阅兵数据源） ——
  const ffKeyInput = ref('');
  const ffHasCustomKey = ref(false);        // 已保存过独立 FF key（否则运行时回退主 key）
  const ffInfo = ref<FfKeyInfo | null>(null);
  const ffValidating = ref(false);
  // —— 经济收益：日志权限自检（user → log 需 Full Access；与主 key 同一把） ——
  const logAccess = ref<{ ok: boolean; text: string } | null>(null);
  const logChecking = ref(false);
  // —— 原生私聊调起（React fiber 直调，默认关闭；见 chatClient.ts 的合规说明） ——
  const dmBridge = ref(false);
  // —— 飞花 · Torn Oracle token（可选第三方只读数据源；只存本机，不进备份） ——
  const oracleTokenInput = ref('');
  const oracleHasToken = ref(false);
  const oracleInfo = ref<{ torn_name: string | null; premium: boolean; discord_linked: boolean } | null>(null);
  const oracleValidating = ref(false);
  // —— weav3r API key（扫货数据源，可选提速项；需求 docs/weav3r/需求文档-扫货.md F1/D2/D3） ——
  const w3bKeyInput = ref('');
  const w3bHasCustomKey = ref(false);
  const w3bValidating = ref(false);
  /** 本次初始化里读失败的项（字段名 + 原因）：界面据此说「读取失败」，不要用空框冒充「没配置」 */
  const loadErrors = ref<{ field: string; message: string }[]>([]);

  /** 进入设置页的初始化：key 徽标 / 已存 key 明文回显 / 阈值回填 / 已配置 key 的静默校验
   *
   *  2026-12-12 修复（真实事故）：原先这串读取是**串行 await 且全程无 try/catch**——
   *  第一项 `getSetting('xanRed')` 在 IndexedDB 打不开时抛错，后面的飞花 token / FF key /
   *  weav3r key 就整段不读了，界面只剩 chrome.storage.local 那半边的 API Key，看着像「配置全丢了」。
   *  现在八项并行读、每项各自容错，失败记进 loadErrors（界面显示「读取失败」而不是留空）。 */
  async function init() {
    const app = useAppStore();
    loadErrors.value = [];
    const [key, xanRedSaved, xanYellowSaved, tzSaved, dm, oracleToken, ffKey, w3bKey] = await Promise.all([
      readOr('API key', () => API.getKey(), null),
      readOr('Xan 阈值', () => getSetting<number>('xanRed'), null),
      readOr('Xan 阈值', () => getSetting<number>('xanYellow'), null),
      readOr('展示时区', () => getSetting<string>(DISPLAY_TZ_KEY), null),
      readOr('聊天页签开关', () => isDmBridgeEnabled(), false),
      readOr('飞花 token', () => Oracle.getToken(), null),
      readOr('FF key', () => storageGetFFKey(), null),
      readOr('weav3r key', () => w3bKeyStore.get(), null),
    ]);
    if (key) keyInput.value = key;                      // 回显已存主 key（输入框默认掩码，点「显示」才可见；清空改填即换 key）
    app.setKeyBadge(!!key);
    xanRed.value = xanRedSaved ?? CONFIG.XAN_RED_DEFAULT;
    xanYellow.value = xanYellowSaved ?? CONFIG.XAN_YELLOW_DEFAULT;
    displayTz.value = isValidTimeZone(tzSaved) ? tzSaved : DEFAULT_DISPLAY_TZ;
    setDisplayTimezone(displayTz.value);
    dmBridge.value = dm;
    await initOracle(oracleToken);                      // 独立 FF key 同样回显（掩码显示）；清空输入框再保存 = 回退主 key（语义不变）
    if (ffKey) ffKeyInput.value = ffKey;
    ffHasCustomKey.value = !!ffKey;
    if (w3bKey) w3bKeyInput.value = w3bKey;
    w3bHasCustomKey.value = !!w3bKey;
    if (key) await validateKey(false);
  }

  /** 单项读取：失败只记录、返回兜底值，绝不向上抛——一处失败不能截断其它项的读取 */
  async function readOr<T>(field: string, read: () => Promise<T>, fallback: T): Promise<T> {
    try {
      return await read();
    } catch (e) {
      const message = (e as Error)?.message || String(e);
      // 同一字段多处读取（xanRed / xanYellow）失败时只记一条：界面上重复两行「Xan 阈值」没有信息量
      if (!loadErrors.value.some((x) => x.field === field && x.message === message)) {
        loadErrors.value.push({ field, message });
      }
      return fallback;
    }
  }

  /** 某项是否读取失败（界面据此显示「读取失败」而不是「未配置」）；null = 正常 */
  function failed(field: string): string | null {
    return loadErrors.value.find((e) => e.field === field)?.message ?? null;
  }

  /**
   * 校验并（可选）保存 key。
   * @param save true=保存并校验（输入框优先）；false=静默校验（输入框为空时用已存 key，不 toast 成功）
   * @returns 是否校验通过
   */
  async function validateKey(save: boolean): Promise<boolean> {
    const app = useAppStore();
    const typed = (keyInput.value || '').trim();
    const stored = (await API.getKey()) || '';
    // 明文回显后输入框常态有值：静默判据改为「输入 === 已存 key（含两者皆空）」＝未输入新内容，
    // 成功时不 toast（免每次进设置页都弹）；save 路径空输入仍报「请输入 API key」
    const silent = !save && typed === stored;
    const key = typed || (save ? '' : stored);
    if (!key) {
      if (save) toast('请输入 API key', 'warning');
      return false;
    }
    validating.value = true;
    try {
      // 关键：先校验后入库（silent 路径用的就是已入库 key）
      const info: KeyInfo = await API.keyInfoWith(key);
      // 只认 Full Access（level 4）：Limited 及以下读不到 user → log 等 Full 级 selection，
      // 员工完整效能数据也要 Director + Full 才稳，所以非 Full 的 key 一律不入库
      if (info.access_level !== ACCESS_LEVEL.FULL) {
        keyInfo.value = info;                 // 仍回显级别，供界面显示「不被接受」的原因；已存 key 不受影响
        if (!silent) {
          toast(`该 key 权限为 ${ACCESS_LEVEL_NAME[info.access_level ?? 0] ?? '级别 ' + info.access_level}，必须使用 Full Access key（Torn「偏好 → API」新建时选 Full Access）`, 'error', 7000);
        }
        return false;
      }
      if (save) {
        await API.setKey(key);
        // 凭据随备份走：改了主 key 立刻重镜像，否则这次页面会话里做的备份带走的还是旧 key
        await mirrorCredentials();
      }
      app.setKeyBadge(true);
      // 补充玩家名（仅保存时多花 1 次请求；失败不影响校验结论）
      if (save) {
        try {
          const me = await API.userBasic();
          info.name = me?.name || info.name;
        } catch (_) { /* ignore */ }
      }
      keyInfo.value = info;
      if (!silent) toast(save ? 'key 已保存并通过校验' : 'key 校验通过', 'success');
      return true;
    } catch (e) {
      toast('校验失败：' + (e as Error).message, 'error', 5000);
      if (!save && /无效/.test((e as Error).message)) app.setKeyBadge(false);
      return false;
    } finally {
      validating.value = false;
    }
  }

  async function saveXan() {
    xanRed.value = Number(xanRed.value) || CONFIG.XAN_RED_DEFAULT;
    xanYellow.value = Number(xanYellow.value) || CONFIG.XAN_YELLOW_DEFAULT;
    await setSetting('xanRed', xanRed.value);
    await setSetting('xanYellow', xanYellow.value);
    toast('阈值已保存', 'success');
  }

  /** 展示时区：保存 IANA 时区名；非法名拒绝入库。只改展示，不改归属日 */
  async function saveDisplayTz(zone: unknown): Promise<boolean> {
    const typed = typeof zone === 'string' ? zone.trim() : '';
    if (!isValidTimeZone(typed)) {
      toast('时区无效：请填 IANA 名称，如 Asia/Shanghai、America/New_York、UTC', 'warning', 5000);
      return false;
    }
    await setSetting(DISPLAY_TZ_KEY, typed);
    displayTz.value = typed;
    setDisplayTimezone(typed);
    toast('展示时区已保存（只影响时间显示，不影响日志按 Torn 日归属）', 'success');
    return true;
  }

  /** FF Scouter key：保存并校验（空输入 = 清除独立 key，回退主 key） */
  async function validateFFKey(): Promise<boolean> {
    const typed = ffKeyInput.value.trim();
    ffValidating.value = true;
    try {
      if (!typed) {
        await storageSetFFKey(null);
        await mirrorCredentials();
        ffHasCustomKey.value = false;
        ffInfo.value = null;
        toast('已清除独立 FF key（阅兵将使用主 key）', 'info');
        return true;
      }
      // 校验要把 key 发给 ffscouter 一次：先拿下该域的 optional 权限（仍在该按钮的手势上下文里）
      if (!(await ensureFfPermission())) {
        toast('需要授权 ffscouter.com 才能校验 FF key（授权弹窗被拒绝）', 'warning', 5000);
        return false;
      }
      const r = await checkFFKey(typed);
      if (!r.ok) {
        ffInfo.value = null;
        toast('FF key 校验失败：' + r.error, 'error', 6000);
        return false;
      }
      await storageSetFFKey(typed);
      await mirrorCredentials();
      ffHasCustomKey.value = true;
      ffInfo.value = r.info;
      toast(r.info.isRegistered ? 'FF key 已保存：该 key 已注册到 ffscouter' : 'FF key 已保存，但该 key 未注册（先用它到 ffscouter.com 注册）', r.info.isRegistered ? 'success' : 'warning', 6000);
      return r.info.isRegistered;
    } finally {
      ffValidating.value = false;
    }
  }

  /** weav3r key：保存并校验（空输入 = 清除，回落匿名额度）。未注册的 key 在站点侧无效（401），提示但不阻止保存——
   *  F1 #2：可能用户还没去 weav3r.dev 注册，先存着无妨（额度档位在扫货页状态灯可见） */
  async function saveW3bKey(): Promise<boolean> {
    const typed = w3bKeyInput.value.trim();
    w3bValidating.value = true;
    try {
      if (!typed) {
        await w3bKeyStore.set(null);
        await mirrorCredentials();
        w3bHasCustomKey.value = false;
        toast('已清除 weav3r key（扫货使用匿名额度）', 'info');
        return true;
      }
      const r = await validateW3bKey(typed);
      if (!r.ok) {
        // 401 = 明确无效：按 F1 #2 提示但允许保存（用户可能随后才注册）；
        // 限速 / 网络 / 其它 HTTP 失败不能判定 key 好坏，绝不落库——否则会把拼错的值写进备份/配置包。
        if (r.kind !== 'invalid') {
          toast(`校验未完成（${r.error ?? '未知原因'}），key 未保存；请稍后重试`, 'warning', 7000);
          return false;
        }
        await w3bKeyStore.set(typed);
        await mirrorCredentials();
        w3bHasCustomKey.value = true;
        toast(`key 已保存，但校验未通过：${r.error ?? '未知原因'}（生效档位以扫货页状态灯为准）`, 'warning', 7000);
        return false;
      }
      await w3bKeyStore.set(typed);
      await mirrorCredentials();
      w3bHasCustomKey.value = true;
      toast('weav3r key 已保存并通过校验', 'success');
      return true;
    } finally {
      w3bValidating.value = false;
    }
  }

  /** 原生私聊调起开关（默认关闭；开启即接受 Torn《SCRIPTING ABUSE》相关风险） */
  async function setDmBridge(v: boolean): Promise<void> {
    dmBridge.value = v;
    await setSetting(DM_BRIDGE_KEY, v);
    if (v) toast('已开启原生私聊调起：风险由你承担（说明见设置页）', 'warning', 6000);
    else toast('已关闭原生私聊调起：私聊将改为打开资料页', 'success');
  }

  /** 经济收益：实测当前 key 能否读 /user/log（Limited key 会返回 error 16） */
  async function checkEconomyLog(): Promise<boolean> {
    logChecking.value = true;
    try {
      const r = await checkLogAccess();
      logAccess.value = r.ok
        ? { ok: true, text: '可读日志（示例：' + (r.sample ?? '近期无日志') + '）' }
        : { ok: false, text: r.error ?? '未知错误' };
      if (!r.ok) toast('日志权限校验失败：' + (r.error ?? ''), 'error', 7000);
      return r.ok;
    } finally {
      logChecking.value = false;
    }
  }

  /** 飞花 token：进设置页先看有没有、有就回显明文（用户 2026-12-06 定：填了就展示，不隐藏）并静默验一次（拿名字与 premium 档位）
   *  @param preloaded init() 并行读到的 token；不传则自己读（保持旧调用点的行为） */
  async function initOracle(preloaded?: string | null): Promise<void> {
    const token = preloaded === undefined
      ? await readOr('飞花 token', () => Oracle.getToken(), null)
      : preloaded;
    oracleTokenInput.value = token || '';
    oracleHasToken.value = !!token;
    if (!token) { oracleInfo.value = null; return; }
    await verifyOracle();
  }

  /** 静默验一次 token（一次网络请求）：失败只清状态与提示，不向上抛——它不该拖垮整页初始化 */
  async function verifyOracle(): Promise<void> {
    try {
      const me = await Oracle.me(true);
      oracleInfo.value = {
        torn_name: me.torn_name || null, premium: me.premium === true, discord_linked: me.discord_linked === true,
      };
    } catch (e) {
      const err = e as OracleError;
      oracleInfo.value = null;
      if (err.code === 'bad_token') toast('飞花 token 已失效，请重新粘贴', 'warning', 5000);
    }
  }

  /** 保存并校验飞花 token：先申请 torn-oracle 的可选权限，再 /me 验一次，通过才入库 */
  async function saveOracleToken(): Promise<boolean> {
    const typed = oracleTokenInput.value.trim();
    if (!typed) { toast('请粘贴 Torn Oracle token（orc_ 开头）', 'warning'); return false; }
    if (!/^orc_[A-Za-z0-9_-]{20,}$/.test(typed)) {
      toast(/^[A-Za-z0-9]{16}$/.test(typed) ? '这是 Torn API key，不是 Torn Oracle token' : 'token 应以 orc_ 开头', 'warning', 5000);
      return false;
    }
    oracleValidating.value = true;
    try {
      // 授权必须在用户手势的同步段里发出：本函数由按钮点击直接调用，第一个 await 前已进入
      if (!(await ensureOraclePermission())) {
        toast('需要授权 torn-oracle.duckdns.org 才能校验 token（授权弹窗被拒绝）', 'warning', 6000);
        return false;
      }
      await Oracle.setToken(typed);
      const me = await Oracle.me(true);
      oracleHasToken.value = true;
      oracleInfo.value = {
        torn_name: me.torn_name || null, premium: me.premium === true, discord_linked: me.discord_linked === true,
      };
      await mirrorCredentials();
      toast('飞花已连接：' + (me.torn_name || '账号已校验'), 'success');
      return true;
    } catch (e) {
      const err = e as OracleError;
      await Oracle.setToken(null);
      oracleHasToken.value = false;
      oracleInfo.value = null;
      toast('校验失败：' + (err.code ? friendlyOracle(err.code) : err.message), 'error', 6000);
      return false;
    } finally {
      oracleValidating.value = false;
    }
  }

  async function clearOracleToken(): Promise<void> {
    await Oracle.setToken(null);
    await mirrorCredentials();
    oracleHasToken.value = false;
    oracleInfo.value = null;
    oracleTokenInput.value = '';
    toast('已断开飞花账号（随时可以重新粘贴 token）', 'info');
  }

  /** 清除全部本地数据（IndexedDB 各 store + 本机 API key / FF key） */
  async function wipe() {
    const { DB } = await import('../core/db');
    const app = useAppStore();
    await DB.clearAll();
    resetDisplayTimezone();
    displayTz.value = DEFAULT_DISPLAY_TZ;
    await API.setKey(null);
    await storageSetFFKey(null);
    await Oracle.setToken(null);
    await w3bKeyStore.set(null);
    oracleHasToken.value = false;
    oracleInfo.value = null;
    oracleTokenInput.value = '';
    logAccess.value = null;
    keyInfo.value = null;
    keyInput.value = '';
    ffKeyInput.value = '';
    ffHasCustomKey.value = false;
    ffInfo.value = null;
    w3bKeyInput.value = '';
    w3bHasCustomKey.value = false;
    app.setKeyBadge(false);
    app.companyLine = null;
    app.updatedAt = null;
    toast('本地数据已清除', 'success');
  }

  return {
    keyInfo, validating, keyInput, xanRed, xanYellow, displayTz,
    ffKeyInput, ffHasCustomKey, ffInfo, ffValidating,
    logAccess, logChecking, dmBridge,
    oracleTokenInput, oracleHasToken, oracleInfo, oracleValidating,
    w3bKeyInput, w3bHasCustomKey, w3bValidating,
    loadErrors, failed,
    init, validateKey, saveXan, saveDisplayTz, validateFFKey, setDmBridge, checkEconomyLog, wipe,
    initOracle, saveOracleToken, clearOracleToken, saveW3bKey,
  };
});
