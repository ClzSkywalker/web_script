<template>
  <!-- 结论带（需求 §10.2 ②）：净收益 / 收入 / 支出 / 物品消耗 / 经常性覆盖，五格等宽一行排开 -->
  <div class="econ-kpi">
    <div class="ak money">
      <div class="k">净收益</div>
      <div class="v num" :class="r.net >= 0 ? 'pos' : 'neg'">{{ fmtShort(r.net) }}</div>
      <div class="p" title="净收益 = 钱包变化 + 存货变化。存货变动为正说明这期攒下了货（还没落袋），为负说明吃掉的比拿进来的多">收入 − 支出 · 存货变动 {{ fmtShort(r.itemNet) }}</div>
    </div>
    <div class="ak in">
      <div class="k">收入</div>
      <div class="v num pos">{{ fmtShort(r.cashIn + r.itemIn) }}</div>
      <div class="p">现金 {{ fmtShort(r.cashIn) }} · 物品流入 {{ fmtShort(r.itemIn) }}</div>
    </div>
    <div class="ak out">
      <div class="k">支出</div>
      <div class="v num neg">{{ fmtShort(r.spend) }}</div>
      <div class="p">现金 {{ fmtShort(r.cashOut) }} · 物品流出 {{ fmtShort(r.itemTransfer) }}</div>
    </div>
    <div class="ak use">
      <div class="k">物品消耗</div>
      <div class="v num">{{ fmtShort(r.itemConsume) }}</div>
      <div class="p" title="自用 / 损失掉的物品按当日市值计入支出">按市值 · 已计入支出</div>
    </div>
    <div class="ak cov">
      <div class="k">经常性覆盖</div>
      <div class="v">
        <span class="num" :class="covClass">{{ covText }}</span>
        <span class="badge" :class="covBadge.cls">{{ covBadge.text }}</span>
      </div>
      <div class="mini"><i :style="{ width: barWidth, background: covColor }"></i><span class="tick"></span></div>
      <div class="p" style="margin-top:3px" :title="'详细清单在页面底部的「经常性覆盖」卡片里'">
        净覆盖 {{ fmtShort(cov.net) }} · 被动 {{ fmtShort(cov.sumIn) }} / 维持 {{ fmtShort(cov.sumOut) }}
      </div>
    </div>
  </div>
</template>

<script setup lang="ts">
// 结论带（需求 §10.2 ②）：净收益 hero + 收入/支出/物品消耗 + 覆盖率三档
import { computed } from 'vue';
import { fmtShort } from '../../lib/utils/format';
import type { Recurring, Report } from '../../lib/economy';

// 经常性覆盖：数字全部来自 lib/economy/recurring.ts（页面底部的卡片同源），
// 结论带这里只显示结论，点不进——口径与明细都在那张卡上。
const props = defineProps<{ report: Report; recurring: Recurring | null }>();
const r = computed(() => props.report);
const cov = computed<Recurring>(() => props.recurring ?? {
  days: 31, coverDays: 0, income: [], cost: [], sumIn: 0, sumOut: 0, pct: null, net: 0, gap: 0, suggestions: [],
});

const covClass = computed(() => {
  const c = cov.value.pct;
  if (c == null) return '';
  return c >= 1.2 ? 'pos' : c >= 0.8 ? 'warn' : 'neg';
});

const barWidth = computed(() => {
  const c = cov.value.pct ?? 0;
  return Math.min(100, Math.max(0, (c / 1.5) * 100)) + '%';
});

const covColor = computed(() => {
  const c = cov.value.pct ?? 0;
  return c >= 1.2 ? 'var(--c-green)' : c >= 0.8 ? 'var(--c-yellow)' : 'var(--c-red)';
});

const covText = computed(() => {
  if (cov.value.sumIn <= 0) return '—';
  const c = cov.value.pct;
  return c == null ? '—' : Math.round(c * 100) + '%';
});

const covBadge = computed(() => {
  const c = cov.value.pct;
  if (cov.value.sumIn <= 0) return { text: '本期无经常性收入', cls: 'b-gray' };
  if (c == null) return { text: '无经常性支出', cls: 'b-gray' };
  if (c >= 1.2) return { text: '覆盖有余', cls: 'b-green' };
  if (c >= 0.8) return { text: '基本打平', cls: 'b-yellow' };
  return { text: '入不敷出', cls: 'b-red' };
});
</script>
