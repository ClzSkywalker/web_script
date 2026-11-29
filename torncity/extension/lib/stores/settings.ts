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
import { storageGetFFKey, storageSetFFKey } from '../faction-war/ffKey';
import { checkFFKey, type FfKeyInfo } from '../faction-war/ffscouter';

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
  // —— FF Scouter Key（帮派战目标看板 · 阅兵数据源） ——
  const ffKeyInput = ref('');
  const ffHasCustomKey = ref(false);        // 已保存过独立 FF key（否则运行时回退主 key）
  const ffInfo = ref<FfKeyInfo | null>(null);
  const ffValidating = ref(false);

  /** 进入设置页的初始化：key 徽标 / 已存 key 明文回显 / 阈值回填 / 已配置 key 的静默校验 */
  async function init() {
    const app = useAppStore();
    const key = await API.getKey();
    if (key) keyInput.value = key;                      // 明文回显已存主 key（密钥全部明文展示，便于核对；清空改填即换 key）
    app.setKeyBadge(!!key);
    xanRed.value = (await getSetting<number>('xanRed')) ?? CONFIG.XAN_RED_DEFAULT;
    xanYellow.value = (await getSetting<number>('xanYellow')) ?? CONFIG.XAN_YELLOW_DEFAULT;
    const ffKey = await storageGetFFKey();
    if (ffKey) ffKeyInput.value = ffKey;                // 独立 FF key 同样明文回显；清空输入框再保存 = 回退主 key（语义不变）
    ffHasCustomKey.value = !!ffKey;
    if (key) await validateKey(false);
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
      if (save) await API.setKey(key);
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

  /** FF Scouter key：保存并校验（空输入 = 清除独立 key，回退主 key） */
  async function validateFFKey(): Promise<boolean> {
    const typed = ffKeyInput.value.trim();
    ffValidating.value = true;
    try {
      if (!typed) {
        await storageSetFFKey(null);
        ffHasCustomKey.value = false;
        ffInfo.value = null;
        toast('已清除独立 FF key（阅兵将使用主 key）', 'info');
        return true;
      }
      const r = await checkFFKey(typed);
      if (!r.ok) {
        ffInfo.value = null;
        toast('FF key 校验失败：' + r.error, 'error', 6000);
        return false;
      }
      await storageSetFFKey(typed);
      ffHasCustomKey.value = true;
      ffInfo.value = r.info;
      toast(r.info.isRegistered ? 'FF key 已保存：该 key 已注册到 ffscouter' : 'FF key 已保存，但该 key 未注册（先用它到 ffscouter.com 注册）', r.info.isRegistered ? 'success' : 'warning', 6000);
      return r.info.isRegistered;
    } finally {
      ffValidating.value = false;
    }
  }

  /** 清除全部本地数据（IndexedDB 各 store + 本机 API key / FF key） */
  async function wipe() {
    const { DB } = await import('../core/db');
    const app = useAppStore();
    await DB.clearAll();
    await API.setKey(null);
    await storageSetFFKey(null);
    keyInfo.value = null;
    keyInput.value = '';
    ffKeyInput.value = '';
    ffHasCustomKey.value = false;
    ffInfo.value = null;
    app.setKeyBadge(false);
    app.companyLine = null;
    app.updatedAt = null;
    toast('本地数据已清除', 'success');
  }

  return {
    keyInfo, validating, keyInput, xanRed, xanYellow,
    ffKeyInput, ffHasCustomKey, ffInfo, ffValidating,
    init, validateKey, saveXan, validateFFKey, wipe,
  };
});
