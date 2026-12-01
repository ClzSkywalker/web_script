<template>
  <div class="dash-kpis">
    <div class="dk a-gold" title="公司星级（10 星制，每周日自动升降）· 每日按星级发放 job point">
      <div class="hd"><span class="dot"></span>星级</div>
      <div class="v c-gold">★×{{ k.rating }}</div>
      <div class="sub">{{ ratingSub }}</div>
    </div>
    <div class="dk a-green" :title="`当日毛收入（日报结算值）：${fmtMoney(k.dailyIncome)}`">
      <div class="hd"><span class="dot"></span>日收入</div>
      <div class="v">{{ kfmt(k.dailyIncome) }}</div>
      <div class="sub">日报结算值</div>
    </div>
    <div class="dk a-blue" :title="`近 7 天滚动收入：${fmtMoney(k.weeklyIncome)}（官方口径 = 最近 7 条日报之和）`">
      <div class="hd"><span class="dot"></span>周收入</div>
      <div class="v">{{ kfmt(k.weeklyIncome) }}</div>
      <div class="sub">近 7 天滚动合计</div>
    </div>
    <div class="dk a-pink" :title="capacityTip">
      <div class="hd"><span class="dot"></span>员工</div>
      <div class="v">{{ k.hired }}<span class="of">/{{ k.capacity || '?' }}</span></div>
      <div class="sub" :class="full ? 'c-green' : ''">{{ hiredSub }}</div>
    </div>
    <div class="dk a-yellow" :title="`公司金库资金：${fmtMoney(k.funds)}`">
      <div class="hd"><span class="dot"></span>公司资金</div>
      <div class="v">{{ kfmt(k.funds) }}</div>
      <div class="sub">公司金库</div>
    </div>
    <div class="dk a-blue" :title="metricTip('效率 = 官方全员平均效能（封顶 100%，超额员工会掩盖低效者）', k.efficiency)">
      <div class="hd"><span class="dot"></span>效率</div>
      <div class="v">{{ pct(k.efficiency) }}</div>
      <div class="sub">全员平均效能</div>
    </div>
    <div class="dk a-purple" :title="metricTip('人气 = 本公司周收入 ÷ 同类型最高周收入（排名参考，不影响收入）', k.popularity)">
      <div class="hd"><span class="dot"></span>人气</div>
      <div class="v">{{ pct(k.popularity) }}</div>
      <div class="sub">对标同类型最高</div>
    </div>
    <div class="dk a-teal" :title="metricTip('环境 = 休息室规模/员工数综合（吸毒/不活跃拉低）· 过低最多拉低收入 1/3', k.environment)">
      <div class="hd"><span class="dot"></span>环境</div>
      <div class="v">{{ pct(k.environment) }}</div>
      <div class="sub">休息室综合状况</div>
    </div>
  </div>
</template>

<script setup lang="ts">
// KPI 区（需求 §3.1，8 卡，2×4 栅格）。三指标展示 API 原值+%（决策 D4，F2 实测后调格式）；
// 缺字段显示 '—' 不造 0（需求 §5）。强调色经左缘光带+色点表达，数值保持白色主层级。
import { computed } from 'vue';
import { fmtMoney, kfmt } from '../../lib/utils/format';
import type { DashboardView } from '../../lib/app/dashboard';

const props = defineProps<{ k: DashboardView['kpis'] }>();

const full = computed(() => props.k.capacity > 0 && props.k.hired >= props.k.capacity);
const ratingSub = computed(() =>
  props.k.rating >= 10 ? '已达满星' : `上限 10 · 明日 +${props.k.rating} JP`);
const hiredSub = computed(() =>
  props.k.capacity > 0 ? (full.value ? '✓ 满员' : `可招 ${props.k.capacity - props.k.hired} 人`) : '容量未知');
const capacityTip = computed(() =>
  props.k.capacity > 0
    ? `在编 ${props.k.hired}/${props.k.capacity}${full.value ? '（满员）' : ''}`
    : `在编 ${props.k.hired} 人（容量未知）`);

/** 官方指标展示：缺字段 → '—'；有值 → 原值+%（F2 实测后可调整格式） */
function pct(v: number | null): string {
  return v == null ? '—' : `${v}%`;
}

function metricTip(base: string, v: number | null): string {
  return `${base} · 当前 API 原值：${v == null ? '缺字段' : v}（单位待实测确认）`;
}
</script>
