<template>
  <div class="gw-page">
    <GwTaskList v-if="!detailId" />
    <GwTaskDetail v-else :task-id="detailId" />
  </div>
</template>

<script setup lang="ts">
// 普照助手页壳（#/giveaway 列表；#/giveaway/:id 详情）：按路由参数切换视图；
// 拉任务列表并在收到 MSG_GW_CHANGED（其它标签页 / SW 广播）时静默刷新。
import { computed, onBeforeUnmount, onMounted } from 'vue';
import { useRoute } from 'vue-router';
import { browser } from '#imports';
import GwTaskList from './giveaway/GwTaskList.vue';
import GwTaskDetail from './giveaway/GwTaskDetail.vue';
import { useGiveawayStore } from '../lib/stores/giveaway';
import { MSG_GW_CHANGED } from '../lib/giveaway';

const route = useRoute();
const st = useGiveawayStore();
const detailId = computed(() => (typeof route.params.id === 'string' ? route.params.id : ''));

function onRuntimeMessage(msg: unknown): void {
  const m = msg as { type?: string } | null;
  if (m?.type === MSG_GW_CHANGED) void st.load();
}

onMounted(() => {
  void st.load();
  try {
    browser.runtime.onMessage.addListener(onRuntimeMessage);
  } catch { /* 本地预览无扩展 API */ }
});
onBeforeUnmount(() => {
  try {
    browser.runtime.onMessage.removeListener(onRuntimeMessage);
  } catch { /* ignore */ }
});
</script>
