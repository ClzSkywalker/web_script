<template>
  <BenchCard
    card-class="ind-card"
    :survey="st.bench"
    :loading="st.benchLoading"
    :error="st.benchError"
    :open="st.benchOpen"
    :capacity="st.benchCapacity ?? 0"
    :type-name="typeName"
    :budget="budget"
    :notes="notes"
    :current="st.myTargets"
    :can-survey="canSurvey"
    :survey-tip="surveyTip"
    :blocked-hint="blockedHint"
    :idle-hint="idleHint"
    @survey="survey"
    @abort="st.abortIndustryBench()"
    @update:open="st.benchOpen = $event"
    @apply="st.applyIndustryBench()"
  >
    <template #toolbar>
      <div class="bench-cap-row">
        <span class="lbl">员工数量</span>
        <button v-for="o in st.benchCapacityOptions" :key="o.capacity" class="cap-chip"
          :class="{ on: o.capacity === st.benchCapacity, dead: !o.pool }"
          :title="capTitle(o)" @click="st.setBenchCapacity(o.capacity)">
          <span><b>{{ o.capacity }}</b> 人
            <span v-if="o.mine" class="chip mid" style="font-size:9px">我司</span>
          </span>
          <span class="n">池 {{ o.pool }} · 共 {{ o.total }}</span>
        </button>
        <span class="dim" style="font-size:11px">池 = 同容量 + 满编 + 正收入</span>
      </div>
    </template>
  </BenchCard>
</template>

<script setup lang="ts">
// 行业详情宿主（需求 §12.10）：与员工页共用同一张基准卡，区别只在容量档由用户显式选。
// 员工页的档必然等于我司容量，这里一个行业有 5–7 档，所以档位是一排可点的按钮：
// 每档先给出「池 n / 共 m」（0 请求，全部来自本地名录），用户据此决定花不花那 ≈10 次请求。
import { computed } from 'vue';
import { useIndustryStore } from '../../lib/stores/industry';
import BenchCard from '../staffing/BenchCard.vue';
import type { BenchCapacityOption } from '../../lib/app/staffing';
import { BENCH_SAMPLE } from '../../lib/employees';

const st = useIndustryStore();

const typeName = computed(() => st.currentType?.nameCN || st.currentType?.name || `Type ${st.detailTypeId ?? '?'}`);
const notes = computed<Record<string, string>>(() => {
  const out: Record<string, string> = {};
  for (const p of st.currentType?.positions ?? []) out[p.name] = p.descriptionCN || p.description || '';
  return out;
});

const sel = computed<BenchCapacityOption | null>(() => st.benchOption);
const budget = computed(() => Math.max(1, Math.min(BENCH_SAMPLE, sel.value?.pool ?? BENCH_SAMPLE)));
const canSurvey = computed(() => (sel.value?.pool ?? 0) > 0);
const surveyTip = computed(() => {
  const o = sel.value;
  if (!o) return '选一个容量档';
  if (!o.pool) return `该档 ${o.total} 家里没有「满编 + 正收入」的公司，调研不出样本`;
  return `同容量 ${o.total} 家 → 合格 ${o.pool} 家，池内取周收入 Top ${Math.min(BENCH_SAMPLE, o.pool)} 逐家拉岗位构成（1000ms 串行）`;
});
const blockedHint = computed(() => (sel.value ? '该档没有「满编 + 正收入」的公司，调研不出样本——换一档看。' : '先选一个容量档。'));
const idleHint = computed(() => {
  const o = sel.value;
  if (!o) return '先选一个容量档。';
  return `尚未调研 ${o.capacity} 人档。点右上「调研同行」拉取池内周收入 Top ${Math.min(BENCH_SAMPLE, o.pool)} 家的岗位构成（≈${Math.min(BENCH_SAMPLE, o.pool)} 次请求）。`;
});

const capTitle = (o: BenchCapacityOption): string => {
  const parts = [`同容量 ${o.total} 家`, `合格（满编 + 正收入）${o.pool} 家`];
  if (o.unfilled) parts.push(`未满编 ${o.unfilled} 家`);
  if (o.zeroIncome) parts.push(`0 收入 ${o.zeroIncome} 家`);
  if (o.mine) parts.push('我司当前所在档');
  return parts.join(' · ');
};

function survey(force: boolean): void {
  void st.surveyIndustryBench({ force });
}
</script>
