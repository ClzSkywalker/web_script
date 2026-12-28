<template>
  <div class="nl-hintbar" :class="'tone-' + hint.tone">
    <span class="nl-hint-label">{{ hint.label }}</span>
    <span class="nl-hint-text">{{ hint.text }}</span>
  </div>
</template>

<script setup lang="ts">
// 现在该做什么（技术文档 §6.2）：纯文案提示，不含按钮、不触发跳转。
import type { ActionHint } from '../../lib/npc-loot';

defineProps<{ hint: ActionHint }>();
</script>
