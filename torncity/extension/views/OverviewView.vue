<template>
  <div class="page dash-page ov-page">
    <!-- 首载骨架：只在「无首屏快照 + 本地数据尚在读库」时出现（local 为 null 的唯一条件）。
         有快照时 local 直接返回快照模型，这条分支不会命中，用户看到的是完整内容。 -->
    <div v-if="o.loading && !o.local" class="page-section card">
      <div class="panel-title">总仪表盘</div>
      <div class="dim" style="margin: 4px 0 10px">读取本地数据…</div>
      <div v-for="i in 6" :key="i" class="skel"><span style="width: 90%"></span></div>
    </div>

    <template v-else>
      <StatusStrip :live="o.live" :error="o.liveError" :tick="o.tickNow" :busy="o.liveLoading" :cd-max-seen="o.cdMaxSeen" :stale="o.stale" @retry="o.loadLive(true)" />

      <div v-if="o.local" class="page-section">
        <KpiGrid :v="o.local" :stale="o.logStale" />
      </div>

      <div v-if="o.local" class="page-section">
        <IncomeCards :v="o.local" :stale="o.logStale" />
      </div>
    </template>
  </div>
</template>

<script setup lang="ts">
// 总仪表盘（#/overview，默认落地页——docs/总仪表盘/需求文档.md §1/§8）：只读当日总览，不放操作入口。
// 数据流见 §12.1：本地先渲染 → 实时条（overview:live 60s 缓存）→ 闸门补采；驻留不轮询，tick 本地走。
import { onBeforeUnmount, onMounted } from 'vue';
import StatusStrip from './overview/StatusStrip.vue';
import KpiGrid from './overview/KpiGrid.vue';
import IncomeCards from './overview/IncomeCards.vue';
import { useOverviewStore } from '../lib/stores/overview';

const o = useOverviewStore();

onMounted(() => {
  void o.init();
  document.addEventListener('visibilitychange', o.onVisibility);
});
onBeforeUnmount(() => {
  o.stopTick();
  document.removeEventListener('visibilitychange', o.onVisibility);
});
</script>
