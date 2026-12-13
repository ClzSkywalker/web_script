<template>
  <div class="cd-kpis">
    <div v-for="c in cards" :key="c.k" class="ind-kpi cd-kpi" @click="c.k === '行业排名' && onRankClick()">
      <div class="k">{{ c.k }}</div>
      <div class="v" :class="{ small: c.small }" v-html="c.v"></div>
      <div class="d" :class="c.cls" v-html="c.d"></div>
    </div>
  </div>
  <div v-if="isMine && profile?.extended" class="cd-kpis five ext">
    <div v-for="c in extCards" :key="c.k" class="ind-kpi cd-kpi">
      <div class="k">{{ c.k }} <span class="chip ext mini" title="Extended 专属：他司不可得">EXT</span></div>
      <div class="v" :class="{ small: c.small }">{{ c.v }}</div>
      <div class="d">{{ c.d }}</div>
    </div>
  </div>
</template>

<script setup lang="ts">
import { computed } from 'vue';
import type { CompanyProfileDetail, IndustryCompany } from '../../lib/industry';
import type { RankInfo } from '../../lib/app/companyDetail';
import { fmtShort, fmtInt, fmtDateTimeAuto } from '../../lib/utils/format';

const props = defineProps<{
  profile: CompanyProfileDetail | null;
  local: IndustryCompany | null;
  rank: RankInfo;
  needSync: boolean;
  isMine: boolean;
}>();
const emit = defineEmits<{ 'go-industry': [] }>();
function onRankClick(): void { if (props.needSync || props.rank.rank == null) emit('go-industry'); }

const num = (v: number | null | undefined): string => (v == null ? '—' : fmtShort(v));

const cards = computed(() => {
  const p = props.profile, l = props.local, r = props.rank;
  const week = p?.incomeWeekly ?? l?.incomeWeekly ?? null;
  const delta = r.incomeDelta;
  const hired = p?.hired ?? l?.hired ?? null;
  const cap = p?.capacity ?? l?.capacity ?? null;
  const days = p?.daysOld ?? l?.daysOld ?? null;
  const created = p?.createdAt ?? null;
  return [
    { k: '周收入', v: num(week), d: props.needSync || delta == null ? '—（名录未同步）'
      : `${delta >= 0 ? '▲' : '▼'} ${fmtShort(Math.abs(delta))}（较上轮名录）`, cls: props.needSync || delta == null ? 'flat' : (delta >= 0 ? 'up' : 'down') },
    { k: '日收入', v: num(p?.incomeDaily ?? l?.incomeDaily ?? null), d: '≈ 周收入 ÷ 7', cls: 'flat' },
    { k: '周客户', v: fmtInt(p?.customersWeekly ?? l?.customersWeekly ?? null), d: '—', cls: 'flat' },
    { k: '日客户', v: fmtInt(p?.customersDaily ?? l?.customersDaily ?? null), d: '—', cls: 'flat' },
    { k: '在职 / 容量', v: hired == null ? '—' : `${hired} / ${cap ?? '—'}`,
      d: hired != null && cap != null && hired >= cap ? '<span class="badge b-green">满编</span>' : '未满编', cls: 'flat' },
    { k: '成立天数', v: days == null ? '—' : `${days} 天`, d: created ? `创建 ${fmtDateTimeAuto(created).slice(0, 10)}` : '—', cls: 'flat', small: true },
    { k: '行业排名', v: props.needSync || r.rank == null ? '<span class="dim">未同步</span>' : `#${r.rank} / ${r.total ?? '—'}`,
      d: props.needSync || r.rank == null
        ? '<span style="cursor:pointer" data-go="industry">先到行业分析同步 →</span>'
        : `P${r.pct ?? '—'} · 按周收入（本地名录）`, cls: 'neu' },
    { k: '招聘状态', v: `<span class="badge ${p?.applicationsAllowed ?? l?.applicationsAllowed ? 'b-green' : 'b-gray'}">${p?.applicationsAllowed ?? l?.applicationsAllowed ? '开放' : '关闭'}</span>`,
      d: 'applications_allowed', cls: 'flat', small: true },
  ];
});

const extCards = computed(() => {
  const e = props.profile?.extended;
  if (!e) return [];
  return [
    { k: '公司资金', v: num(e.funds), d: 'Extended 专属' },
    { k: '公司估值', v: num(e.value), d: 'Extended 专属', small: true },
    { k: '效率', v: e.efficiency ?? '—', d: '三指标之一' },
    { k: '人气', v: e.popularity ?? '—', d: '三指标之一' },
    { k: '环境', v: e.environment ?? '—', d: '环境不足最高扣 1/3 收入', small: true },
  ];
});
</script>
