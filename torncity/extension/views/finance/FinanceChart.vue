<template>
  <div>
    <div class="toolbar" style="margin-bottom:4px">
      <button v-for="s in SERIES" :key="s.key" class="btn seg-btn" :class="{ 'seg-on': on[s.key] }"
        :title="`切换 ${s.label} 曲线`" @click="toggle(s.key)">
        <span class="dot" :style="{ background: s.color }"></span>{{ s.label }}
      </button>
      <span class="dim" style="font-size:11px">缺失日在图上断线（不插值）；悬停数据点查看当日完整数值</span>
    </div>
    <svg :viewBox="`0 0 ${W} ${H}`" class="fin-chart" role="img" aria-label="收益曲线图">
      <!-- 网格与 Y 轴刻度 -->
      <g v-for="(t, i) in yTicks" :key="'g' + i">
        <line :x1="PAD_L" :x2="W - PAD_R" :y1="t.y" :y2="t.y" stroke="#24282e" stroke-width="1"></line>
        <text :x="PAD_L - 6" :y="t.y + 3" :text-anchor="'end'" :font-size="10" :fill="DIM">{{ t.label }}</text>
      </g>
      <!-- 零基线（利润可正可负） -->
      <line v-if="y0Visible" :x1="PAD_L" :x2="W - PAD_R" :y1="yOf(0)" :y2="yOf(0)" stroke="#4b5563" stroke-width="1.5"></line>
      <!-- 曲线（缺失日断线：仅相邻日相连） -->
      <path v-for="s in activeSeries" :key="s.key" :d="pathD(s.key)" fill="none" :stroke="s.color" stroke-width="2"
        stroke-linejoin="round" stroke-linecap="round"></path>
      <!-- 数据点（title 悬停 = 当日全部数值） -->
      <circle v-for="(p, i) in points" :key="'p' + i" :cx="p.x" :cy="p.y" r="3"
        :fill="SERIES.find((s) => s.key === p.key)!.color" stroke="#10131a" stroke-width="1">
        <title>{{ pointTitle(p.row) }}</title>
      </circle>
      <!-- X 轴日期标签 -->
      <text v-for="(t, i) in xTicks" :key="'x' + i" :x="t.x" :y="H - 8" :text-anchor="t.anchor" :font-size="10" :fill="DIM">{{ t.label }}</text>
    </svg>
  </div>
</template>

<script setup lang="ts">
// 收益曲线图（需求 §6.2）：自建轻量 SVG 折线（不引组件库）；
// 默认利润单线，可叠加收入/工资/广告费/成本；X 按自然日跨度布点，断日即断线；
// 数据点 <title> 携带当日全部系列数值（含未勾选系列）。
import { computed, reactive } from 'vue';
import { kfmt, fmtMoney, fmtInt } from '../../lib/utils/format';
import type { FinanceRow } from '../../lib/modules/finance';

const props = defineProps<{ rows: FinanceRow[] }>(); // 升序

const W = 900, H = 280, PAD_L = 64, PAD_R = 16, PAD_T = 14, PAD_B = 26;
const PLOT_W = W - PAD_L - PAD_R, PLOT_H = H - PAD_T - PAD_B;
const DIM = 'var(--c-dim)';

const SERIES = [
  { key: 'profit', label: '利润', color: '#4ade80' },
  { key: 'income', label: '收入', color: '#60a5fa' },
  { key: 'wages', label: '工资', color: '#fbbf24' },
  { key: 'ad', label: '广告费', color: '#c084fc' },
  { key: 'cost', label: '成本', color: '#94a3b8' },
] as const;

type SeriesKey = typeof SERIES[number]['key'];
const on = reactive<Record<SeriesKey, boolean>>({ profit: true, income: false, wages: false, ad: false, cost: false });
const activeSeries = computed(() => SERIES.filter((s) => on[s.key]));

function toggle(key: SeriesKey) {
  on[key] = !on[key];
}

// 日期 → 自然日序号（跨度布点：缺日位置留白，断线可见）
const dayNum = (date: string) => Math.round(Date.parse(date + 'T00:00:00Z') / 86_400_000);
const firstDay = computed(() => (props.rows.length ? dayNum(props.rows[0].date) : 0));
const lastDay = computed(() => (props.rows.length ? dayNum(props.rows[props.rows.length - 1].date) : 0));
const xOf = (date: string) => {
  if (!props.rows.length) return PAD_L;
  const span = lastDay.value - firstDay.value;
  return PAD_L + (span ? ((dayNum(date) - firstDay.value) / span) * PLOT_W : PLOT_W / 2);
};

// Y 域：含 0 基线（利润可正可负），全零时给单位跨度
const yDomain = computed(() => {
  let vmax = 0, vmin = 0;
  for (const r of props.rows) {
    for (const s of activeSeries.value) {
      const v = r[s.key];
      if (v > vmax) vmax = v;
      if (v < vmin) vmin = v;
    }
  }
  if (vmax === vmin) { vmax = vmin + 1; }
  return { vmin, vmax };
});
const yOf = (v: number) => {
  const { vmin, vmax } = yDomain.value;
  return PAD_T + (1 - (v - vmin) / (vmax - vmin)) * PLOT_H;
};

const yTicks = computed(() => {
  const { vmin, vmax } = yDomain.value;
  return [0, 1 / 3, 2 / 3, 1].map((f) => {
    const v = vmax - f * (vmax - vmin);
    return { y: PAD_T + f * PLOT_H, label: kfmt(Math.round(v)) };
  });
});
const y0Visible = computed(() => yDomain.value.vmin < 0 && yDomain.value.vmax > 0);

/** 曲线 path：相邻自然日相连，断日分段（M…L…M…L…） */
function pathD(key: SeriesKey): string {
  let d = '';
  let prevDay: number | null = null;
  for (const r of props.rows) {
    const day = dayNum(r.date);
    const x = xOf(r.date), y = yOf(r[key]);
    if (prevDay === null || day - prevDay !== 1) d += `M${x.toFixed(1)} ${y.toFixed(1)}`;
    else d += ` L${x.toFixed(1)} ${y.toFixed(1)}`;
    prevDay = day;
  }
  return d;
}

interface ChartPoint { key: SeriesKey; x: number; y: number; row: FinanceRow }
const points = computed<ChartPoint[]>(() => {
  const out: ChartPoint[] = [];
  for (const r of props.rows) {
    for (const s of activeSeries.value) {
      out.push({ key: s.key, x: xOf(r.date), y: yOf(r[s.key]), row: r });
    }
  }
  return out;
});

/** 悬停：当日全部口径数值（含未勾选系列，需求 §6.2） */
function pointTitle(r: FinanceRow): string {
  return [
    r.date,
    `利润 ${fmtMoney(r.profit)}`,
    `收入 ${fmtMoney(r.income)}`,
    `工资 ${fmtMoney(r.wages)}`,
    `广告费 ${fmtMoney(r.ad)}`,
    `成本 ${fmtMoney(r.cost)}`,
    `产量 ${fmtInt(r.produced)} · 销量 ${fmtInt(r.sold)} · 库存 ${fmtInt(r.stock)}`,
    `单价 ${fmtMoney(r.price)} · 总效率 ${fmtInt(r.effectiveness)}`,
  ].join('\n');
}

const xTicks = computed(() => {
  if (!props.rows.length) return [];
  const span = lastDay.value - firstDay.value;
  if (span <= 0) {
    const x = xOf(props.rows[0].date);
    return [{ x, label: props.rows[0].date.slice(5), anchor: 'middle' as const }];
  }
  // 4 个等距刻度：首 / 1/3 / 2/3 / 尾
  const fr = [0, 1 / 3, 2 / 3, 1];
  const mid = (i: number) => i > 0 && i < fr.length - 1;
  return fr.map((f, i) => {
    const day = firstDay.value + Math.round(f * span);
    const label = new Date(day * 86_400_000).toISOString().slice(5);
    return { x: PAD_L + f * PLOT_W, label, anchor: mid(i) ? 'middle' as const : (i === 0 ? 'start' as const : 'end' as const) };
  });
});
</script>

<style scoped>
.fin-chart { width: 100%; height: auto; display: block; background: var(--c-card); border: 1px solid var(--c-border); border-radius: 8px; }
.seg-btn { padding: 3px 10px; font-size: 12px; }
.seg-btn .dot { display: inline-block; width: 8px; height: 8px; border-radius: 50%; margin-right: 5px; }
.seg-btn.seg-on { border-color: var(--c-accent); color: #fff; }
.seg-btn:not(.seg-on) { opacity: .55; }
</style>
