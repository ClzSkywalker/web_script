<template>
  <svg v-if="shape" class="sk-chart" :viewBox="`0 0 ${W} ${H}`" :height="H" preserveAspectRatio="none" role="img" aria-label="回测净值曲线">
    <path :d="shape.area" fill="#38bdf8" opacity=".10" />
    <path :d="shape.line" fill="none" stroke="#38bdf8" stroke-width="1.6" />
  </svg>
  <div v-else class="sk-note">暂无回测结果</div>
</template>

<script setup lang="ts">
// 回测净值曲线（纯 SVG）：y 为逐日等权累计净值（起点 1）
import { computed } from 'vue';

const props = defineProps<{ points: { t: number; v: number }[] }>();

const W = 640;
const H = 96;
const PAD = 6;

const shape = computed(() => {
  const pts = props.points;
  if (pts.length < 2) return null;
  const vs = pts.map((p) => p.v);
  const hi = Math.max(...vs) * 1.01;
  const lo = Math.min(...vs) * 0.99;
  const span = hi - lo || 1;
  const coords = pts.map((p, i) => {
    const x = PAD + (i / (pts.length - 1)) * (W - PAD * 2);
    const y = H - PAD - ((p.v - lo) / span) * (H - PAD * 2);
    return `${x.toFixed(1)} ${y.toFixed(1)}`;
  });
  const line = coords.map((c, i) => `${i ? 'L' : 'M'}${c}`).join(' ');
  return { line, area: `${line} L${W - PAD} ${H - PAD} L${PAD} ${H - PAD} Z` };
});
</script>
