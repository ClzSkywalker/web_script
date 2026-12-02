<!-- 数值条件输入：空 = 不限（灰字提示，直接打字即可），填了出现 × 一键回不限；支持 50k / 1.2m -->
<template>
  <span class="numfield">
    <input
      class="in"
      :style="{ width }"
      inputmode="numeric"
      :value="text"
      placeholder="不限"
      @input="onInput"
      @blur="normalize"
    >
    <button
      v-if="modelValue != null"
      class="numfield-x"
      type="button"
      title="清空 = 不限"
      @click="emit('update:modelValue', null)"
    >×</button>
    <span v-if="suffix" class="numfield-sfx">{{ suffix }}</span>
  </span>
</template>

<script setup lang="ts">
import { ref, watch } from 'vue';
import { parseNum } from '../../lib/utils/format';

const props = withDefaults(defineProps<{ modelValue: number | null; width?: string; suffix?: string }>(), {
  width: '64px',
  suffix: '',
});
const emit = defineEmits<{ (e: 'update:modelValue', v: number | null): void }>();

const text = ref(props.modelValue == null ? '' : String(props.modelValue));

// 外部改值（预设、重置）时才回写文本；打字过程中 text 已经是最新，不打断光标
watch(() => props.modelValue, (v) => {
  if (parseNum(text.value) !== v) text.value = v == null ? '' : String(v);
});

function onInput(e: Event): void {
  text.value = (e.target as HTMLInputElement).value;
  emit('update:modelValue', parseNum(text.value));
}

/** 失焦把 50k 写法回显成真实数值，避免"看着填了 50k、其实是 50000"的歧义 */
function normalize(): void {
  if (props.modelValue != null) text.value = String(props.modelValue);
}
</script>

<style scoped>
.numfield { display: inline-flex; align-items: center; gap: 2px; }
.numfield input { padding-right: 14px; }
.numfield-x {
  margin-left: -16px; width: 14px; height: 14px; padding: 0; border: 0; border-radius: 50%;
  background: transparent; color: var(--c-dim); font-size: 12px; line-height: 1; cursor: pointer;
}
.numfield-x:hover { color: var(--c-text); background: var(--c-line); }
.numfield-sfx { color: var(--c-dim); font-size: 11px; }
</style>
