<template>
  <div class="pager" :data-pages="pages">
    <button class="btn" :disabled="page <= 1" @click="emit('update:page', page - 1)">‹ 上一页</button>
    <span class="dim">第 {{ page }} / {{ pages }} 页 · 共 {{ total }} {{ unit }}</span>
    <button class="btn" :disabled="page >= pages" @click="emit('update:page', page + 1)">下一页 ›</button>
    <span class="pager-spacer"></span>
    <select v-if="pers.length" class="in pager-per" :value="per" @change="onPer">
      <option v-for="n in pers" :key="n" :value="n">每页 {{ n }} {{ unit === '人' ? '行' : '条' }}</option>
    </select>
  </div>
</template>

<script setup lang="ts">
// 表格分页条（§8.3：>25 行启用）—— .page-footer 内使用
// unit：计数单位（默认「人」，经济收益的流水表用「笔」/「天」）；pers：每页行数可选值（给了才显示下拉）
withDefaults(defineProps<{ page: number; pages: number; total: number; unit?: string; per?: number; pers?: number[] }>(), {
  unit: '人',
  per: undefined,
  pers: () => [],
});
const emit = defineEmits<{ 'update:page': [page: number]; 'update:per': [per: number] }>();

function onPer(e: Event) {
  emit('update:per', Number((e.target as HTMLSelectElement).value));
}
</script>
