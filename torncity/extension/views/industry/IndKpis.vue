<template>
  <div class="ind-kpis">
    <div class="ind-kpi">
      <div class="k"><span>活跃公司</span></div>
      <div class="v">{{ week?.active ?? '—' }}</div>
      <div class="d neu">{{ deltaInt(week?.active, prev?.active) }}</div>
    </div>
    <div class="ind-kpi">
      <div class="k"><span>平均星级</span></div>
      <div class="v">{{ week ? `${week.avgRating.toFixed(2)} / 10` : '—' }}</div>
      <div class="d" :class="cls(week && prev ? week.avgRating - prev.avgRating : null)">{{ deltaNum(week?.avgRating, prev?.avgRating, 2) }}</div>
    </div>
    <div class="ind-kpi">
      <div class="k"><span>10★ 公司</span></div>
      <div class="v">{{ week ? `${week.tenStar} 家` : '—' }}</div>
      <div class="d flat">{{ week && week.active ? `占比 ${((week.tenStar / week.active) * 100).toFixed(1)}%` : '—' }}</div>
    </div>
    <div class="ind-kpi">
      <div class="k"><span>总周收入</span></div>
      <div class="v">{{ week ? fmtMoney(week.incomeTotal) : '—' }}</div>
      <div class="d" :class="cls(week && prev ? week.incomeTotal - prev.incomeTotal : null)">{{ deltaMoney(week?.incomeTotal, prev?.incomeTotal) }}</div>
    </div>
    <div class="ind-kpi">
      <div class="k"><span>中位周收入</span></div>
      <div class="v">{{ week ? fmtMoney(week.incomeMedian) : '—' }}</div>
      <div class="d" :class="cls(week && prev ? week.incomeMedian - prev.incomeMedian : null)">
        {{ deltaMoney(week?.incomeMedian, prev?.incomeMedian) }}
        <span v-if="week?.zeroIncome" class="flat"> · 另 {{ week.zeroIncome }} 家 0 收入未计入</span>
      </div>
    </div>
    <div class="ind-kpi">
      <div class="k"><span>员工填充</span></div>
      <div class="v">{{ fillPct }}</div>
      <div class="d flat">{{ week ? `空位 ${(week.capacity - week.hired).toLocaleString()} · 招聘中 ${week.hiringCount}` : '—' }}</div>
    </div>
  </div>
</template>

<script setup lang="ts">
import { computed } from 'vue';
import { fmtMoney } from '../../lib/utils/format';
import type { IndustryWeekRow } from '../../lib/industry';

const props = defineProps<{ week: IndustryWeekRow | null; prev: IndustryWeekRow | null }>();

const fillPct = computed(() => {
  const w = props.week;
  if (!w || !w.capacity) return '—';
  return `${((w.hired / w.capacity) * 100).toFixed(1)}%`;
});

/** 中性色（公司数变多不一定好） */
function deltaInt(cur?: number, before?: number): string {
  if (cur == null || before == null) return '—';
  const d = cur - before;
  if (!d) return '— 无变化';
  return `${d > 0 ? '▲' : '▼'} ${Math.abs(d)}（较上周）`;
}

function deltaNum(cur?: number, before?: number, digits = 2): string {
  if (cur == null || before == null) return '—';
  const d = Number((cur - before).toFixed(digits));
  if (!d) return '— 无变化';
  return `${d > 0 ? '▲' : '▼'} ${Math.abs(d).toFixed(digits)}（较上周）`;
}

function deltaMoney(cur?: number | null, before?: number | null): string {
  if (cur == null || before == null) return '—';
  const d = cur - before;
  if (!d) return '— 无变化';
  return `${d > 0 ? '▲' : '▼'} ${fmtMoney(Math.abs(d))}（较上周）`;
}

function cls(delta: number | null): string {
  if (delta == null) return 'flat';
  if (!delta) return 'flat';
  return delta > 0 ? 'up' : 'down';
}
</script>
