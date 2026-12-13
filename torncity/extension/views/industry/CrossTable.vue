<template>
  <!-- 外层不要再套 .tbl-wrap：ShellTable 自己就渲染 .tbl-wrap，套两层＝两个滚动容器
       （v0.18 走查抓到：外层 max-height 372、内容也是 372，外层永远滚不动，只是多了一圈边框）。
       .ind-scroll 只负责 max-width，让宽表在自己的 wrap 里横滚 -->
  <div class="ind-scroll">
    <ShellTable :shell="shell" @sort="onSort">
      <tr v-for="r in rows" :key="r.typeId" class="clickable" :class="{ mine: r.typeId === myTypeId }"
        :title="`进入 ${r.name} 详情`" @click="emit('open', r.typeId)">
        <td class="sticky-col">{{ r.typeId }} · {{ r.name }}<span v-if="r.nameCN" class="dim"> {{ r.nameCN }}</span></td>
        <td class="num">{{ fmtMoney(r.cost) }}</td>
        <td class="num dim">{{ fmtMoney(r.fullCost) }}</td>
        <td class="num">{{ r.active ?? '—' }}</td>
        <td class="num">{{ r.avgRating != null ? r.avgRating.toFixed(2) : '—' }}</td>
        <td class="num dim">{{ r.tenStar ?? '—' }}</td>
        <td class="num">{{ r.incomeTotal != null ? fmtMoney(r.incomeTotal) : '—' }}</td>
        <td class="num">{{ r.incomeMedian != null ? fmtMoney(r.incomeMedian) : '—' }}</td>
        <td class="num dim">{{ r.payback != null ? `${r.payback.toFixed(1)} 周` : '—' }}</td>
        <td class="num dim">{{ r.fill != null ? `${(r.fill * 100).toFixed(0)}%` : '—' }}</td>
      </tr>
    </ShellTable>
  </div>
</template>

<script setup lang="ts">
import { computed } from 'vue';
import ShellTable from '../../components/ShellTable.vue';
import type { TableCol } from '../../lib/ui/tableShell';
import { tableShell } from '../../lib/ui/tableShell';
import { fmtMoney } from '../../lib/utils/format';
import type { ListViewRow } from '../../lib/stores/industry';

const props = defineProps<{
  rows: ListViewRow[];
  sortKey: string | null;
  sortDir: 0 | 1 | 2;
  myTypeId: number | null;
}>();
const emit = defineEmits<{ sort: [key: string]; open: [typeId: number] }>();

const COLS: TableCol[] = [
  { key: 'name', label: '行业', w: 230, group: 'basic', sticky: true },
  { key: 'cost', label: '启动成本', w: 96, group: 'basic', cls: 'num' },
  { key: 'fullCost', label: '升满 ≈', w: 96, group: 'basic', cls: 'num' },
  { key: 'active', label: '活跃', w: 68, group: 'eff', cls: 'num' },
  { key: 'avgRating', label: '平均★', w: 72, group: 'eff', cls: 'num' },
  { key: 'tenStar', label: '10★', w: 58, group: 'eff', cls: 'num' },
  { key: 'incomeTotal', label: '总周收入', w: 104, group: 'act', cls: 'num' },
  { key: 'incomeMedian', label: '中位周收入', w: 104, group: 'act', cls: 'num' },
  { key: 'payback', label: '回本周数', w: 82, group: 'act', cls: 'num' },
  { key: 'fill', label: '填充率', w: 72, group: 'eff', cls: 'num' },
];

const TIPS: Record<string, string> = {
  cost: '官方启动成本（置办成本主数字），未含运营资金',
  fullCost: '启动成本 × 4.675：规模 250% + Colossal 休息室 + Huge 仓库，不含股票加成',
  active: '当前该行业的活跃公司数',
  avgRating: 'Σ星级 ÷ 活跃公司数，星级每周日结算',
  incomeMedian: '只统计正收入公司的中位数（官方数据里大量空壳公司周收入为 0，计入会把中位压到 $0）',
  payback: '配置升满总价 ÷ 中位周收入（正收入口径）；毛利口径，未扣工资/广告/进货',
  fill: 'Σ在岗人数 ÷ Σ编制上限',
};

const shell = computed(() => tableShell(COLS, { sortKey: props.sortKey ?? '', sortDir: props.sortDir, tips: TIPS }));

function onSort(key: string): void {
  emit('sort', key);
}
</script>
