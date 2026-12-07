<template>
  <!-- stack：≤719px 启用移动档堆叠布局（规范 §6，employees.css 的 .tbl-stack；列需声明 m）。
       桌面端无样式、零影响 -->
  <div :class="[bare ? 'tbl-wrap tbl-bare' : 'tbl-wrap', { 'tbl-stack': stack }]">
    <table class="emp" :style="shell.style">
      <colgroup v-html="shell.colgroup"></colgroup>
      <thead><tr v-html="shell.ths" @click="onThClick"></tr></thead>
      <tbody @click="emit('body-click', $event)">
        <slot></slot>
      </tbody>
    </table>
  </div>
</template>

<script setup lang="ts">
// 定宽表格骨架（TargetsTable / FinanceTable 共用的 thead+colgroup+排序守卫统一实现）：
// - shell 由 lib/ui/tableShell(cols, { sortKey, sortDir, tips }) 构建（定宽契约见该文件头注释）
// - 表头 ? 释义不触发排序（closest('.th-q') 守卫，契约同 DataTable）；
//   点击 th → emit('sort', data-key)（升→降→默认的循环在调用方 store）
// - tbody 行由调用方通过默认 slot 渲染；需要行内交互（如目标看板私聊按钮事件委托）时监听 body-click
// - bare：去掉外框/最小高度（嵌在 .card/.ind-card 里的表用），其余（吸顶、定宽、横滚）不变
// - stack：移动档堆叠表（§6），调用方的列声明 m + 页面 CSS 的 per-key 排版配合使用
import type { TableShell } from '../lib/ui/tableShell';

defineProps<{ shell: TableShell; bare?: boolean; stack?: boolean }>();
const emit = defineEmits<{ sort: [key: string]; 'body-click': [e: MouseEvent] }>();

function onThClick(e: MouseEvent) {
  if ((e.target as HTMLElement).closest('.th-q')) return;   // ? 释义不触发排序
  const key = (e.target as HTMLElement).closest('th')?.getAttribute('data-key');
  if (key) emit('sort', key);
}
</script>
