<template>
  <svg v-if="shape" class="sk-chart" :viewBox="`0 0 ${W} ${H}`" :height="H" preserveAspectRatio="none" role="img" aria-label="日线 K 线图">
    <line v-for="g in shape.grid" :key="g.yy" :x1="PAD" :y1="g.yy" :x2="W - PADR" :y2="g.yy" stroke="#262b31" stroke-width="1" />
    <text v-for="g in shape.grid" :key="`t${g.yy}`" :x="W - PADR + 4" :y="g.yy + 3" fill="#6f7782" font-size="9">{{ g.label }}</text>
    <g v-for="(c, i) in shape.candles" :key="i">
      <line :x1="c.x" :y1="c.yh" :x2="c.x" :y2="c.yl" :stroke="c.up ? '#4ade80' : '#ef5350'" stroke-width="1" />
      <rect :x="c.x - c.bw / 2" :y="c.bodyTop" :width="c.bw" :height="c.bodyH" :fill="c.up ? '#4ade80' : '#ef5350'" />
    </g>
    <path v-if="shape.sma20" :d="shape.sma20" fill="none" stroke="#facc15" stroke-width="1.2" opacity=".9" />
    <path v-if="shape.sma50" :d="shape.sma50" fill="none" stroke="#38bdf8" stroke-width="1.2" opacity=".9" />
  </svg>
  <div v-else class="sk-note">暂无日线数据</div>
</template>

<script setup lang="ts">
// 日线 K 线（纯 SVG 自绘，不引图表库）：蜡烛 + SMA20（黄）/ SMA50（蓝）+ 右侧价格刻度
import { computed } from 'vue';
import type { DailyBar } from '../../lib/stocks';

const props = defineProps<{ bars: DailyBar[]; sma20: (number | null)[]; sma50: (number | null)[] }>();

const W = 660;
const H = 190;
const PAD = 8;
const PADR = 46;

const shape = computed(() => {
  const cs = props.bars;
  if (!cs.length) return null;
  const vals: number[] = [];
  cs.forEach((c, i) => {
    vals.push(c.h, c.l);
    const a = props.sma20[i];
    if (a != null) vals.push(a);
    const b = props.sma50[i];
    if (b != null) vals.push(b);
  });
  const hi = Math.max(...vals);
  const lo = Math.min(...vals);
  const span = hi - lo || 1;
  const y = (v: number): number => PAD + ((hi - v) / span) * (H - PAD * 2);
  const bw = (W - PAD - PADR) / cs.length;
  const candles = cs.map((c, i) => {
    const x = PAD + i * bw + bw / 2;
    const yO = y(c.o);
    const yC = y(c.c);
    return {
      x,
      yh: y(c.h),
      yl: y(c.l),
      bodyTop: Math.min(yO, yC),
      bodyH: Math.max(1, Math.abs(yO - yC)),
      up: c.c >= c.o,
      bw: Math.max(1.4, bw * 0.64),
    };
  });
  const line = (arr: (number | null)[]): string => {
    let d = '';
    arr.forEach((v, i) => {
      if (v == null) return;
      const x = PAD + i * bw + bw / 2;
      d += `${d ? 'L' : 'M'}${x.toFixed(1)} ${y(v).toFixed(1)}`;
    });
    return d;
  };
  const grid = [0, 1, 2, 3, 4].map((g) => {
    const yy = PAD + ((H - PAD * 2) * g) / 4;
    return { yy, label: (hi - (span * g) / 4).toFixed(2) };
  });
  return { hi, lo, candles, sma20: line(props.sma20), sma50: line(props.sma50), grid };
});
</script>
