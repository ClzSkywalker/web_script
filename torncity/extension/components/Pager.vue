<template>
  <div class="pager" :data-pages="pages">
    <button class="btn" :disabled="page <= 1" @click="emit('update:page', page - 1)">‹ 上一页</button>
    <span class="dim">第 {{ page }} / {{ pages }} 页 · 共 {{ total }} 人</span>
    <button class="btn" :disabled="page >= pages" @click="emit('update:page', page + 1)">下一页 ›</button>
  </div>
</template>

<script setup lang="ts">
// 表格分页条（§8.3：>25 行启用）—— .page-footer 内使用
defineProps<{ page: number; pages: number; total: number }>();
const emit = defineEmits<{ 'update:page': [page: number] }>();
</script>
