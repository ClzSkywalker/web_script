// 经营数据页状态与动作（采集/导入/范围；展示推导走 lib/modules/finance 纯函数，在视图层 computed）
import { defineStore } from 'pinia';
import { ref } from 'vue';
import { DB } from '../core/db';
import { maybeAutoBackup } from '../core/backup/io';
import { collectFinance, type CollectResult } from '../finance/collect';
import { importBingwa, type BingwaImportResult } from '../finance/bingwa';
import type { FinanceRecord, RangeKey } from '../modules/finance';
import { toast } from '../../components/toast';

export const useFinanceStore = defineStore('finance', () => {
  const records = ref<FinanceRecord[]>([]);
  const loading = ref(false);
  const collecting = ref(false);
  const range = ref<RangeKey>('30');
  /** 采集状态提示（横幅；自动补采被闸门拦截时静默不留痕） */
  const collectNotice = ref<string | null>(null);
  let lastAutoCollect = 0;

  async function load() {
    await DB.init();
    const all = await DB.getAll<FinanceRecord>('finance_daily');
    records.value = all.filter((r) => r && r.date);
  }

  /** 页面打开：加载本地数据 + 静默尝试补采（A 通道；闸门决定是否落库） */
  async function init() {
    loading.value = true;
    try {
      await load();
      // 自动补采 5 分钟节流：反复进出页面不发重复请求（手动「立即采集」不受限）
      if (Date.now() - lastAutoCollect > 5 * 60_000) {
        lastAutoCollect = Date.now();
        await tryCollect(false);
      }
    } finally {
      loading.value = false;
    }
  }

  /**
   * 采集一次。manual=true（按钮）→ 所有结果 toast；manual=false（自动）→ 仅采集成功时提示。
   * collectNotice 只在手动路径写横幅（自动路径不产生 UI 噪音）。
   */
  async function tryCollect(manual: boolean): Promise<CollectResult | null> {
    collecting.value = true;
    try {
      const r = await collectFinance();
      if (r.status === 'collected') {
        await load();
        collectNotice.value = null;
        toast(r.message, 'success');
        // 数据落库 → 顺带备份检查（24h 节流，静默；内部判水位线，无变化零写入；失败不影响采集）
        void maybeAutoBackup('collect');
      } else if (manual) {
        collectNotice.value = r.message;
        toast(r.message, r.status === 'exists' ? 'info' : 'warning', 4500);
      } else {
        collectNotice.value = null;
      }
      return r;
    } finally {
      collecting.value = false;
    }
  }

  async function importBingwaHistory(text: string, overwrite = false): Promise<BingwaImportResult> {
    const r = await importBingwa(text, overwrite);
    await load();
    return r;
  }

  /** 顶栏刷新按钮（App.vue onRefresh 转发）：重读本地 + 尝试补采 */
  async function refresh() {
    await load();
    await tryCollect(false);
  }

  return { records, loading, collecting, range, collectNotice, init, tryCollect, importBingwaHistory, refresh };
});
