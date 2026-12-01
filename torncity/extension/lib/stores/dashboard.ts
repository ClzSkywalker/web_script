// 仪表盘页状态（轻量：只拉公司数据（公共缓存 24h），不触发员工页的岗位/快照/Xan 链路）
// 库存/周收益等衍生数据由视图层经纯函数从 finance store 与本 store 组合计算。
import { ref } from 'vue';
import { defineStore } from 'pinia';
import { logger } from '../core/log';
import { cachedCompanyData, type CompanyData } from '../employees';

const log = logger('dashboard');

export const useDashboardStore = defineStore('dashboard', () => {
  const company = ref<CompanyData | null>(null);
  const loading = ref(false);
  const error = ref<Error | null>(null);

  /** 页面打开：公共缓存 24h 内零请求（需求 §4.1）；首次/过期时 1 次请求 */
  async function init() {
    if (company.value || loading.value) return;
    await fetchCompany(false);
  }

  /** 顶栏刷新转发：强刷绕过缓存（+1 请求，用户显式操作） */
  async function refresh() {
    await fetchCompany(true);
  }

  async function fetchCompany(force: boolean) {
    loading.value = true;
    error.value = null;
    try {
      company.value = await cachedCompanyData(force);
    } catch (e) {
      error.value = e as Error;
      log.warn('仪表盘公司数据加载失败:', (e as Error).message);
    } finally {
      loading.value = false;
    }
  }

  return { company, loading, error, init, refresh };
});
