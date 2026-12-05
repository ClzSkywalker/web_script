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
    :budget="budget"
    :stars="st.benchStars"
    :star="st.benchStar"
    :scope="st.benchScope"
    :my-rating="st.myRating"
    :seating="st.seating"
    @survey="survey"
    @abort="st.benchAbort()"
    @update:open="st.benchOpen = $event"
    @apply="st.applyBench()"
    @star="st.setBenchStar($event)"
    foldable
    :folded="!st.benchBodyOpen"
    @update:folded="st.benchBodyOpen = !$event"
  >
    <!-- 排班分布（需求 §13.7）：与基准同一队列、同一星级档；员工页带「我司」两列（我司逐人有三项分项） -->
    <template #seating>
      <SeatingBlock
        :seating="st.seating"
        :loading="st.seatingLoading"
        :error="st.seatingError"
        :mine="st.mySeating"
        :pool="st.benchScope?.pool ?? null"
        :can-survey="canSurvey"
        :survey-tip="seatingTip"
        :budget="st.seatingBudget"
        :level="st.seatingLevel"
        :notes="st.pos?.adapter?.positionNotes"
        @survey="surveySeating"
        @abort="st.seatingAbort()"
        @level="st.setSeatingLevel($event)"
      />
    </template>
  </BenchCard>
</template>

<script setup lang="ts">
// 员工页宿主：容量档是隐含的（必然是我司容量），星级档默认我司星级（需求 §13.3）。
// 行业详情页用同一个 BenchCard，但那边的容量档由用户显式选（需求 §12.10）。
import { computed } from 'vue';
import { useEmployeesStore } from '../../lib/stores/employees';
import { CONFIG } from '../../lib/core/config';
import BenchCard from '../staffing/BenchCard.vue';
import SeatingBlock from '../staffing/SeatingBlock.vue';
import { BENCH_SAMPLE, cohortScopeLabel } from '../../lib/employees';

const st = useEmployeesStore();

const capacity = computed(() => st.benchCapacity);
const typeName = computed(() => st.pos?.adapter?.nameCN || st.pos?.adapter?.name || `Type ${st.data?.typeId ?? '?'}`);
/** 口径还没算出来（名录未同步 / 尚未读完）时不拦：点下去会得到「先去同步名录」的明确提示 */
const canSurvey = computed(() => capacity.value > 0 && !!st.data?.typeId && (st.benchScope == null || st.benchScope.pool > 0));
const budget = computed(() => Math.max(1, Math.min(BENCH_SAMPLE, st.benchScope?.pool || BENCH_SAMPLE)));
const surveyTip = computed(() => {
  if (!st.data?.typeId || !capacity.value) return '缺少容量/公司类型';
  const s = st.benchScope;
  if (!s) return '按周收入取同容量 Top 10，逐家拉岗位构成（串行限速）';
  return `${cohortScopeLabel(s)}：同容量合格 ${s.pool} 家，池内按周收入取 Top ${budget.value}，逐家拉岗位构成（串行限速）`;
});

/** 排班调研的样本家数：轻量版固定 5 家，池子不够就有几家看几家 */
const seatingN = computed(() => Math.min(CONFIG.SEATING_SAMPLE, st.benchScope?.pool || CONFIG.SEATING_SAMPLE));
const seatingTip = computed(() => {
  if (!st.data?.typeId || !capacity.value) return '缺少容量/公司类型';
  const s = st.benchScope;
  if (s?.pool === 0) return `「${cohortScopeLabel(s)}」里没有可调研的公司`;
  const head = s ? `${cohortScopeLabel(s)}：池内按周收入取 Top ${seatingN.value}` : `按周收入取同容量 Top ${seatingN.value}`;
  return `${head}，逐家拉名单、逐人取属性总量（官方 /user/{id}/hof），最多约 ${st.seatingBudget} 次请求；串行限速、可中断，7 天内不重取`;
});

function survey(force: boolean): void {
  void st.surveyBench({ force });
}
function surveySeating(force: boolean): void {
  void st.surveySeating({ force });
}
</script>
