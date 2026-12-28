<template>
  <div class="page sk-page">
    <div class="page-head">
      <div>
        <div class="panel-title" style="font-size:15px">股票 <span class="dim" style="font-size:11.5px;font-weight:400">Stocks</span></div>
        <div class="dim" style="font-size:11.5px">机制解释 · 买卖指南 · 收益块机会排行 · 我的持仓 · 价格统计与回测</div>
      </div>
    </div>

    <div class="sk-statusbar">
      <span>行情截至 <b>{{ marketTime }}</b></span><span class="sep">·</span>
      <span title="门槛 = 你设定的机会成本（手填或银行有效 APR）">门槛 <b>{{ hurdleText }}</b></span><span class="sep">·</span>
      <span>银行：<b>{{ bankText }}</b></span><span class="sep">·</span>
      <span>{{ valuationSummary }}</span>
      <span class="sp"></span>
      <button class="btn btn-sm" @click="valOpen = true">估值参数</button>
      <button class="btn btn-sm" :disabled="st.marketLoading" @click="onRefresh">{{ st.marketLoading ? '刷新中…' : '⟳ 刷新' }}</button>
    </div>

    <div class="sk-tabs">
      <button v-for="t in TABS" :key="t.key" class="sk-tab" :class="{ on: st.tab === t.key }" @click="st.setTab(t.key)">
        {{ t.label }}<span v-if="t.key === 'my' && hasClaim" class="sk-dot" title="有分红可领"></span>
      </button>
    </div>

    <GuideTab v-if="st.tab === 'guide'" />
    <MarketTab v-else-if="st.tab === 'market'" @open-valuation="valOpen = true" />
    <MyTab v-else-if="st.tab === 'my'" />
    <ResearchTab v-else @open-valuation="valOpen = true" />

    <StockDrawer @open-valuation="valOpen = true" />
    <ValuationModal :open="valOpen" @close="valOpen = false" />
  </div>
</template>

<script setup lang="ts">
// 股票页壳（#/stocks）：页头 + 状态条 + 4 个页签 + 抽屉 + 估值弹窗
// 口径与信息架构：docs/股票/需求文档.md §3 / §4；数据与动作全在 lib/stores/stocks.ts。
import { computed, onMounted, ref } from 'vue';
import { useStocksStore } from '../lib/stores/stocks';
import { fmtClock } from '../lib/utils/format';
import GuideTab from './stocks/GuideTab.vue';
import MarketTab from './stocks/MarketTab.vue';
import MyTab from './stocks/MyTab.vue';
import ResearchTab from './stocks/ResearchTab.vue';
import StockDrawer from './stocks/StockDrawer.vue';
import ValuationModal from './stocks/ValuationModal.vue';
import { usd } from './stocks/format';

const TABS = [
  { key: 'guide', label: '指南' },
  { key: 'market', label: '市场' },
  { key: 'my', label: '我的' },
  { key: 'research', label: '研究' },
] as const;

const st = useStocksStore();
const valOpen = ref(false);

onMounted(() => {
  void st.init();
});

const marketTime = computed(() => {
  if (!st.marketAt) return '—';
  return `${fmtClock(st.marketAt / 1000, 0)} TCT${st.marketFresh ? '' : '（旧值）'}`;
});
const hurdleText = computed(() => {
  if (st.hurdleSource === 'bank' && st.bankHurdle) {
    return `银行 ${st.bankHurdle.effectiveAprPct.toFixed(2)}%（${st.bankHurdle.days} 天）`;
  }
  if (st.config.thresholdMode === 'bank') return `手填 ${st.hurdlePct.toFixed(1)}%（银行利率未取到，已回退）`;
  return `手填 ${st.hurdlePct.toFixed(1)}%`;
});
const bankText = computed(() => {
  const b = st.bankHurdle;
  if (!b) return '—';
  return `${b.baseRatePct}% → ${b.effectiveAprPct.toFixed(2)}%（merit ${st.effectiveMerits}${st.effectiveHasTci ? ' · TCI' : ''}）`;
});
const valuationSummary = computed(() => `估值：能量 ${usd(st.effectiveValuation.energyPer100)}/100e · 物品折价 ${st.effectiveValuation.itemDiscountPct}%`);
const hasClaim = computed(() => st.keyState === 'limited' && st.summary.claimable.length > 0);

function onRefresh(): void {
  void st.refreshAll();
}
</script>
