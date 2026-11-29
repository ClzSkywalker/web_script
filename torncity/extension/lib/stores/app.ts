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

  function refreshUsage() { apiUsage.value = API.usage(); }

  /** key 徽标（设置页校验/清除、启动检查共用）；null = 启动中 */
  function setKeyBadge(ok: boolean | null) { keyConfigured.value = ok; }

  return { keyConfigured, apiUsage, companyLine, updatedAt, refreshUsage, setKeyBadge };
});
