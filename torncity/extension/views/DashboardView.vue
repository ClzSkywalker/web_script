<template>
  <div class="page dash-page">
    <!-- 骨架（首载） -->
    <div v-if="d.loading && !d.company" class="page-section card">
      <div class="panel-title">公司仪表盘</div>
      <div class="dim" style="margin:4px 0 10px">⏳ 加载公司数据…</div>
      <div v-for="i in 8" :key="i" class="skel"><span style="width:90%"></span></div>
    </div>

    <!-- 加载失败（无缓存数据可用） -->
    <div v-else-if="!d.company" class="page-section card" style="text-align:center;padding:2.5rem 1rem">
      <div style="font-size:15px;color:#fff;margin-bottom:6px">公司数据加载失败</div>
      <div class="dim" style="max-width:520px;margin:0 auto 12px">{{ d.error?.message || '请检查设置页的 API key 与网络后重试。' }}</div>
      <button class="btn btn-pri" :disabled="d.loading" @click="d.refresh()">重试</button>
    </div>

    <template v-else>
      <!-- 错误横幅（有缓存数据） -->
      <div v-if="d.error" class="page-section">
        <div class="banner warn">{{ d.error.message }}（以下为已缓存数据）</div>
      </div>

      <!-- KPI 区（需求 §3.1，2×4 栅格 + 强调光带） -->
      <div class="page-section"><DashKpis :k="kpis" /></div>

      <!-- 公司信息 + 统计概览（需求 §3.2/§3.3） -->
      <div class="page-section dash-two">
        <DashOverview :info="info" :stats="stats" :capacity="kpis.capacity" />
      </div>

      <!-- 预警面板（需求 §3.4：训练/库存/Debuff 三卡） -->
      <div class="page-section dash-warn-grid">
        <DashWarnings :trains="trains" :stock="stock" :stock-date="stockSnap.date" :stock-kind="stockSnap.kind" :debuff="debuff" />
      </div>

      <!-- hero 周收益条（需求 §3.5 + 7 天迷你趋势线） -->
      <div class="page-section"><WeekProfitBar :week="week" :spark="spark" /></div>
    </template>
  </div>
</template>

<script setup lang="ts">
// 公司仪表盘页（#/dashboard，默认落地页——决策 D1，需求 docs/公司仪表盘/需求文档.md §3）：
// 只读总览，全部数据本地/缓存推导；KPI 与统计来自缓存的公司数据，库存/周收益来自 finance_daily。
// finance.init() 在此触发 = A 通道补采随默认落地页生效（5 分钟节流在 store 内）。
import { computed, onMounted } from 'vue';
import DashKpis from './dashboard/DashKpis.vue';
import DashOverview from './dashboard/DashOverview.vue';
import DashWarnings from './dashboard/DashWarnings.vue';
import WeekProfitBar from './dashboard/WeekProfitBar.vue';
import { useDashboardStore } from '../lib/stores/dashboard';
import { useFinanceStore } from '../lib/stores/finance';
import {
  buildKpis, buildInfo, buildStats, trainsWarning, debuffEmployees,
  stockWarnings, resolveStorageSpace, resolveStockItems, weekProfit, weekSparkline,
} from '../lib/modules/dashboard';
import { buildRows } from '../lib/modules/finance';

const d = useDashboardStore();
const f = useFinanceStore();

onMounted(() => {
  void d.init();
  void f.init();   // 加载 finance_daily + 节流补采（闸门拦截，无记录日不产生请求噪音）
});

// ── 数据推导（纯函数；company 为 AppCache 缓存数据） ──
const c = computed(() => d.company);
const finRows = computed(() => buildRows(f.records));
const kpis = computed(() => buildKpis(c.value?.profile ?? null, c.value?.detailed ?? null, c.value?.employees ?? []));
const info = computed(() => buildInfo(c.value?.profile ?? null, c.value?.detailed ?? null, c.value?.typeId ?? 0));
const stats = computed(() => buildStats(c.value?.employees ?? [], Math.floor(Date.now() / 1000), c.value?.profile ?? null));
const trains = computed(() => trainsWarning(info.value.trains, kpis.value.rating));
const debuff = computed(() => debuffEmployees(c.value?.employees ?? []));
const stockSnap = computed(() => resolveStockItems(f.records));
const stock = computed(() => stockWarnings(stockSnap.value.items, resolveStorageSpace(c.value?.detailed ?? null)));
const week = computed(() => weekProfit(finRows.value));
const spark = computed(() => weekSparkline(finRows.value));
</script>
