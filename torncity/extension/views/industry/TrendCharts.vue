<template>
  <div class="ind-trends">
    <div class="ind-card">
      <div class="trend-hd">
        <span class="t">公司数</span>
        <span class="v">{{ cur?.active ?? '—' }} <span :class="deltaClass(dAct)">{{ arrow(dAct) }}</span></span>
      </div>
      <Sparkline :values="series((w) => w.active)" :labels="labels" neutral aria-label="公司数周趋势" />
    </div>
    <div class="ind-card">
      <div class="trend-hd">
        <span class="t">总周收入</span>
        <span class="v">{{ cur ? fmtMoney(cur.incomeTotal) : '—' }} <span :class="deltaClass(dIncome)">{{ arrow(dIncome) }}</span></span>
      </div>
      <Sparkline :values="series((w) => w.incomeTotal)" :labels="labels" aria-label="总周收入周趋势" />
    </div>
    <div class="ind-card">
      <div class="trend-hd">
        <span class="t">平均星级 · 10★ 数</span>
        <span class="v">{{ cur ? `${cur.avgRating.toFixed(2)} · ${cur.tenStar}` : '—' }}</span>
      </div>
      <Sparkline :values="series((w) => w.avgRating)" :labels="labels" aria-label="平均星级周趋势" />
    </div>
    <div class="ind-card">
      <div class="trend-hd">
        <span class="t">员工填充率</span>
        <span class="v">{{ cur && cur.capacity ? `${((cur.hired / cur.capacity) * 100).toFixed(1)}%` : '—' }}</span>
      </div>
      <Sparkline :values="series((w) => (w.capacity ? w.hired / w.capacity : null))" :labels="labels" neutral aria-label="员工填充率周趋势" />
    </div>
    <div v-if="weeks.length < 2" class="dim" style="grid-column:1/-1;font-size:11.5px">
      历史积累中：目前只有 {{ weeks.length }} 条周记录，下周起可看环比与趋势。
    </div>
  </div>
</template>

<script setup lang="ts">
import { computed } from 'vue';
import Sparkline from './Sparkline.vue';
import { fmtMoney } from '../../lib/utils/format';
import type { IndustryWeekRow } from '../../lib/industry';

const props = defineProps<{ weeks: IndustryWeekRow[] }>();

const cur = computed(() => props.weeks[props.weeks.length - 1] ?? null);
const prev = computed(() => props.weeks[props.weeks.length - 2] ?? null);

const labels = computed(() => props.weeks.map((w) => w.week.slice(5)));

function series(pick: (w: IndustryWeekRow) => number | null): Array<number | null> {
  return props.weeks.map((w) => {
    const v = pick(w);
    return v != null && Number.isFinite(v) ? v : null;
  });
}

const dAct = computed(() => (cur.value && prev.value ? cur.value.active - prev.value.active : null));
const dIncome = computed(() => (cur.value && prev.value ? cur.value.incomeTotal - prev.value.incomeTotal : null));

function arrow(d: number | null): string {
  if (d == null) return '';
  if (!d) return '';
  return d > 0 ? '▲' : '▼';
}
function deltaClass(d: number | null): string {
  if (d == null || !d) return 'flat';
  return d > 0 ? 'up' : 'down';
}
</script>
