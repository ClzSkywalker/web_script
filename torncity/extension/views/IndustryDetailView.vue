<template>
  <div class="page-shell">
    <div class="page-head">
      <div>
        <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap">
          <router-link to="/industry" class="btn" style="text-decoration:none">← 跨行业对比</router-link>
          <span class="panel-title" style="font-size:15px;margin:0">{{ type ? `${typeId} · ${type.name}` : `#${typeId}` }}</span>
          <span v-if="type?.nameCN" class="dim">{{ type.nameCN }}</span>
          <span v-if="isMyType" class="chip est">我司行业</span>
        </div>
        <div class="dim" style="font-size:11.5px">
          官方数据截至 {{ dataAsOf }}（本地） · 周快照 {{ st.currentWeek?.week ?? '—' }}
          <template v-if="st.currentMeta"> · {{ st.currentMeta.weeks }} 条周记录</template>
        </div>
      </div>
      <div class="toolbar" style="margin:0">
        <button v-if="st.syncing" class="btn" @click="st.abort()">中断同步</button>
        <button v-else class="btn btn-pri" :disabled="st.loading" @click="st.syncOne(typeId)">同步本行业</button>
      </div>
    </div>

    <div v-if="st.syncing" class="banner info">
      正在拉取 {{ type?.name ?? `#${typeId}` }}：已取 {{ st.syncing.fetched }}/{{ st.syncing.total }} 家（第 {{ st.syncing.page }}/{{ st.syncing.pages }} 页）
    </div>
    <div v-if="st.error" class="banner warn">{{ st.error }}</div>
    <div v-if="st.catalogNote" class="banner warn">{{ st.catalogNote }}</div>

    <div v-if="!st.detail && !st.syncing" class="ind-card">
      <div class="dim" style="padding:8px 0">
        尚未同步该行业（本地无快照）。点右上「同步本行业」拉取一次，约
        {{ type ? Math.ceil(5) : 5 }}–26 次请求。
      </div>
    </div>

    <template v-if="st.detail">
      <IndKpis :week="st.currentWeek" :prev="st.prevWeek" />

      <IndustryStaffingBenchmark />

      <div class="ind-grid2">
        <div class="ind-card">
          <h4>星级分布 <span class="dim" style="font-weight:400">点击行展开该档前 10 家</span></h4>
          <StarDistTable
            :buckets="st.detail.distribution"
            :companies="st.companies"
            :my-company-id="st.myCompanyId"
            :my-star="myStar"
          />
        </div>
        <div class="ind-card">
          <h4>
            晋升门槛预估 <span class="chip est">估算</span>
            <span class="dim" style="font-weight:400;font-size:11px">官方未公布星级配额</span>
          </h4>
          <ThresholdTable
            :rows="st.detail.thresholds"
            :my-company="st.myCompany"
            :my-rank="st.myRank"
            :my-star="myStar"
          />
          <div v-if="st.myCompany" class="dim" style="font-size:11px;margin-top:6px">
            我司 #{{ st.myRank }} · 周收入 {{ fmtMoney(st.myCompany.incomeWeekly) }} · {{ myStar }}★
          </div>
        </div>
      </div>

      <CostCalculator
        v-if="type"
        :type="type"
        :cfg="st.calc"
        :prices="st.stockPrices"
        @patch="(p) => Object.assign(st.calc, p)"
      />

      <CompanyRefTables :type="type" />

      <TrendCharts :weeks="st.weeks" />
    </template>
  </div>
</template>

<script setup lang="ts">
import { computed, onMounted, watch } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import IndKpis from './industry/IndKpis.vue';
import StarDistTable from './industry/StarDistTable.vue';
import ThresholdTable from './industry/ThresholdTable.vue';
import CostCalculator from './industry/CostCalculator.vue';
import TrendCharts from './industry/TrendCharts.vue';
import CompanyRefTables from './industry/CompanyRefTables.vue';
import IndustryStaffingBenchmark from './industry/IndustryStaffingBenchmark.vue';
import { useIndustryStore } from '../lib/stores/industry';
import { starOf } from '../lib/industry';
import { fmtMoney } from '../lib/utils/format';

const st = useIndustryStore();
const route = useRoute();
const router = useRouter();

const typeId = computed(() => Number(route.params.typeId));
const type = computed(() => st.currentType);
const isMyType = computed(() => st.myTypeId != null && st.myTypeId === typeId.value);
const myStar = computed(() => (st.myCompany ? starOf(st.myCompany.rating) : null));

const dataAsOf = computed(() => {
  const ts = st.currentMeta?.companiesTimestamp ?? 0;
  if (!ts) return '未同步';
  const d = new Date(ts);
  const p = (n: number) => String(n).padStart(2, '0');
  return `${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`;
});

async function load(): Promise<void> {
  const id = typeId.value;
  if (!Number.isInteger(id) || id <= 0) { void router.replace('/industry'); return; }
  await st.ensureCatalog();
  if (!st.types.some((t) => t.id === id)) {
    st.error = `未知行业类型 ${id}`;
    void router.replace('/industry');
    return;
  }
  await st.initDetail(id);
}

onMounted(() => { void load(); });
watch(typeId, () => { void load(); });
</script>
