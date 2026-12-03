<template>
  <div v-if="st.plan" class="card">
    <div class="panel-title" style="display:flex;align-items:center;gap:10px">
      分配建议
      <span class="badge" :class="st.plan.moves.length ? 'b-blue' : 'b-gray'"
        title="总效能 = 官方 effectiveness.total（九分量之和）。各岗位预测逐人按官方实测校准（自动检测 BUS2110 1.2× 口径），当前岗位预测 = 官方实测；箭头后为全部建议执行后的预测，负变化仅出现在编制模板强制要求的调整中">
        {{ st.plan.moves.length }} 条变更<template v-if="st.plan.gainTotal !== 0"> · 总效能 <span class="dim">官方实测</span> {{ fmtInt(st.plan.beforeTotal) }} → <span class="dim">预测</span> {{ fmtInt(st.plan.afterTotal) }}（<span :class="st.plan.gainTotal > 0 ? 'c-green' : 'c-red'">{{ st.plan.gainTotal > 0 ? '+' : '−' }}{{ fmtInt(Math.abs(st.plan.gainTotal)) }}</span>）</template><template v-else> · 总效能不变</template>
      </span>
      <span class="spacer" style="flex:1"></span>
      <button class="btn" @click="st.sugOpen = !st.sugOpen">{{ st.sugOpen ? '收起 ▲' : '展开 ▼' }}</button>
    </div>

    <!-- 折叠态摘要 -->
    <div v-show="!st.sugOpen" class="dim" style="font-size:12px">
      {{ st.plan.moves.length
        ? `${st.plan.moves.length} 条岗位调整可将人员调向编制目标结构（18 人实测模板）；安定期新人不动。`
        : '按编制目标结构，人员已是最优安排。' }} {{ st.plan.vacant.length ? `另有 ${st.plan.vacant.length} 类岗位编制未满，可优先招聘。` : '' }}
    </div>
    <div class="dim" style="font-size:11px;margin-top:4px"
      title="起点 = 官方 API 逐人 effectiveness.total 之和（实测）；终点 = 换岗后按官方属性公式（Wiki 公布，BUS2110 时 ×1.2）+ 该人非属性分量 K 逐人预测，再加管理座补偿差额。官方不提供换岗后的 total，终点是预测值，不是 API 返回。">
      总效能口径：<span class="dim">起点</span> = 官方 API 实测合计 · <span class="dim">终点</span> = 按官方属性公式逐人预测（含管理座补偿差额，官方不提供此数）
    </div>

    <!-- Manager 补偿估算（官方手册 25%/座）：差额已计入总效能，换人把有效度拉低时同时推 high 告警 -->
    <div v-if="st.plan.managerBoon && st.plan.managerBoon.seats.length" class="dim" style="font-size:11.5px;margin-top:4px"
      :title="'官方手册：每个有效 Manager 把「缺失有效性」补 25%（60% → 70% → 77.5% → 83.1%），强度随管理者自身有效度；缺口 = Σ max(0, 100 − 员工有效度)。上面的总效能已按「换人前后差额」计入这份补偿。'">
      ⚑ Manager 座位 {{ st.plan.managerBoon.seats.join(' / ') }}（×{{ st.plan.managerBoon.k }}）：有效度
      {{ Math.round(st.plan.managerBoon.effBefore * 100) }}% → {{ Math.round(st.plan.managerBoon.effAfter * 100) }}% ·
      缺口 {{ fmtInt(st.plan.managerBoon.gapBefore) }} → {{ fmtInt(st.plan.managerBoon.gapAfter) }} 点，补偿约
      {{ fmtInt(st.plan.managerBoon.before) }} → {{ fmtInt(st.plan.managerBoon.after) }} 点
    </div>

    <!-- 展开态正文（限高滚动，不推挤页面） -->
    <div v-show="st.sugOpen" class="scroll-box">
      <div v-for="w in st.plan.warnings" :key="w.text" :class="w.level === 'high' ? 'c-red' : 'dim'" style="font-size:12px">
        {{ w.level === 'high' ? '⛔' : 'ℹ' }} {{ w.text }}
      </div>
      <div v-if="!st.plan.warnings.length" class="dim" style="font-size:12px">无编制警告。</div>

      <template v-if="st.plan.moves.length">
        <ShellTable :shell="shell" bare style="margin-top:8px">
          <tr v-for="m in st.plan.moves" :key="m.id">
            <td><a class="user-link" :href="'https://www.torn.com/profiles.php?XID=' + m.id" target="_blank" rel="noopener">{{ m.name }}</a></td>
            <td class="dim">{{ m.from }} → <b style="color:#fff">{{ m.to }}</b></td>
            <td class="num">{{ fmtInt(m.totalFrom) }}<span class="dim">→</span><b style="color:#fff">{{ fmtInt(m.totalTo) }}</b>
              <span :class="m.gain >= 0 ? 'c-green' : 'c-yellow'"
                title="官方总效能变化：安定/Merit/读书等非属性分量跟人走，属性分量按官方公式预测新岗位">({{ m.gain >= 0 ? '+' : '−' }}{{ Math.abs(m.gain) }})</span></td>
            <td class="num" :class="ratioCls(m.ratio)">{{ m.ratio == null ? '—' : m.ratio + '%' }}</td>
            <td>
              <span v-for="(i, idx) in m.impacts" :key="idx" :class="i.level === 'warn' ? 'c-yellow' : 'dim'" :title="i.text">{{ i.flag }}</span>
              <span v-if="!m.impacts.length" class="dim">—</span>
            </td>
          </tr>
        </ShellTable>
      </template>

      <div v-if="st.plan.vacant.length" style="margin-top:8px">
        <b style="color:#fff">招聘优先级（按编制目标缺口，特效岗优先）</b>
        <div v-for="(v, i) in st.plan.vacant" :key="v.name" style="font-size:12px;margin:3px 0">
          <b style="color:#fff">{{ i + 1 }}. <span v-if="v.special" class="flag">⚑</span> {{ v.name }}</b> ×{{ v.count }}
          <span v-if="v.special" class="badge b-purple" style="font-size:10px;padding:0 5px">{{ v.special }} 特效</span>
          <span class="dim">　内部候选：{{ v.candidates.map((c) => c.name).join('、') || '无在职候选' }}</span>
        </div>
      </div>

      <div v-if="st.plan.locked.length" class="dim" style="font-size:12px;margin-top:6px"
        title="安定期新人（入职 < 3 天，含 0 天）与未知岗位者不参与重排">
        🔒 锁定不重排：{{ st.plan.locked.length }} 人（安定期 / 未知岗位）
      </div>
      <div class="dim" style="font-size:11px;margin-top:6px"
        title="先逐人按官方实测（working_stats）校准各岗位预测口径（自动检测 BUS2110 1.2× 属性倍率），当前岗位预测恒等于官方实测；再以实测编制模板（逐岗可编辑）为目标结构做匈牙利全局最优指派。指派决策与界面显示同一口径，不会出现「显示负收益仍建议换岗」。">
        先按官方实测逐人校准各岗位预测（BUS2110 口径自动检测），再按编制模板全局最优指派；当前岗位预测 = 官方实测
      </div>
    </div>
  </div>
</template>

<script setup lang="ts">
// 分配建议卡（旧 renderSuggestions 移植）：折叠摘要/展开正文由 store.sugOpen 驱动（v-show，免整页重绘）
import { computed } from 'vue';
import ShellTable from '../../components/ShellTable.vue';
import type { TableCol } from '../../lib/ui/tableShell';
import { tableShell } from '../../lib/ui/tableShell';
import { useEmployeesStore } from '../../lib/stores/employees';
import { fmtInt } from '../../lib/utils/format';

const st = useEmployeesStore();
// 建议变更表：静态表（无排序），走公共表格层（bare = 嵌卡内，无外框）
const COLS: TableCol[] = [
  { key: 'name', label: '员工', w: 120, group: 'basic' },
  { key: 'move', label: '建议调整', w: 190, group: 'basic' },
  { key: 'total', label: '总效能 官方→预测', w: 196, group: 'act', cls: 'num' },
  { key: 'ratio', label: '拟合', w: 72, group: 'eff', cls: 'num' },
  { key: 'impact', label: '影响', w: 120, group: 'ext' },
];
const shell = computed(() => tableShell(COLS, { sortable: false }));
const ratioCls = (r: number | null) => r == null ? '' : r < 100 ? 'c-red' : r < 150 ? 'c-yellow' : 'c-green';
</script>
