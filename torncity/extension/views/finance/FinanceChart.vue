<template>
  <div>
    <div class="toolbar" style="margin-bottom:4px">
      <button v-for="s in SERIES" :key="s.key" class="btn seg-btn" :class="{ 'seg-on': on[s.key] }"
        :title="`切换 ${s.label} 曲线`" @click="toggle(s.key)">
        <span class="dot" :style="{ background: s.color }"></span>{{ s.label }}
      </button>
      <span class="dim" style="font-size:11px">缺失日在图上断线（不插值）；悬停图表出现竖线，吸附到最近数据点并给出当日全部数值</span>
    </div>
    <div ref="wrapEl" class="fin-chart-wrap">
      <svg ref="svgEl" :viewBox="`0 0 ${W} ${H}`" class="fin-chart" role="img" aria-label="收益曲线图"
        @pointermove="onPointer" @pointerdown="onPointer" @pointerleave="onLeave" @pointercancel="clearHover">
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
        <!-- 数据点（悬停由竖线吸附，数值走弹窗，故不再挂原生 title） -->
        <circle v-for="(p, i) in points" :key="'p' + i" :cx="p.x" :cy="p.y" r="3"
          :fill="SERIES.find((s) => s.key === p.key)!.color" stroke="#10131a" stroke-width="1"></circle>
        <!-- 悬停：竖线钉在吸附点的 X 上，该日所有激活系列的点放大 -->
        <g v-if="hover">
          <line class="fin-cross" :x1="hover.x" :x2="hover.x" :y1="PAD_T" :y2="H - PAD_B"></line>
          <circle v-for="s in activeSeries" :key="'hv' + s.key" :cx="hover.x" :cy="yOf(hover.row[s.key])"
            r="4.5" :fill="s.color" stroke="#10131a" stroke-width="1.5"></circle>
        </g>
        <!-- X 轴日期标签 -->
        <text v-for="(t, i) in xTicks" :key="'x' + i" :x="t.x" :y="H - 8" :text-anchor="t.anchor" :font-size="10" :fill="DIM">{{ t.label }}</text>
      </svg>
      <!-- 悬停弹窗：当日全部系列（未勾选的降为灰，仍可读）+ 产量/销量/库存/单价/效率 -->
      <div v-if="hover" ref="tipEl" class="fin-tip" :style="tipStyle">
        <div class="fin-tip-date">{{ hover.row.date }}</div>
        <div v-for="s in SERIES" :key="'t' + s.key" class="fin-tip-row" :class="{ off: !on[s.key] }">
          <i :style="{ background: s.color }"></i>
          <span class="k">{{ s.label }}</span>
          <span class="v">{{ fmtMoney(hover.row[s.key]) }}</span>
        </div>
        <div class="fin-tip-meta">产量 {{ fmtInt(hover.row.produced) }} · 销量 {{ fmtInt(hover.row.sold) }} · 库存 {{ fmtInt(hover.row.stock) }}</div>
        <div class="fin-tip-meta">单价 {{ fmtMoney(hover.row.price) }} · 总效率 {{ fmtInt(hover.row.effectiveness) }}</div>
      </div>
    </div>
  </div>
</template>

<script setup lang="ts">
// 收益曲线图（需求 §6.2）：自建轻量 SVG 折线（不引组件库）；
// 默认利润单线，可叠加收入/工资/广告费/成本；X 按自然日跨度布点，断日即断线；
// 悬停出竖线 + 弹窗：竖线不跟鼠标自由移动，而是钉在「离鼠标最近的数据点」的 X 上（逐点跳动），
// 弹窗给该日全部系列数值（未勾选系列降灰显示，仍可读）+ 产量/销量/库存/单价/效率。
import { computed, nextTick, onMounted, onUnmounted, reactive, ref, watch } from 'vue';
import { kfmt, fmtMoney, fmtInt } from '../../lib/utils/format';
import type { FinanceRow } from '../../lib/finance';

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
  hover.value = null;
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

// ── 悬停：竖线吸附最近数据点 + 弹窗 ──────────────────────────────
const svgEl = ref<SVGSVGElement | null>(null);
const tipEl = ref<HTMLElement | null>(null);
const hover = ref<ChartPoint | null>(null);
// 弹窗先透明，等量到实际尺寸、钳进图内之后才显形（避免首帧闪在左上角）
const tipStyle = ref<Record<string, string>>({});

/** 鼠标位置 → 图上最近的数据点（2D 最近：多曲线时取离鼠标最近的那颗点，竖线跟它走） */
function onPointer(ev: PointerEvent) {
  const svg = svgEl.value;
  if (!svg || !points.value.length) return;
  const rect = svg.getBoundingClientRect();
  if (!rect.width || !rect.height) return;
  const x = ((ev.clientX - rect.left) / rect.width) * W;
  const y = ((ev.clientY - rect.top) / rect.height) * H;
  if (x < PAD_L || x > W - PAD_R || y < PAD_T || y > H - PAD_B) { hover.value = null; return; }
  let best: ChartPoint | null = null;
  let bestD = Infinity;
  for (const p of points.value) {
    const dx = p.x - x, dy = p.y - y;
    const d = dx * dx + dy * dy;
    if (d < bestD) { bestD = d; best = p; }
  }
  hover.value = best;
  void placeTip();
}

/** 弹窗贴着吸附点摆：右边放不下翻到左边，上下越界夹回图内 */
async function placeTip() {
  await nextTick();
  const svg = svgEl.value, tip = tipEl.value;
  if (!svg || !tip || !hover.value) return;
  const sr = svg.getBoundingClientRect();
  const tr = tip.getBoundingClientRect();
  const px = (hover.value.x / W) * sr.width;
  const py = (hover.value.y / H) * sr.height;
  let left = px + 14;
  if (left + tr.width > sr.width - 4) left = px - tr.width - 14;
  left = Math.max(4, Math.min(left, sr.width - tr.width - 4));
  let top = py - tr.height / 2;
  top = Math.max(4, Math.min(top, sr.height - tr.height - 4));
  tipStyle.value = { left: `${Math.round(left)}px`, top: `${Math.round(top)}px`, opacity: '1' };
}

/** 鼠标移出图外收起；触屏点选后保留（下一次点击换点），否则抬手就消失没得看 */
function onLeave(ev: PointerEvent) {
  if (ev.pointerType && ev.pointerType !== 'mouse') return;
  hover.value = null;
}

/** 收起弹窗（触屏滚动会 pointercancel，也要收） */
function clearHover() {
  hover.value = null;
}

/** 点在图外任意处 → 收起（触屏弹窗没有 pointerleave 可依靠） */
function onDocPointerDown(ev: PointerEvent) {
  const svg = svgEl.value;
  if (hover.value && svg && !svg.contains(ev.target as Node)) hover.value = null;
}
onMounted(() => document.addEventListener('pointerdown', onDocPointerDown, true));
onUnmounted(() => document.removeEventListener('pointerdown', onDocPointerDown, true));

watch(() => props.rows, () => { hover.value = null; });

const xTicks = computed(() => {
  if (!props.rows.length) return [];
  const span = lastDay.value - firstDay.value;
  if (span <= 0) {
    const x = xOf(props.rows[0].date);
    return [{ x, label: props.rows[0].date.slice(5, 10), anchor: 'middle' as const }];
  }
  // 4 个等距刻度：首 / 1/3 / 2/3 / 尾
  const fr = [0, 1 / 3, 2 / 3, 1];
  const mid = (i: number) => i > 0 && i < fr.length - 1;
  return fr.map((f, i) => {
    const day = firstDay.value + Math.round(f * span);
    const label = new Date(day * 86_400_000).toISOString().slice(5, 10);   // 只到日：MM-DD
    return { x: PAD_L + f * PLOT_W, label, anchor: mid(i) ? 'middle' as const : (i === 0 ? 'start' as const : 'end' as const) };
  });
});
</script>

<style scoped>
.fin-chart-wrap { position: relative; }
.fin-chart { width: 100%; height: auto; display: block; background: var(--c-card); border: 1px solid var(--c-border); border-radius: 8px; }
/* 悬停竖线：细虚线，压在曲线之上、数据点之下 */
.fin-cross { stroke: #6b7684; stroke-width: 1; stroke-dasharray: 3 3; }
/* 悬停弹窗：不吃鼠标事件，否则竖线会跟着弹窗边缘抖 */
.fin-tip { position: absolute; z-index: 2; min-width: 156px; max-width: 240px; padding: 7px 9px; opacity: 0;
  background: #14171c; border: 1px solid #333a43; border-radius: 6px; box-shadow: 0 6px 18px #0008;
  font-size: 11px; line-height: 1.55; pointer-events: none; transition: opacity .08s; }
.fin-tip-date { color: #fff; font-weight: 700; margin-bottom: 3px; }
.fin-tip-row { display: flex; align-items: center; gap: 6px; white-space: nowrap; }
.fin-tip-row i { width: 7px; height: 7px; border-radius: 50%; flex: 0 0 auto; }
.fin-tip-row .k { color: var(--c-dim); }
.fin-tip-row .v { margin-left: auto; color: var(--c-text); font-variant-numeric: tabular-nums; }
.fin-tip-row.off { opacity: .45; }
.fin-tip-meta { margin-top: 4px; padding-top: 4px; border-top: 1px dashed #2a3038; color: var(--c-dim); white-space: nowrap; font-size: 10px; }
.seg-btn { padding: 3px 10px; font-size: 12px; }
.seg-btn .dot { display: inline-block; width: 8px; height: 8px; border-radius: 50%; margin-right: 5px; }
.seg-btn.seg-on { border-color: var(--c-accent); color: #fff; }
.seg-btn:not(.seg-on) { opacity: .55; }
</style>
