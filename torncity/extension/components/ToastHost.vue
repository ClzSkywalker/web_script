<template>
  <Teleport to="body">
    <div class="toast-container">
      <TransitionGroup name="toast-fade">
        <div v-for="t in toastState.items" :key="t.id" class="toast" :class="'toast-' + t.type">{{ t.text }}</div>
      </TransitionGroup>
    </div>
  </Teleport>
</template>

<script setup lang="ts">
import { toastState } from './toast';
</script>
