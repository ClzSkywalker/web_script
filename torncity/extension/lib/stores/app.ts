// 应用级共享状态（顶栏）：key 徽标 / API 用量 / 公司行 / 更新时间
// 旧版由 app.js + employees.updateHeader + settings.setKeyBadge 三处分别写 DOM——统一收敛到此 store
import { defineStore } from 'pinia';
import { ref } from 'vue';
import { API } from '../core/api';

export const useAppStore = defineStore('app', () => {
  /** null = 启动中未确认 */
  const keyConfigured = ref<boolean | null>(null);
  const apiUsage = ref(0);
  /** 顶栏公司行（如 "Pierce Heavens Drill 6★ · 18/18 人"），employees 页加载后写入 */
  const companyLine = ref<string | null>(null);
  const updatedAt = ref<string | null>(null);
  /** 官方 API 限速退避（全局横幅：所有页面共用同一条提示） */
  const rateWait = ref<{ sec: number; retry: number; max: number } | null>(null);
  /** 本地数据库（IndexedDB）启动失败原因；null = 正常。
   *  2026-12-12：Edge 升级到 159 后该扩展的 IDB 打不开，启动只 console.error、界面零提示，
   *  设置页四个凭据框里只剩 chrome.storage.local 那半边的 API Key，看着像「配置全丢了」。
   *  数据层死了必须说出来：读写全部抛错、采集与备份都在白做。 */
  const dbError = ref<string | null>(null);
  let rateTimer: ReturnType<typeof setTimeout> | undefined;

  let usagePending = false;
  /** 读共享窗口（含后台上下文用掉的配额），避免顶栏只显示本上下文的镜像而看起来卡住 */
  async function refreshUsage() {
    if (usagePending) return;
    usagePending = true;
    try { apiUsage.value = await API.usageShared(); } finally { usagePending = false; }
  }

  /** 挂载 code 5 退避提示（全局只挂一次；此前只有员工页挂，其他页遇到退避只能干等） */
  function hookRateLimit() {
    if (API.onRateLimit) return;
    API.onRateLimit = (sec, retry, max) => {
      rateWait.value = { sec, retry, max };
      clearTimeout(rateTimer);
      rateTimer = setTimeout(() => { rateWait.value = null; }, sec * 1000 + 1500);
    };
  }

  /** key 徽标（设置页校验/清除、启动检查共用）；null = 启动中 */
  function setKeyBadge(ok: boolean | null) { keyConfigured.value = ok; }

  /** 本地数据库状态：启动时 DB.init() 失败、或用户点「重试连接」成功后清空 */
  function setDbError(msg: string | null) { dbError.value = msg; }

  return { keyConfigured, apiUsage, companyLine, updatedAt, rateWait, dbError, refreshUsage, hookRateLimit, setKeyBadge, setDbError };
});
