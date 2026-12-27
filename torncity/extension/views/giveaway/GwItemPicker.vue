<template>
  <div class="gw-item-picker">
    <div class="gw-ip-selected" :class="{ empty: !selected }">
      <img v-if="selected?.image" :src="selected.image" alt="" width="22" height="22">
      <span class="gw-ip-name">{{ selected ? selected.name : (modelValue ? `#${modelValue}` : '未选物品') }}</span>
      <button v-if="modelValue && !disabled" type="button" class="btn gw-ip-clear" @click="clear">清除</button>
    </div>
    <input
      v-model="query"
      class="in"
      type="search"
      :disabled="disabled"
      placeholder="搜索物品名，如 Xanax"
      aria-label="搜索物品"
      autocomplete="off"
    >
    <div v-if="query.trim()" class="gw-ip-results">
      <button
        v-for="it in results"
        :key="it.id"
        type="button"
        class="gw-ip-opt"
        :class="{ on: String(it.id) === modelValue }"
        @click="pick(it.id)"
      >
        <img :src="it.image" alt="" width="20" height="20">
        <span class="gw-ip-opt-name">{{ it.name }}</span>
        <span class="dim gw-ip-opt-type">{{ it.type || '' }}</span>
      </button>
      <div v-if="!results.length" class="dim gw-ip-empty">目录里没有匹配的物品</div>
    </div>
  </div>
</template>

<script setup lang="ts">
// 物品选择器：候选来自固定信息表的物品目录（public/data/catalog/items.json，经 lib/catalog/store）。
// 目录未装载时退化为「已选 id / 搜不到」，装载完成后由 catalogVersion 响应式重算（不在这里发请求）。
import { computed, ref } from 'vue';
import { catalogItem, getCatalog } from '../../lib/catalog/store';

const props = defineProps<{ modelValue: string; disabled?: boolean }>();
const emit = defineEmits<{ 'update:modelValue': [value: string] }>();

const query = ref('');
const selected = computed(() => (props.modelValue ? catalogItem(props.modelValue) : null));

const results = computed(() => {
  const q = query.value.trim().toLowerCase();
  if (!q) return [];
  const items = getCatalog()?.allItems() ?? [];
  const starts = items.filter((it) => it.name.toLowerCase().startsWith(q));
  const has = items.filter((it) => !it.name.toLowerCase().startsWith(q) && it.name.toLowerCase().includes(q));
  return [...starts, ...has].slice(0, 8);
});

function pick(id: number): void {
  emit('update:modelValue', String(id));
  query.value = '';
}
function clear(): void {
  emit('update:modelValue', '');
  query.value = '';
}
</script>
