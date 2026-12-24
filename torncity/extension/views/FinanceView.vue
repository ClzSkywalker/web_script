<template>
  <div class="page">
    <!-- 骨架（首载） -->
    <div v-if="f.loading" class="page-section card">
      <div class="panel-title">经营数据</div>
      <div class="dim" style="margin:4px 0 10px">⏳ 加载本地记录与补采…</div>
      <div v-for="i in 6" :key="i" class="skel"><span style="width:88%"></span></div>
    </div>

    <template v-else>
      <!-- 工具条：范围选择 + 采集/导入/导出（需求 §6.1） -->
      <div class="page-section">
        <div class="toolbar">
          <button v-for="opt in RANGE_OPTS" :key="opt.key" class="btn" :class="{ 'btn-pri': f.range === opt.key }"
            :title="opt.tip" @click="f.range = opt.key">{{ opt.label }}</button>
          <span class="dim">{{ sampleLine }}</span>
          <div class="spacer"></div>
          <button class="btn" :disabled="f.collecting" title="按日报闸门采集最新结算日（每日至多一条，先到先得）"
            @click="f.tryCollect(true)">⤓ 立即采集</button>
          <button class="btn" @click="importOpen = true">⬆ 导入冰蛙历史</button>
          <button class="btn" :disabled="!rangeRows.length" @click="onExport">导出 CSV</button>
        </div>
        <div v-if="f.collectNotice" class="banner warn" style="margin-top:8px">{{ f.collectNotice }}</div>
      </div>

      <!-- 空态（需求 §6.4） -->
      <div v-if="!allRows.length" class="page-section card" style="text-align:center;padding:2.5rem 1rem">
        <div style="font-size:15px;color:#fff;margin-bottom:6px">还没有经营数据</div>
        <div class="dim" style="max-width:520px;margin:0 auto 12px">
          扩展会每天在公司日报结算后（约 18:03 TCT）自动记录当日收支；次日白天打开本页也会自动补采。
          也可以现在从冰蛙宝鉴导入最近 31 天历史，立即开始看趋势。
        </div>
        <button class="btn btn-pri" @click="importOpen = true">导入冰蛙历史</button>
      </div>

      <template v-else-if="rangeRows.length">
        <div class="page-section"><FinanceSummary :rows="rangeRows" /></div>
        <div class="page-section"><FinanceChart :rows="rangeRows" /></div>

        <!-- 明细表（11 列）：填满视口剩余高度（布局契约 .page-primary） -->
        <div class="page-section page-primary">
          <FinanceTable :rows="pagedRows" :sort-key="sort.key" :sort-dir="sort.dir" @sort="toggleSort" />
        </div>
        <div class="page-footer">
          <Pager v-if="pages > 1" v-model:page="page" :pages="pages" :total="rangeRows.length" />
          <div class="dim" style="font-size:11px;margin-top:6px">
            口径与冰蛙宝鉴一致：利润 = 收入−工资−广告费−成本 · 总效率 = 全员总效能合计 · 产量 = 今日库存+今日销量−昨日库存（无昨日记录=销量） ·
            单价 = 当日成交均价 · 成本 = Σ(销量×单位成本)（矿业自产为 0） · 表头 ? 悬停看完整口径 · 点击表头排序 ·
            行悬停显示记录来源与时间
          </div>
        </div>
      </template>

      <!-- 范围内无数据（如「当月/上个月」早于启用时间） -->
      <div v-else class="page-section card dim" style="text-align:center;padding:2rem 1rem">
        该时间范围内没有记录（数据自 {{ allRows[0].date }} 起）——切换到「全部」查看已有数据。
      </div>

      <ImportBingwaModal v-model:open="importOpen" />
    </template>
  </div>
</template>

<script setup lang="ts">
// 经营数据页（#/finance，需求 docs/经营数据/需求文档.md §6）：
// 范围条（7/30/当月/上月/全部）→ 汇总区 → 收益曲线 → 11 列明细表；打开页面自动补采（store 节流）。
import { computed, onMounted, ref, watch } from 'vue';
import Pager from '../components/Pager.vue';
import FinanceSummary from './finance/FinanceSummary.vue';
import FinanceChart from './finance/FinanceChart.vue';
import FinanceTable from './finance/FinanceTable.vue';
import ImportBingwaModal from './finance/ImportBingwaModal.vue';
import { useFinanceStore } from '../lib/stores/finance';
import { useTriSort } from '../lib/ui/triSort';
import { exportCSV } from '../lib/utils/csv';
import { buildRows, filterRows, type FinanceRow, type RangeKey } from '../lib/finance';

const f = useFinanceStore();

onMounted(() => { void f.init(); });

// ── 数据推导（纯函数） ──
const allRows = computed<FinanceRow[]>(() => buildRows(f.records));
const rangeRows = computed<FinanceRow[]>(() => filterRows(allRows.value, f.range));
const descRows = computed<FinanceRow[]>(() => [...rangeRows.value].reverse()); // 默认日期倒序（最新在上，§6.3）

const RANGE_OPTS: { key: RangeKey; label: string; tip: string }[] = [
  { key: '7', label: '最近7天', tip: '以最新记录日为终点向前 7 个自然日' },
  { key: '30', label: '最近30天', tip: '以最新记录日为终点向前 30 个自然日' },
  { key: 'this_month', label: '当月', tip: '本月 1 号 00:00（UTC）至今，与 Torn 日对齐' },
  { key: 'month', label: '上个月', tip: '上个 UTC 自然月（与 Torn 日对齐）' },
  { key: 'all', label: '全部', tip: '本地全部记录' },
];

const sampleLine = computed(() => {
  if (!allRows.value.length) return '';
  const first = allRows.value[0].date, last = allRows.value[allRows.value.length - 1].date;
  return `数据自 ${first} 起 · 最新 ${last} · 样本 ${allRows.value.length} 天`;
});

// ── 排序（升→降→默认；默认日期倒序；三态切换收敛在 useTriSort） ──
const { sort, toggleSort } = useTriSort();

const sortedRows = computed<FinanceRow[]>(() => {
  if (!sort.dir || !sort.key) return descRows.value;
  const key = sort.key as keyof FinanceRow;
  const asc = sort.dir === 1;
  return [...rangeRows.value].sort((a, b) => {
    const va = a[key] as number | string, vb = b[key] as number | string;
    const cmp = typeof va === 'string' ? String(va).localeCompare(String(vb)) : Number(va) - Number(vb);
    return asc ? cmp : -cmp;
  });
});

// ── 分页（>25 行启用，§6.3） ──
const page = ref(1);
watch(() => f.range, () => { page.value = 1; });
const pages = computed(() => Math.max(1, Math.ceil(sortedRows.value.length / 25)));
watch(pages, (p) => { if (page.value > p) page.value = p; });
const pagedRows = computed(() => sortedRows.value.slice((page.value - 1) * 25, page.value * 25));

// ── CSV 导出（当前范围、当前显示顺序，UTF-8 BOM，§6.3） ──
function onExport() {
  const headers = ['日期', '收入', '工资', '广告费', '利润', '总效率', '产量', '销量', '库存', '单价', '成本'];
  const rows = sortedRows.value.map((r) => [
    r.date, r.income, r.wages, r.ad, r.profit, r.effectiveness, r.produced, r.sold, r.stock, r.price, r.cost,
  ]);
  exportCSV(headers, rows, `torn-finance-${f.range}.csv`);
}

// ── 导入弹窗 ──
const importOpen = ref(false);
</script>
