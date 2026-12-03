<template>
  <ShellTable :shell="shell" @sort="onSort" @body-click="onBodyClick">
    <template v-for="r in sortedRows" :key="r.category">
      <tr class="econ-row" :class="{ open: expanded === r.category }" :data-cat="r.category" title="点击查看该科目的日志明细">
        <td>
          {{ r.label }}
          <span v-if="r.missing" class="badge b-yellow"
            title="官方日志里确认有这笔，但 data 只有工作点数 / 属性，没有金额。要计入这份收入，请在「手动项」里补记月薪。">日志无金额</span>
        </td>
        <td class="num">{{ r.count }}</td>
        <td><span class="badge" :class="r.dir === 'in' ? 'b-green' : 'b-red'">{{ r.dir === 'in' ? '入' : '出' }}</span></td>
        <td class="num" :class="r.dir === 'in' ? 'pos' : 'neg'">{{ fmtShort(r.amount) }}</td>
        <td>
          <div class="econ-pct">
            <span class="econ-pct-track"><i :style="{ width: Math.round(r.share * 100) + '%', background: r.dir === 'in' ? 'var(--c-green)' : 'var(--c-red)' }"></i></span>
            <span class="dim num econ-pct-num">{{ fmtPct(r.share) }}</span>
          </div>
        </td>
      </tr>
      <!-- 行展开：该科目的逐笔流水 -->
      <tr v-if="expanded === r.category" class="econ-detail-row">
        <td :colspan="COLS.length" style="padding:0">
          <div class="econ-detail">
            <div class="econ-detail-head">
              <b>{{ r.label }}</b>
              <span>{{ allDetails.length > details.length ? `已显示 ${details.length} / ${allDetails.length} 笔` : `${details.length} 笔` }} · {{ r.dir === 'in' ? '入' : '出' }} {{ fmtShort(r.amount) }}</span>
              <span class="dim">金额取日志 data 字段，逐笔可核对</span>
            </div>
            <div class="econ-detail-list">
              <div v-for="d in details" :key="d.id" class="econ-detail-item">
                <div class="econ-detail-l1">
                  <span class="dim econ-detail-time">{{ fmtClockSpan(d.lastTs, d.ts, d.count) }}</span>
                  <span v-if="(d.count ?? 1) > 1" class="badge b-green" title="期间完全相同的操作，已折叠">×{{ d.count }}</span>
                  <span class="badge" :class="d.dir === 'in' ? 'b-green' : 'b-red'">{{ d.dir === 'in' ? '入' : '出' }}</span>
                  <span class="econ-detail-title" :title="d.title">
                    {{ d.titleZh || d.title }}
                    <span v-if="d.titleZh" class="econ-detail-rawtitle">{{ d.title }}</span>
                  </span>
                  <span class="num econ-detail-amt" :class="d.dir === 'in' ? 'pos' : 'neg'">
                    {{ fmtShort(d.amount) }}
                    <span v-if="d.missing" class="badge b-yellow" title="data 里没有金额字段">无金额</span>
                  </span>
                </div>
                <div class="econ-detail-l2">
                  <span class="econ-detail-meta">
                    <span v-if="d.catEn" class="econ-detail-en">{{ d.catEn }}</span>
                    <span v-if="d.officialCat">（{{ d.officialCat }}）</span>
                    <span v-if="d.title" class="econ-detail-en"> · {{ d.title }}</span>
                    <span v-if="d.titleZh">（{{ d.titleZh }}）</span>
                    <span v-if="d.label" class="econ-detail-rule"> · 规则 {{ d.label }}</span>：
                  </span>
                  <span class="faint">{{ d.raw }}</span>
                </div>
              </div>
              <div v-if="allDetails.length > details.length" class="econ-detail-more">
                <button class="btn" @click.stop="shown += 100">再显示 {{ Math.min(100, allDetails.length - details.length) }} 笔</button>
                <span class="faint">共 {{ allDetails.length }} 笔，只渲染前 {{ details.length }} 笔以保住滚动流畅</span>
              </div>
              <div v-if="!details.length" class="dim">该区间没有可展开的明细</div>
            </div>
          </div>
        </td>
      </tr>
    </template>
    <tr v-if="!rows.length">
      <td colspan="5" class="dim" style="text-align:center;padding:18px">该区间没有现金流水</td>
    </tr>
  </ShellTable>
</template>

<script setup lang="ts">
// 现金账（需求 §10.2 ⑤）：科目 / 笔数 / 方向 / 金额 / 占比；点表头排序（升 → 降 → 回默认）
// 点行展开该科目的逐笔流水（时间 / 方向 / 规则中文名 / 金额 / data 摘要），用于核对某笔钱记在哪
import { computed, ref } from 'vue';
import ShellTable from '../../components/ShellTable.vue';
import { tableShell, type TableCol } from '../../lib/ui/tableShell';
import { fmtClockSpan, fmtPct, fmtShort } from '../../lib/utils/format';
import { cashEventDetails, collapseDetails, type CashCategory, type CashRow, type RawLogEntry } from '../../lib/economy';

const props = defineProps<{
  rows: CashRow[];
  entries: RawLogEntry[];
  pointsPrice?: number | null;
}>();

const COLS: TableCol[] = [
  // 列宽合计 704 = 物品账 7 列合计（§1.1 定宽契约），两个 tab 右边缘对齐、不留空白
  { key: 'label', label: '科目', w: 220, group: 'basic', sticky: true },
  { key: 'count', label: '笔数', w: 76, group: 'eff', cls: 'num' },
  { key: 'dir', label: '方向', w: 64, group: 'ws' },
  { key: 'amount', label: '金额', w: 124, group: 'ext', cls: 'num' },
  { key: 'share', label: '占比', w: 220, group: 'ext' },
];

const TIPS: Record<string, string> = {
  count: '该科目的日志条目数（点行看逐笔）',
  amount: '日志 data 里的金额合计；手动科目（贷款利息 / 工资）按区间天数摊销',
  share: '占同方向（收入或支出）合计的比例',
};

const sortKey = ref('');
const sortDir = ref(0);
const shell = computed(() => tableShell(COLS, { tips: TIPS, sortKey: sortKey.value, sortDir: sortDir.value }));

function onSort(key: string) {
  if (sortKey.value !== key) { sortKey.value = key; sortDir.value = 2; return; }
  if (sortDir.value === 2) { sortDir.value = 1; return; }
  sortKey.value = '';
  sortDir.value = 0;
}

const sortValue = (r: CashRow, key: string): number | string => {
  switch (key) {
    case 'count': return r.count;
    case 'dir': return r.dir === 'in' ? 0 : 1;
    case 'amount': return r.amount;
    case 'share': return r.share;
    default: return r.label;
  }
};

const sortedRows = computed(() => {
  const key = sortKey.value;
  if (!key || !sortDir.value) return props.rows;
  const dir = sortDir.value === 1 ? 1 : -1;
  return [...props.rows].sort((a, b) => {
    const av = sortValue(a, key), bv = sortValue(b, key);
    if (typeof av === 'string' || typeof bv === 'string') return String(av).localeCompare(String(bv), 'zh') * dir;
    return (av - bv) * dir;
  });
});

const expanded = ref<CashCategory | null>(null);

const allDetails = computed(() => {
  if (!expanded.value) return [];
  return collapseDetails(cashEventDetails(props.entries, expanded.value, { pointsPrice: props.pointsPrice }));
});
/** 先渲染 60 笔，其余按「再显示 100 笔」追加——不静默截断，也不一次渲染上万行 */
const shown = ref(60);
const details = computed(() => allDetails.value.slice(0, shown.value));

function onBodyClick(e: MouseEvent) {
  const tr = (e.target as HTMLElement).closest<HTMLElement>('tr.econ-row');
  if (!tr) return;
  const cat = tr.dataset.cat as CashCategory | undefined;
  if (!cat) return;
  expanded.value = expanded.value === cat ? null : cat;
  shown.value = 60;
}
</script>
