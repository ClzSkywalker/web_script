<template>
  <Teleport to="body">
    <div v-if="open" class="modal-overlay" @click.self="emit('close')">
      <!-- width 统一钳制 92vw（移动端契约 docs/common/UI布局规范.md §3）：调用方传任何固定宽都不会横向溢出 -->
      <div class="modal-card" :style="width ? { width: `min(${width}, 92vw)` } : undefined">
        <slot />
      </div>
    </div>
  </Teleport>
</template>

<script setup lang="ts">
// 通用确认/表单弹窗：Teleport 到 body（替代旧 showModal/hideModal 的 DOM 注入）；
// Esc 关闭监听随 open 生命周期挂载/卸载（修复旧版永不解绑监听的泄漏）
import { watch, onBeforeUnmount } from 'vue';

const props = defineProps<{ open: boolean; width?: string }>();
const emit = defineEmits<{ close: [] }>();

function onKey(e: KeyboardEvent) {
  if (e.key === 'Escape') emit('close');
}

watch(() => props.open, (v) => {
  if (v) document.addEventListener('keydown', onKey);
  else document.removeEventListener('keydown', onKey);
});
onBeforeUnmount(() => document.removeEventListener('keydown', onKey));
</script>
