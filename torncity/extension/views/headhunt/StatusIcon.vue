<!-- 状态图标：直接用 Torn 官方 sprite（打包在 public/icons/torn-status.svg，运行时不请求 torn.com）。
     id N 固定在 x=(N-1)*18；等级格子里的数字是写死的 100，所以等级自己画成数字徽章 -->
<template>
  <span v-if="level != null" class="si-lv" :title="tip">{{ level }}</span>
  <span v-else class="si" :style="style" :title="tip" />
</template>

<script setup lang="ts">
import { computed } from 'vue';
import { iconLevel, iconOffset, type IconRef } from '../../lib/headhunt';

const props = defineProps<{ icon: IconRef }>();

/** 和其它包内资源一样走 runtime.getURL（扩展根），没有扩展 API 时退回相对路径 */
function spriteUrl(): string {
  const runtime = (globalThis as { chrome?: { runtime?: { getURL(path: string): string } } }).chrome?.runtime;
  return runtime?.getURL ? runtime.getURL('icons/torn-status.svg') : '/icons/torn-status.svg';
}
const SPRITE = spriteUrl();

const level = computed(() => iconLevel(props.icon));
const style = computed(() => ({
  backgroundImage: `url("${SPRITE}")`,
  backgroundPosition: `${-iconOffset(props.icon?.id)}px 0`,
}));
const tip = computed(() => {
  const it = props.icon;
  return it?.description ? `${it.title} —— ${it.description}` : String(it?.title ?? '');
});
</script>

<style scoped>
.si {
  display: inline-block; width: 16px; height: 16px; vertical-align: -2px; cursor: help;
  background-repeat: no-repeat;
  background-size: 1636px 16px;
}
.si-lv {
  display: inline-flex; align-items: center; justify-content: center;
  min-width: 16px; height: 12px; padding: 0 2px; border-radius: 3px; vertical-align: -1px;
  font-size: 9px; font-weight: 700; font-family: var(--mono, monospace); cursor: help;
  color: var(--c-text); background: rgba(127, 178, 229, .22); box-shadow: inset 0 0 0 1px rgba(127, 178, 229, .45);
}
</style>
