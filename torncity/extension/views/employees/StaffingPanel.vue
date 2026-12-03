<template>
  <div class="card">
    <div class="panel-title">
      编制面板
      <span v-if="!isMining" class="dim" style="font-size:11px;font-weight:400">（catalog 通用适配器：岗位表与编制按该行业配置；训练产能口径仅矿业适用）</span>
    </div>
    <div class="pos-grid">
      <template v-if="st.plan">
        <span v-for="c in st.plan.staffingCheck" :key="c.name"
          class="pos-cell" :class="c.diff === 0 ? '' : c.diff < 0 ? 'short' : ''"
          :title="notes(c.name)">
          <span v-if="c.special" class="flag">⚑</span> <span v-if="c.special && c.special !== c.name"
            class="badge b-purple" style="font-size:10px;padding:0 5px" :title="'特效岗位：' + c.special">{{ c.special }}</span>
          {{ c.name }} <b>×{{ c.current }}</b><span class="dim">/{{ c.target }}</span><span v-if="c.diff > 0"
            class="c-purple" :title="`超出编制目标 ${c.diff} 人`">+{{ c.diff }}</span><span v-else-if="c.diff < 0"
            class="c-yellow" :title="`距编制目标差 ${-c.diff} 人`">{{ c.diff }}</span>
          <span class="pos-bar"><span :style="{ width: pct(c) + '%' }"></span></span>
        </span>
      </template>
      <template v-else>
        <span v-for="[name, n] in rawCountsSorted" :key="name" class="pos-cell">
          <span v-if="st.pos?.map?.[name]?.special" class="flag">⚑</span> {{ name }} <b>×{{ n }}</b>
        </span>
      </template>
      <span v-if="!rawCountsSorted.length" class="dim">无员工</span>
    </div>
    <div class="kpi-row">
      <span><b>人数</b> {{ capText }}<span v-if="gapHtml" v-html="gapHtml"></span><span v-else-if="capacity == null"
        class="dim" title="v1/v2 均未返回容量">容量未获取</span></span>
      <span><b>公司星级</b> {{ rating }}★</span>
      <span v-if="isMining"><b>训练产能</b> {{ trainsAvail ?? '?' }}(当前) + {{ trainsDaily }}(每日，星级) · 上限 20（矿业无 Trainer 岗位）</span>
      <span v-else><b>训练产能</b> {{ trainsAvail ?? '?' }}(当前)</span>
      <span><b>Secretary 报表</b>
        <span v-if="secCount > 0" class="c-green">可用（×{{ secCount }}）</span>
        <span v-else class="c-red">不可用（Secretary 岗位无人）</span></span>
      <span v-if="st.plan && st.staffing"><b>编制</b>
        <span v-if="st.staffing.source === 'custom'" class="c-blue" title="你在编制编辑器中自定义的目标（保存在本机）">自定义</span>
        <template v-else>预设 <span class="dim">（{{ st.staffing.capacity ?? '?' }} 人档{{ verified ? '，实测模板' : '，推导值' }}）</span></template>
        <button class="btn" style="margin-left:6px" title="调整各岗位目标人数（保存在本机，不会操作游戏）" @click="emit('edit-staffing')">✎ 编辑编制</button>
      </span>
    </div>
  </div>
</template>

<script setup lang="ts">
// 编制面板（旧 renderPanel 移植）：逐岗 实际/目标 + KPI 行 + 编制来源/编辑入口
import { computed } from 'vue';
import { useEmployeesStore } from '../../lib/stores/employees';
import type { CompanyData } from '../../lib/employees';
import { esc } from '../../lib/utils/format';

const st = useEmployeesStore();
const emit = defineEmits<{ 'edit-staffing': [] }>();

/** 空态占位：面板在无数据时也保持模板可渲染（不再用 `st.data!` 把空值推给运行时） */
const EMPTY_DATA: CompanyData = { profile: {}, detailed: {}, employees: [], news: {}, typeId: 0, fetchedAt: 0 };
const d = computed<CompanyData>(() => st.data ?? EMPTY_DATA);
const hired = computed(() => d.value.employees.length);
const capacity = computed<number | null>(() => d.value.profile?.employees?.capacity ?? null);
const rating = computed(() => d.value.profile?.rating ?? '?');
const trainsAvail = computed(() => d.value.detailed?.trains_available);
const trainsDaily = computed(() => Math.min(20, typeof rating.value === 'number' ? rating.value : 0));
const isMining = computed(() => Number(st.pos?.adapter?.typeId) === 38);   // 训练产能口径只对矿业成立（v0.10.0 通用适配器后其他行业 adapter 也存在）
const verified = computed(() => st.pos?.adapter?.presetVerified?.includes(st.staffing?.capacity as number) ?? false);

const notes = (n: string) => st.pos?.adapter?.positionNotes?.[n] || '';
const pct = (c: { current: number; target: number }) => c.target > 0 ? Math.min(100, Math.round((c.current / c.target) * 100)) : 100;

// 无编制数据时的纯计数回退（旧 renderPanel fallback）
const rawCountsSorted = computed<[string, number][]>(() => {
  const counts: Record<string, number> = {};
  for (const r of d.value.employees) counts[String(r.position ?? '—')] = (counts[String(r.position ?? '—')] || 0) + 1;
  return Object.entries(counts)
    .sort((a, b) => (st.pos?.map?.[a[0]]?.order ?? 999) - (st.pos?.map?.[b[0]]?.order ?? 999));
});

const capText = computed(() => capacity.value != null ? `${hired.value}/${capacity.value}` : `${hired.value}/?`);
const gapHtml = computed(() => capacity.value != null && capacity.value > hired.value
  ? ` <span class="c-yellow" title="有 ${capacity.value - hired.value} 个岗位空缺，可优先招聘">缺口 ${capacity.value - hired.value}</span>`
  : '');
const secCount = computed(() => rawCountsSorted.value.find(([n]) => n === 'Secretary')?.[1] ?? 0);

// esc 引用保留（模板中 badge title 用插值自动转义）
void esc;
</script>
