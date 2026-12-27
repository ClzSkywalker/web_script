<template>
  <AppModal :open="open" :width="width" @close="emit('cancel')">
    <div class="panel-title">{{ title }}</div>
    <div class="gw-cf-text">{{ text }}</div>
    <div class="gw-modal-acts">
      <button class="btn" @click="emit('cancel')">{{ cancelText }}</button>
      <button class="btn" :class="danger ? 'btn-danger' : 'btn-pri'" @click="emit('ok')">{{ okText }}</button>
    </div>
  </AppModal>
</template>

<script setup lang="ts">
// 普照助手 · 通用确认框（复用 AppModal；取消/确认由调用方处理）
import AppModal from '../../components/AppModal.vue';

withDefaults(defineProps<{
  open: boolean;
  title: string;
  text: string;
  okText?: string;
  cancelText?: string;
  danger?: boolean;
  width?: string;
}>(), { okText: '确定', cancelText: '取消', danger: false, width: '400px' });

const emit = defineEmits<{ ok: []; cancel: [] }>();
</script>
