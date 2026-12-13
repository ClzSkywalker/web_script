<template>
  <div class="standalone-shell">
    <header class="standalone-head">
      <div class="brand"><img src="/icon/128.png" alt=""><b>公司查询</b></div>
      <span class="dim">Torn 工作台 · 独立标签页 · 只读官方 API</span>
      <span class="badge" :class="hasKey ? 'b-green' : 'b-gray'">{{ hasKey ? 'key 已配置' : '未配置 key' }}</span>
      <span style="flex:1"></span>
      <router-link to="/" class="btn">← 查询</router-link>
      <a class="btn" :href="workbenchUrl" target="_blank" rel="noopener">打开工作台 ↗</a>
    </header>

    <div v-if="!hasKey && checked" class="banner warn">
      未检测到 API key，查询会失败。请先在
      <a class="cd-nm" :href="settingsUrl" target="_blank" rel="noopener">工作台设置页</a>
      配置，再回到本页刷新。
    </div>

    <main class="standalone-body">
      <RouterView />
    </main>
  </div>
</template>

<script setup lang="ts">
import { computed, onMounted, ref } from 'vue';
import { API } from '../../lib/core/api';

const hasKey = ref(false);
const checked = ref(false);

function extUrl(path: string): string {
  const runtime = (globalThis as { chrome?: { runtime?: { getURL(p: string): string } } }).chrome?.runtime;
  return runtime?.getURL ? runtime.getURL(path) : path;
}
const workbenchUrl = computed(() => extUrl('/popup.html?mode=full'));
const settingsUrl = computed(() => extUrl('/popup.html?mode=full#/settings'));

onMounted(async () => {
  hasKey.value = !!(await API.getKey().catch(() => null));
  checked.value = true;
});
</script>
