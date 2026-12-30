<template>
  <span class="d-money" :title="title">
    <span class="cur">$</span>
    <input ref="el" class="d-money-in" type="text" inputmode="decimal" autocomplete="off" spellcheck="false"
      :value="buf" :placeholder="placeholder"
      @focus="onFocus" @input="onInput" @change="onCommit" @blur="onBlur" @keydown.enter="onEnter">
  </span>
</template>

<script setup lang="ts">
// 金额输入框（v0.26 修复：键入中间态被父页每秒心跳重渲染重置）。
// 根因：扫货页状态行每秒刷 store.now/liveStats，整页随之重渲染；父模板 :value 受控绑定会把
// vnode 上的旧格式化值回写进 DOM，抹掉用户正在键入的文本。抽成本组件后，键入缓冲（buf）在
// 组件内部，父页重渲染时 props.value 未变 → 本组件跳过重渲染，键入不再被打断。
// 提交口径不变（D20 即时生效）：失焦 / 回车时才解析提交，支持 40000 / 40,000 / 40k / 4万 / 4w / 0.5m；
// 键入过程不写库，避免 '40k' 的中间态被解析成脏值。
import { ref, watch } from 'vue';
import { fmtMoneyInput, parseMoneyInput } from '../../lib/utils/money';

const props = defineProps<{ value: number; placeholder?: string; title?: string }>();
const emit = defineEmits<{ commit: [v: number] }>();

const buf = ref(fmtMoneyInput(props.value));
const focused = ref(false);

function onFocus(): void { focused.value = true; }
function onInput(ev: Event): void { buf.value = (ev.target as HTMLInputElement).value; }
function onCommit(ev: Event): void {
  const input = ev.target as HTMLInputElement;
  const v = parseMoneyInput(input.value);
  buf.value = fmtMoneyInput(v);
  focused.value = false;
  emit('commit', v);
}
function onBlur(ev: Event): void {
  // change 事件已在值变化时提交过（浏览器先 change 后 blur）；这里兜住「值变了但 change 未触发」的路径
  if (focused.value) onCommit(ev);
}
function onEnter(ev: Event): void {
  (ev.target as HTMLInputElement).blur();
}
watch(() => props.value, (v) => {
  if (!focused.value) buf.value = fmtMoneyInput(v);
});
</script>

<style scoped>
.d-money { display: inline-flex; align-items: center; gap: 2px; border: 1px solid var(--c-border); border-radius: 6px; padding: 0 7px; }
.d-money .cur { color: var(--c-dim); font-size: 12px; }
.d-money-in { width: 112px; border: 0; background: transparent; color: inherit; padding: 4px 2px; font: inherit; font-size: 12.5px; }
.d-money-in:focus { outline: none; }
</style>
