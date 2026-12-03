<template>
  <!-- hero 周收益条（需求 §3.5）：渐变底 + 7 天迷你趋势线 + 环比 chip + 跳转按钮 -->
  <div class="dash-hero" :class="week.profit < 0 ? 'a-bad' : ''">
    <div style="min-width:0" :title="`本周一 00:00 UTC 起 · 按 finance_daily 实际样本天求和（缺失日不摊平）`">
      <div class="lab">本周利润（{{ week.start }} 起 · 样本 {{ week.days }} 天）</div>
      <div class="big" :class="profitCls">{{ fmtMoney(week.profit) }}</div>
    </div>

    <!-- 7 天迷你趋势线（缺失日断点；少于 2 个有效点时显示占位） -->
    <div v-if="hasSpark" class="dash-spark">
      <svg viewBox="0 0 220 42" preserveAspectRatio="none">
        <line v-if="zeroY != null && zeroY > 2 && zeroY < 40" x1="2" :y1="zeroY" x2="218" :y2="zeroY"
          stroke="#3a424c" stroke-width="1" stroke-dasharray="3 3" />
        <path :d="sparkPath" fill="none" :stroke="sparkColor" stroke-width="2" stroke-linecap="round" />
        <circle v-for="p in sparkDots" :key="p.date" :cx="p.x" :cy="p.y" r="2.5"
          :fill="sparkColor"><title>{{ p.date }}：{{ fmtMoney(p.profit ?? 0) }}</title></circle>
      </svg>
    </div>

    <div class="cmp" :title="prevTitle">
      <template v-if="week.prevProfit == null">上周暂无数据</template>
      <template v-else>
        较上周 <b :class="week.profit >= week.prevProfit ? 'c-green' : 'c-red'">{{ diffPct }}</b>
        <span class="dim">（上周 {{ kfmt(week.prevProfit) }} · {{ week.prevDays }} 天）</span>
      </template>
    </div>
    <div class="spacer"></div>
    <button class="btn" @click="router.push('/finance')">经营数据 →</button>
  </div>
</template>

<script setup lang="ts">
// hero 周收益条（需求 §3.5，本项目独有）：接经营数据 finance_daily，比 tcm-ext 的混合记账口径更干净。
import { computed } from 'vue';
import { useRouter } from 'vue-router';
import { fmtMoney, kfmt } from '../../lib/utils/format';
import type { DashboardView } from '../../lib/app/dashboard';
import type { SparkPoint } from '../../lib/finance';

const props = defineProps<{ week: DashboardView['week']; spark: DashboardView['spark'] }>();
const router = useRouter();

const profitCls = computed(() => (props.week.profit > 0 ? 'c-green' : props.week.profit < 0 ? 'c-red' : ''));

const diffPct = computed(() => {
  const prev = props.week.prevProfit;
  if (prev == null) return '—';
  if (prev === 0) return '持平';
  const d = ((props.week.profit - prev) / Math.abs(prev)) * 100;
  return `${d >= 0 ? '+' : ''}${d.toFixed(1)}%`;
});
const prevTitle = computed(() =>
  props.week.prevProfit == null ? '上周无样本记录' : `环比 = (本周−上周)÷|上周|`);

// ── 迷你趋势线几何（SVG viewBox 220×42，等比缩放零测量） ──
const W = 220, H = 42, PAD = 4;

const validPts = computed(() =>
  props.spark.map((p, i) => ({ ...p, i })).filter((p) => p.profit != null) as (SparkPoint & { i: number })[]);
const hasSpark = computed(() => validPts.value.length >= 2);

const domain = computed(() => {
  const vals = validPts.value.map((p) => p.profit ?? 0);
  const min = Math.min(0, ...vals), max = Math.max(0, ...vals);
  return { min, max, span: max - min || 1 };
});
const xAt = (i: number) => PAD + (i / 6) * (W - 2 * PAD);
const yAt = (v: number) => PAD + (1 - (v - domain.value.min) / domain.value.span) * (H - 2 * PAD);

const sparkPath = computed(() => {
  let d = '';
  const pts = props.spark;
  for (let i = 0; i < pts.length - 1; i++) {
    const a = pts[i], b = pts[i + 1];
    if (a.profit == null || b.profit == null) continue; // 缺失日断线不插值（与经营数据图表同原则）
    d += `${d ? ' ' : ''}M${xAt(i).toFixed(1)},${yAt(a.profit).toFixed(1)} L${xAt(i + 1).toFixed(1)},${yAt(b.profit).toFixed(1)}`;
  }
  return d;
});
const sparkDots = computed(() =>
  validPts.value.map((p) => ({ date: p.date, profit: p.profit, x: xAt(p.i), y: yAt(p.profit ?? 0) })));
const zeroY = computed(() => (domain.value.min < 0 && domain.value.max > 0 ? yAt(0) : null));
const sparkColor = computed(() => (props.week.profit < 0 ? '#ef4444' : '#4ade80'));
</script>
