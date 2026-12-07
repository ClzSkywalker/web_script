<template>
  <div class="dash-two">
    <!-- 当天收入卡（个人账本，钱+物合并口径 D14；与公司卡不合并总计，防双计——D8） -->
    <div class="dash-card ov-income">
      <div class="hd"><span class="dot" style="background: var(--c-green)"></span>当天收入 · 个人账本
        <span class="meta">钱 + 物合并口径（D14）</span></div>
      <div class="big" :class="net >= 0 ? 'up' : 'down'" data-tip="D14：净额 = 收入合计 − 支出合计 =（现金收入 + 物品流入估值）−（现金支出 + 物品消耗估值 + 物品卖出估值），与经济收益页「净收益」同一个 buildReport.net，不是另算一套">{{ netSign }}${{ fmtShort(Math.abs(net)) }}</div>
      <div class="kv-rows">
        <div class="kv-row" data-tip="收入合计 = 现金收入 + 物品流入估值（D14 钱+物合并口径，与经济页结论带的「收入」同源）">
          <span class="l">收入合计</span><span class="r">${{ fmtShort(totalIn) }}</span>
        </div>
        <div class="kv-sub">现金 ${{ fmtShort(cashIn) }} · 物品流入 ${{ fmtShort(itemIn) }}</div>
        <div class="kv-row" data-tip="支出合计 = 现金支出 + 物品消耗估值 + 物品卖出估值（与经济页结论带的「支出」同源；物品卖出是换回现金的对冲项，卖出款在现金收入里）">
          <span class="l">支出合计</span><span class="r">${{ fmtShort(totalOut) }}</span>
        </div>
        <div class="kv-sub">现金 ${{ fmtShort(cashOut) }} · 物品消耗 ${{ fmtShort(itemConsume) }} · 物品卖出 ${{ fmtShort(itemTransfer) }}</div>
      </div>
      <div class="ov-comp" data-tip="构成条只画现金收入侧占比（物品流入没有分类科目）；净额看上面的大数字">
        <i v-for="seg in comp" :key="seg.label" :style="{ width: seg.pct + '%', background: seg.color }"></i>
        <i class="ov-comp-rest" :style="{ width: restPct + '%' }"></i>
      </div>
      <div class="ov-legend">
        <span v-for="seg in comp" :key="seg.label">
          <i class="dot" :style="{ background: seg.color }"></i>{{ seg.label }} <b>${{ fmtShort(seg.amount) }}</b>
        </span>
      </div>
      <div class="foot">
        含公司利润分成 ${{ fmtShort(companyShare) }}（D8） · 账本截至 {{ coveredClock }}
        <span v-if="stale" class="c-red">· ⚠ 账本可能断档，点 ⟳ 同步</span>
        · <RouterLink class="lk" to="/economy">账本明细 →</RouterLink>
      </div>
    </div>

    <!-- 公司收入卡（2026-12-07 用户裁定：只展示今日利润 / 今日营收 / 周滚动三项） -->
    <div class="dash-card ov-income ov-company">
      <div class="hd" data-tip="今日利润 / 今日营收来自经营数据日报 cols.profit / cols.income；周滚动来自公司数据 24h 缓存（profile.weekly_income），零新增请求"><span class="dot" style="background: var(--c-blue)"></span>公司收入 · {{ companyName }}
        <span class="meta">{{ companyDate ? `${companyDate} 日报落库` : '暂无落库日报' }}</span></div>
      <div class="co-hero">
        <span class="lab">今日利润</span>
        <div class="big" :class="profitValue < 0 ? 'down' : 'up'">${{ profitValue < 0 ? '−' : '' }}{{ fmtShort(Math.abs(profitValue)) }}</div>
      </div>
      <div class="co-stats">
        <div class="co-stat">
          <span class="l">今日营收</span>
          <span class="v">${{ fmtShort(companyRevenue) }}</span>
        </div>
        <div class="co-stat">
          <span class="l">周滚动</span>
          <span class="v">${{ fmtShort(officialWeekly) }}</span>
        </div>
      </div>
      <div class="foot"><RouterLink class="lk" to="/company-dashboard">公司仪表盘 →</RouterLink></div>
    </div>
  </div>
</template>

<script setup lang="ts">
// 收入区（双卡）：构成条为现金账收入侧占比（与经济页 .econ-pct-track 同语言），净额主数字另算（§7.4）。
// 「飞花净利」的减购买成本在净额口径里自然成立（买入在支出侧），构成条仍按收入侧毛额展示占比。
import { computed } from 'vue';
import { fmtShort, fmtClock } from '../../lib/utils/format';
import type { OverviewLocal } from '../../lib/app/overview';

const props = defineProps<{ v: OverviewLocal; stale?: boolean }>();

const inc = computed(() => props.v.income);
const net = computed(() => inc.value.net);
const netSign = computed(() => (net.value >= 0 ? '+' : '−'));
const cashIn = computed(() => inc.value.cashIn);
const cashOut = computed(() => inc.value.cashOut);
const itemIn = computed(() => inc.value.itemIn);
const itemConsume = computed(() => inc.value.itemConsume);
const itemTransfer = computed(() => inc.value.itemTransfer);
// 三行必须与主数字闭合：收入 − 支出 = net（同一个 buildReport.net）。
// 旧版只列现金 + 用「net − 现金净流」反推物品进项并钳零，物品消耗/卖出这一侧整块不显示，
// 于是「1.97m − 1.63m = +0.34m」和主数字「−2.75m」同框、差额无处可寻——那才是「看着不对」的来源。
const totalIn = computed(() => cashIn.value + itemIn.value);
const totalOut = computed(() => cashOut.value + itemConsume.value + itemTransfer.value);

const companyProfit = computed(() => inc.value.companyProfit);
// 未落库日报时 companyProfit 可能为 null，展示层按 0 处理（不造数据，只是空值的显示降级）
const profitValue = computed(() => companyProfit.value ?? 0);
const companyRevenue = computed(() => inc.value.companyRevenue);
const companyDate = computed(() => inc.value.companyDate);
const officialWeekly = computed(() => inc.value.officialWeekly);
const companyName = computed(() => inc.value.companyName || '当前公司');
const companyShare = computed(() => inc.value.companyIncomeDay);
const coveredClock = computed(() => {
  const ts = inc.value.coveredAt;
  // coveredAt 是 Unix **秒**，fmtClock 按秒收；此前多乘 1000 会显示成 5 万年后的月日
  return ts ? fmtClock(ts) : '—';
});

// 构成条：现金账收入侧 top5 + 其他（分类色用经济页 8 色序列的语义一致子集）
const CAT_COLORS: Record<string, string> = {
  abroad_sell: 'var(--cat-1)', crime: 'var(--cat-2)', company_profit: 'var(--cat-3)',
  job_pay: 'var(--cat-4)', wage: 'var(--cat-4)', mug: 'var(--cat-6)', trade_sell: 'var(--cat-8)',
};
const FALLBACK_COLORS = ['var(--cat-5)', 'var(--cat-7)', 'var(--cat-6)', 'var(--cat-8)'];

const comp = computed(() => {
  const rows = inc.value.categories
    .filter((r) => r.dir === 'in' && r.amount > 0)
    .sort((a, b) => b.amount - a.amount);
  const total = rows.reduce((s, r) => s + r.amount, 0);
  if (total <= 0) return [];
  const top = rows.slice(0, 5);
  let fb = 0;
  return top.map((r) => ({
    label: r.label,
    amount: r.amount,
    pct: Math.max(1, Math.round((r.amount / total) * 100)),
    color: CAT_COLORS[r.category] ?? FALLBACK_COLORS[fb++ % FALLBACK_COLORS.length],
  }));
});
const restPct = computed(() => Math.max(0, 100 - comp.value.reduce((s, r) => s + r.pct, 0)));
</script>
