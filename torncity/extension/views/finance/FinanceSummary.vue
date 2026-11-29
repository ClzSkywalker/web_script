<template>
  <div>
    <div class="card">
      <div class="panel-title">区间合计 <span class="dim" style="font-weight:400;font-size:12px">· {{ s.days }} 天</span></div>
      <div class="kpi-grid">
        <div class="kpi"><div class="l">收入</div><div class="v" :title="exact(s.totals.income)">{{ kfmt(s.totals.income) }}</div></div>
        <div class="kpi"><div class="l">工资</div><div class="v" :title="exact(s.totals.wages)">{{ kfmt(s.totals.wages) }}</div></div>
        <div class="kpi"><div class="l">广告费</div><div class="v" :title="exact(s.totals.ad)">{{ kfmt(s.totals.ad) }}</div></div>
        <div class="kpi"><div class="l">成本</div><div class="v" :title="exact(s.totals.cost)">{{ kfmt(s.totals.cost) }}</div></div>
        <div class="kpi"><div class="l">利润</div><div class="v" :class="profitCls(s.totals.profit)" :title="exact(s.totals.profit)">{{ kfmt(s.totals.profit) }}</div></div>
        <div class="kpi"><div class="l">产量</div><div class="v" :title="exact(s.totals.produced)">{{ fmtInt(s.totals.produced) }}</div></div>
        <div class="kpi"><div class="l">销量</div><div class="v" :title="exact(s.totals.sold)">{{ fmtInt(s.totals.sold) }}</div></div>
      </div>
    </div>
    <div class="card">
      <div class="panel-title">日均与综合 <span class="dim" style="font-weight:400;font-size:12px">· 按实际样本 {{ s.days }} 天平均，缺失日不摊平</span></div>
      <div class="kpi-grid">
        <div class="kpi"><div class="l">日均收入</div><div class="v" :title="exact(s.avgs.income)">{{ kfmt(s.avgs.income) }}</div></div>
        <div class="kpi"><div class="l">日均利润</div><div class="v" :class="profitCls(s.avgs.profit)" :title="exact(s.avgs.profit)">{{ kfmt(s.avgs.profit) }}</div></div>
        <div class="kpi"><div class="l">日均销量</div><div class="v" :title="exact(s.avgs.sold)">{{ fmtInt(s.avgs.sold) }}</div></div>
        <div class="kpi"><div class="l">总效率均值</div><div class="v">{{ fmtInt(s.avgEffectiveness) }}</div></div>
        <div class="kpi"><div class="l">加权单价</div><div class="v" title="Σ(单价×销量)÷Σ销量，区间口径">{{ fmtMoney(s.weightedPrice) }}</div></div>
        <div class="kpi"><div class="l">利润率</div><div class="v">{{ s.profitRate == null ? '—' : (s.profitRate * 100).toFixed(1) + '%' }}</div></div>
        <div class="kpi"><div class="l">最高利润日</div><div class="v c-green" v-if="s.bestDay" :title="fmtMoney(s.bestDay.profit)">{{ s.bestDay.date.slice(5) }}</div><div class="v dim" v-else>—</div></div>
        <div class="kpi"><div class="l">最低利润日</div><div class="v c-red" v-if="s.worstDay" :title="fmtMoney(s.worstDay.profit)">{{ s.worstDay.date.slice(5) }}</div><div class="v dim" v-else>—</div></div>
        <div class="kpi"><div class="l">最新库存</div><div class="v">{{ fmtInt(s.latestStock) }}</div></div>
      </div>
    </div>
  </div>
</template>

<script setup lang="ts">
// 汇总区（需求 §7）：区间合计 + 日均（÷ 实际样本天数）+ 加权单价/利润率/最高最低利润日/最新库存。
// 数值用 kfmt 紧凑显示，完整精确值放 title 悬停。
import { computed } from 'vue';
import { kfmt, fmtInt, fmtMoney } from '../../lib/utils/format';
import { summarize, type FinanceRow, type FinanceSummary } from '../../lib/modules/finance';

const props = defineProps<{ rows: FinanceRow[] }>();
const s = computed<FinanceSummary>(() => summarize(props.rows));
const exact = (v: number) => fmtMoney(v);

function profitCls(v: number): string {
  return v > 0 ? 'c-green' : v < 0 ? 'c-red' : '';
}
</script>
