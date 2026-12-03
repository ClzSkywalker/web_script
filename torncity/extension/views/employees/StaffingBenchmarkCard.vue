<template>
  <BenchCard
    :survey="st.bench"
    :loading="st.benchLoading"
    :error="st.benchError"
    :open="st.benchOpen"
    :capacity="capacity"
    :type-name="typeName"
    :current="st.staffing?.targets ?? null"
    :notes="st.pos?.adapter?.positionNotes"
    :can-survey="canSurvey"
    :survey-tip="surveyTip"
    @survey="survey"
    @abort="st.benchAbort()"
    @update:open="st.benchOpen = $event"
    @apply="st.applyBench()"
  />
</template>

<script setup lang="ts">
// 员工页宿主：容量档是隐含的（必然是我司容量），所以这里只把 store 的状态接到共用的基准卡上。
// 行业详情页用同一个 BenchCard，但那边的档位由用户显式选（需求 §12.10）。
import { computed } from 'vue';
import { useEmployeesStore } from '../../lib/stores/employees';
import BenchCard from '../staffing/BenchCard.vue';

const st = useEmployeesStore();

const capacity = computed(() => Number(st.data?.profile?.employees?.capacity) || 0);
const typeName = computed(() => st.pos?.adapter?.nameCN || st.pos?.adapter?.name || `Type ${st.data?.typeId ?? '?'}`);
const canSurvey = computed(() => capacity.value > 0 && !!st.data?.typeId);
const surveyTip = computed(() => (canSurvey.value ? '按周收入取同容量 Top 10，逐家拉岗位构成（1000ms 串行）' : '缺少容量/公司类型'));

function survey(force: boolean): void {
  void st.surveyBench({ force });
}
</script>
