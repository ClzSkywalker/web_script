<template>
  <svg viewBox="0 0 320 96" preserveAspectRatio="none" role="img" :aria-label="ariaLabel">
    <path v-if="d" :d="d" fill="none" :stroke="stroke" stroke-width="1.6"></path>
    <circle v-for="(p, i) in solidDots" :key="`d${i}`" :cx="p.x" :cy="p.y" r="2" :fill="stroke"></circle>
    <circle v-for="(p, i) in gapDots" :key="`g${i}`" :cx="p.x" cy="86" r="2.5" fill="none" stroke="#8a919b" stroke-dasharray="2 2"></circle>
    <text v-for="t in ticks" :key="t.text" :x="t.x" y="92" fill="#8a919b" font-size="9" :text-anchor="t.anchor">{{ t.text }}</text>
  </svg>
</template>

<script setup lang="ts">
import { computed } from 'vue';

const props = defineProps<{ values: Array<number | null>; labels: string[]; neutral?: boolean; ariaLabel?: string }>();

const W = 320, H = 96, PAD_L = 4, PAD_R = 4, PAD_T = 8, PAD_B = 18;
const n = () => props.values.length;
const nums = () => props.values.filter((v): v is number => v != null && Number.isFinite(v));
const min = computed(() => (nums().length ? Math.min(...nums()) : 0));
const max = computed(() => (nums().length ? Math.max(...nums()) : 1));
const span = computed(() => (max.value - min.value || 1));

const x = (i: number): number => PAD_L + (i * (W - PAD_L - PAD_R)) / Math.max(1, n() - 1);
const y = (v: number): number => PAD_T + (1 - (v - min.value) / span.value) * (H - PAD_T - PAD_B);

const stroke = computed(() => {
  if (props.neutral) return '#38bdf8';
  const first = props.values.find((v) => v != null);
  const last = [...props.values].reverse().find((v) => v != null);
  return last != null && first != null && last >= first ? '#4ade80' : '#ef4444';
});

const d = computed(() => {
  let out = '';
  let started = false;
  props.values.forEach((v, i) => {
    if (v == null) { started = false; return; }
    out += `${started ? 'L' : 'M'}${x(i).toFixed(1)} ${y(v).toFixed(1)} `;
    started = true;
  });
  return out.trim();
});

const solidDots = computed(() => props.values
  .map((v, i) => (v == null ? null : { x: x(i), y: y(v) }))
  .filter((p): p is { x: number; y: number } => p != null));

const gapDots = computed(() => props.values
  .map((v, i) => (v == null ? { x: x(i), y: 0 } : null))
  .filter((p): p is { x: number; y: number } => p != null));

const ticks = computed(() => {
  const last = props.labels.length - 1;
  const idx = [...new Set([0, Math.floor(last / 2), last])].filter((i) => i >= 0);
  return idx.map((i) => ({
    x: x(i),
    text: props.labels[i] ?? '',
    anchor: i === 0 ? 'start' : i === last ? 'end' : 'middle',
  }));
});
</script>
