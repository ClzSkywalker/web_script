<template>
  <!-- 公司信息卡 + 统计概览卡（需求 §3.2/§3.3；两列自适应） -->
  <div class="dash-card">
    <div class="hd"><span class="dot" style="background:var(--c-blue)"></span>公司信息</div>
    <div style="font-size:15px;font-weight:700;color:#fff;margin-bottom:6px" class="u-ellipsis" :title="info.name">
      {{ info.name || '—' }}
    </div>
    <div style="margin-bottom:10px">
      <span class="dash-chip" :title="typeName">{{ typeName }}</span>
    </div>
    <div class="dash-kv-grid">
      <div class="dash-kv"><div class="l">公司天数</div><div class="v">{{ fmtInt(info.daysOld) }} 天</div></div>
      <div class="dash-kv" title="可用训练次数（每日按星级发放，上限 20 次/天）">
        <div class="l">可用训练</div><div class="v">{{ info.trains ?? '—' }} 次</div>
      </div>
      <div class="dash-kv"><div class="l">广告预算</div><div class="v">{{ kfmt(info.adBudget) }}</div></div>
    </div>
  </div>

  <div class="dash-card">
    <div class="hd"><span class="dot" style="background:var(--c-gold,#fbbf24)"></span>统计概览</div>
    <div class="bar-row" title="Σ 全员 effectiveness.total ÷ 人数（本地口径质量分；与官方『效率』同源不同算法）">
      <span class="l">平均效能</span><span class="r">{{ stats.avgEffectiveness.toFixed(0) }}</span>
    </div>
    <div class="dash-bar" style="margin-bottom:10px"><i :style="{ width: effBarPct + '%', background: effGradient }"></i></div>
    <div class="bar-row" title="24h 内有游戏动作的员工 / 编制容量">
      <span class="l">员工活跃</span><span class="r">{{ stats.active }}<span class="dim" style="font-weight:400">/{{ activeDenom }}</span></span>
    </div>
    <div class="dash-bar" style="margin-bottom:10px"><i :style="{ width: activePct + '%' }"></i></div>
    <div class="dash-kv-grid" style="grid-template-columns:1fr 1fr">
      <div class="dash-kv"><div class="l">总工资</div><div class="v">{{ kfmt(stats.totalWages) }}</div></div>
      <div class="dash-kv"><div class="l">不活跃 (&gt;24h)</div><div class="v" :class="stats.inactive ? 'c-red' : ''">{{ stats.inactive }} 人</div></div>
      <div class="dash-kv"><div class="l">日客户</div><div class="v">{{ fmtInt(stats.dailyCustomers) }}</div></div>
      <div class="dash-kv"><div class="l">周客户</div><div class="v">{{ fmtInt(stats.weeklyCustomers) }}</div></div>
    </div>
    <div v-if="stats.unknownActive" class="foot">另有 {{ stats.unknownActive }} 人无活跃数据</div>
  </div>
</template>

<script setup lang="ts">
import { computed } from 'vue';
import { fmtInt, kfmt } from '../../lib/utils/format';
import type { DashboardView } from '../../lib/app/dashboard';
import { Registry } from '../../lib/employees';

const props = defineProps<{ info: DashboardView['info']; stats: DashboardView['stats']; capacity: number }>();

const typeName = computed(() => {
  const a = props.info.typeId ? Registry.get(props.info.typeId) : null;
  return a ? `${a.nameCN}（${a.name}）` : props.info.typeId ? `类型ID ${props.info.typeId}` : '未知';
});

/** 平均效能条：≥80 绿、≥60 黄、否则红（基准 90 = 主+副恰好达标） */
const effBarPct = computed(() => Math.min(100, Math.max(0, props.stats.avgEffectiveness)));
const effGradient = computed(() =>
  props.stats.avgEffectiveness >= 80
    ? 'linear-gradient(90deg,#16a34a,#4ade80)'
    : props.stats.avgEffectiveness >= 60
      ? 'linear-gradient(90deg,#d97706,#facc15)'
      : 'linear-gradient(90deg,#dc2626,#f87171)');

const activeDenom = computed(() => Math.max(1, props.capacity || props.stats.count));
const activePct = computed(() => Math.min(100, (props.stats.active / activeDenom.value) * 100));
</script>
