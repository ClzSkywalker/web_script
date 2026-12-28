<template>
  <img v-if="url && !failed" class="sk-logo" :src="url" :alt="sym" loading="lazy" @error="failed = true">
  <span v-else class="sk-logo-fb">{{ sym.slice(0, 3) }}</span>
</template>

<script setup lang="ts">
// 股票 logo：官方目录映射到扩展包内本地 SVG（scripts/fetch-stock-logos.mjs 落盘）；
// 缺文件 / 断图时退化为「代码前 3 位」方块，不显示破图（与 lib/catalog/stockLogo.ts 口径一致）。
import { computed, ref } from 'vue';
import { stockLogoPath } from '../../lib/catalog';

const props = defineProps<{ id: number; sym: string }>();
const failed = ref(false);
const url = computed(() => {
  const p = stockLogoPath(props.id);
  return p ? `/${p}` : '';
});
</script>
