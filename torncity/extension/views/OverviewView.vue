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
      <StatusStrip :live="o.live" :local="o.local" :error="o.liveError" :tick="o.tickNow" :busy="o.liveLoading" :cd-max-seen="o.cdMaxSeen" :stale="o.stale" @retry="o.loadLive(true)" />

      <div v-if="o.local" class="page-section">
        <KpiGrid :v="o.local" :stale="o.logStale" :live="o.live" :tick="o.tickNow" />
      </div>

      <div v-if="o.local" class="page-section">
        <IncomeCards :v="o.local" :stale="o.logStale" />
      </div>
    </template>
  </div>
</template>

<script setup lang="ts">
// 总仪表盘（#/overview，默认落地页——docs/总仪表盘/需求文档.md §1/§8）：只读当日总览，数据不放操作入口。
// 2026-12-30 用户裁定：跳转入口从顶部快速跳转条改为「卡片点击」（跳转条当天撤销）——
// 医疗/药品/增强剂 CD、能量、神经、refill、bust、gym、飞花卡各带目标页，纯导航（jumpTargets.ts 有红线评估）。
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
