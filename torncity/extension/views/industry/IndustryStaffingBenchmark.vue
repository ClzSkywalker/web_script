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
    :stars="st.benchStars"
    :star="st.benchStar"
    :scope="st.benchScope"
    :my-rating="st.isMyIndustry ? st.myRating : null"
    :blocked-hint="blockedHint"
    :idle-hint="idleHint"
    :seating="st.seating"
    @survey="survey"
    @abort="st.abortIndustryBench()"
    @update:open="st.benchOpen = $event"
    @apply="st.applyIndustryBench()"
    @star="st.setBenchStar($event)"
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

    <!-- 排班分布（需求 §13.7）：只出同行分布，不带「我司」两列——我司逐人的三项分项在员工页，那边才有同口径的对比 -->
    <template #seating>
      <SeatingBlock
        :seating="st.seating"
        :loading="st.seatingLoading"
        :error="st.seatingError"
        :pool="st.benchScope?.pool ?? null"
        :can-survey="canSurvey"
        :survey-tip="seatingTip"
        :budget="st.seatingBudget"
        :level="st.seatingLevel"
        :notes="notes"
        @survey="surveySeating"
        @abort="st.abortIndustrySeating()"
        @level="st.setSeatingLevel($event)"
      />
    </template>
  </BenchCard>
</template>

<script setup lang="ts">
// 行业详情宿主（需求 §12.10 / §13.3）：与员工页共用同一张基准卡，区别只在容量档由用户显式选。
// 员工页的档必然等于我司容量，这里一个行业有 5–7 档，所以档位是一排可点的按钮：
// 每档先给出「池 n / 共 m」（0 请求，全部来自本地名录），用户据此决定花不花那 ≈10 次请求。
// 星级档同理：默认我司星级（看别的行业时不限），每档的池子也是 0 请求先给出来。
import { computed } from 'vue';
import { useIndustryStore } from '../../lib/stores/industry';
import { CONFIG } from '../../lib/core/config';
import BenchCard from '../staffing/BenchCard.vue';
import SeatingBlock from '../staffing/SeatingBlock.vue';
import type { BenchCapacityOption } from '../../lib/app/staffing';
import { BENCH_SAMPLE, cohortScopeLabel } from '../../lib/employees';

const st = useIndustryStore();

const typeName = computed(() => st.currentType?.nameCN || st.currentType?.name || `Type ${st.detailTypeId ?? '?'}`);
const notes = computed<Record<string, string>>(() => {
  const out: Record<string, string> = {};
  for (const p of st.currentType?.positions ?? []) out[p.name] = p.descriptionCN || p.description || '';
  return out;
});

const sel = computed<BenchCapacityOption | null>(() => st.benchOption);
/** 当前口径的合格池：星级口径算出来后以它为准；没算出来（名录未同步）时退回容量档的不限星级池 */
const pool = computed(() => st.benchScope?.pool ?? sel.value?.pool ?? 0);
const budget = computed(() => Math.max(1, Math.min(BENCH_SAMPLE, pool.value || BENCH_SAMPLE)));
const canSurvey = computed(() => !!sel.value && (st.benchScope == null || st.benchScope.pool > 0));
const scopeText = computed(() => (st.benchScope ? cohortScopeLabel(st.benchScope) : ''));
const surveyTip = computed(() => {
  const o = sel.value;
  if (!o) return '选一个容量档';
  if (st.benchScope?.pool === 0) return `「${scopeText.value}」里没有「满编 + 正收入」的公司，调研不出样本`;
  const qualified = st.benchScope ? `${scopeText.value}合格 ${st.benchScope.pool} 家` : `合格 ${o.pool} 家`;
  return `同容量 ${o.total} 家 → ${qualified}，池内取周收入 Top ${budget.value} 逐家拉岗位构成（串行限速）`;
});
/** 排班调研的样本家数：轻量版固定 5 家，池子不够就有几家看几家 */
const seatingN = computed(() => Math.min(CONFIG.SEATING_SAMPLE, pool.value || CONFIG.SEATING_SAMPLE));
const seatingTip = computed(() => {
  const o = sel.value;
  if (!o) return '选一个容量档';
  if (st.benchScope?.pool === 0) return `「${scopeText.value}」里没有可调研的公司`;
  return `池内按周收入取 Top ${seatingN.value}，逐家拉名单、逐人取属性总量（官方 /user/{id}/hof），最多约 ${st.seatingBudget} 次请求；串行限速、可中断，7 天内不重取`;
});
const blockedHint = computed(() => (sel.value
  ? '该档没有「满编 + 正收入」的公司，调研不出样本——换一档或换一个星级档看。'
  : '先选一个容量档。'));
const idleHint = computed(() => {
  const o = sel.value;
  if (!o) return '先选一个容量档。';
  return `尚未调研 ${o.capacity} 人档${st.benchScope ? `（${scopeText.value}）` : ''}。点右上「调研同行」拉取池内周收入 Top ${budget.value} 家的岗位构成（≈${budget.value} 次请求）。`;
});

const capTitle = (o: BenchCapacityOption): string => {
  const parts = [`同容量 ${o.total} 家`, `合格（满编 + 正收入，不限星级）${o.pool} 家`];
  if (o.unfilled) parts.push(`未满编 ${o.unfilled} 家`);
  if (o.zeroIncome) parts.push(`0 收入 ${o.zeroIncome} 家`);
  if (o.mine) parts.push('我司当前所在档');
  return parts.join(' · ');
};

function survey(force: boolean): void {
  void st.surveyIndustryBench({ force });
}
function surveySeating(force: boolean): void {
  void st.surveyIndustrySeating({ force });
}
</script>
