<template>
  <!-- 收起（默认）= 只留标题行：条数与总效能的徽标就是结论，明细和各口径说明展开才看（高度让给主表）。
       data-fold = 实机核对的选择器钩子（folded / open） -->
  <div v-if="st.plan" class="card" :class="{ 'is-folded': !st.sugOpen }" :data-fold="st.sugOpen ? 'open' : 'folded'">
    <div class="panel-title" style="display:flex;align-items:center;gap:10px">
      分配建议
      <span class="badge" :class="st.plan.moves.length ? 'b-blue' : 'b-gray'"
        title="总效能 = 官方 effectiveness.total（九分量之和，已含 Manager 补效）。各岗位预测逐人按官方实测校准（自动检测 BUS2110 1.2× 口径），当前岗位预测 = 官方实测；箭头后为按编制结构全部执行后的预测。表头增益 = 下面逐条增益之和，精确相等。">
        {{ st.plan.moves.length }} 条变更<template v-if="st.plan.gainTotal !== 0"> · 总效能 <span class="dim">官方实测</span> {{ fmtInt(st.plan.beforeTotal) }} → <span class="dim">预测</span> {{ fmtInt(st.plan.afterTotal) }}（<span :class="st.plan.gainTotal > 0 ? 'c-green' : 'c-red'">{{ st.plan.gainTotal > 0 ? '+' : '−' }}{{ fmtInt(Math.abs(st.plan.gainTotal)) }}</span>）</template><template v-else> · 总效能不变</template>
      </span>
      <span class="spacer" style="flex:1"></span>
      <button class="btn" @click="st.sugOpen = !st.sugOpen">{{ st.sugOpen ? '收起 ▲' : '展开 ▼' }}</button>
    </div>

    <!-- 概述：展开后正文的第一行 -->
    <div v-show="st.sugOpen" class="dim" style="font-size:12px">
      {{ st.plan.moves.length
        ? `${st.plan.moves.length} 条岗位调整，按编制结构把人员排到位（编制是政策，不是建议）；入职不足 72h 的新人也照常参与，只是这期间不能训练。`
        : '按编制结构，人员已是最优安排。' }} {{ st.plan.vacant.length ? `另有 ${st.plan.vacant.length} 类岗位编制未满，可优先招聘。` : '' }}
    </div>
    <div v-show="st.sugOpen" class="dim" style="font-size:11px;margin-top:4px"
      title="起点 = 官方 API 逐人 effectiveness.total 之和（实测）；终点 = 换岗后按官方属性公式（Wiki 公布，BUS2110 时 ×1.2）+ 该人非属性分量 + 该人分到的 Manager 补效逐人预测。官方不提供换岗后的 total，终点是预测值，不是 API 返回。">
      总效能口径：<span class="dim">起点</span> = 官方 API 实测合计 · <span class="dim">终点</span> = 按官方属性公式逐人预测（含 Manager 补效，官方不提供此数）
    </div>

    <!-- 优先岗（需求 §13.6）：由同行排班数据排出，不是人工标的。这里只报「达成没有」和「为此让出多少总效能」 -->
    <div v-if="st.plan.priority.length" v-show="st.sugOpen" class="dim" style="font-size:11.5px;margin-top:4px"
      :title="'优先岗 = 同行（同行业 / 同星级 / 同容量）的公司里，这个岗位的座位明显更常由「各公司内属性总量前 1/3 的人」来坐（强人率显著高于随机的 33%）。对他人只能读到属性总量，读不到三项分项，所以这里论强弱、不论是否达标。分配时先让这些岗位坐到达标的人，再让其余座位总效能最大。同行都这么做 ≠ 这样做收入更高，收益请用经营数据的客户/日事后验证。'">
      ★ 优先岗达标：
      <template v-for="(p, i) in st.plan.priority" :key="p.name"><span v-if="i"> · </span>{{ p.name }}
        <b :class="p.after >= p.seats ? 'c-green' : 'c-yellow'">{{ p.after }}/{{ p.seats }}</b><span class="dim">（原 {{ p.before }}/{{ p.seats }}，同行强人率 {{ Math.round(p.rate * 100) }}%）</span>
      </template>
      <span v-if="(st.plan.priorityCost ?? 0) > 0" class="c-yellow"> · 为此总效能比纯最优少 {{ fmtInt(st.plan.priorityCost ?? 0) }} 点</span>
      <span v-else> · 总效能未受影响</span>
    </div>

    <!-- Manager 补效：已按人摊进每一条增益，这里只说「座位有效度变了」这个事实，不再单独加一笔钱 -->
    <div v-if="st.plan.managerBoon && st.plan.managerBoon.seats.length" v-show="st.sugOpen" class="dim" style="font-size:11.5px;margin-top:4px"
      :title="'官方手册：每个有效 Manager 把「缺失有效性」补 25%（60% → 70% → 77.5% → 83.1%），强度随管理者自身有效度。这份补效已经记在每个员工的 total 里，所以它已经算在上面每一条的增益中——这里只是告诉你座位有效度有没有变，不再单独加一笔。'">
      ⚑ Manager 座位 {{ st.plan.managerBoon.seats.join(' / ') }}：有效度
      {{ Math.round(st.plan.managerBoon.effBefore * 100) }}% → {{ Math.round(st.plan.managerBoon.effAfter * 100) }}%
      <span v-if="Math.abs(st.plan.managerBoon.effAfter - st.plan.managerBoon.effBefore) > 0.001" class="c-yellow">（补效已随每条增益一起变）</span>
      <span v-else>（未变）</span>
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
            <td class="dim">{{ m.from }} → <b style="color:#fff">{{ m.to }}</b><span v-if="m.priority" class="c-yellow" style="margin-left:3px" title="动到了优先岗：优先安排属性达标的人（见上方「优先岗达标」）">★</span></td>
            <td class="num">{{ fmtInt(m.totalFrom) }}<span class="dim">→</span><b style="color:#fff">{{ fmtInt(m.totalTo) }}</b>
              <span :class="m.gain >= 0 ? 'c-green' : 'c-yellow'"
                title="官方总效能变化：安定/Merit/读书等非属性分量跟人走，属性分量按官方公式预测新岗位，Manager 补效按该人换岗后的缺口重算">({{ m.gain >= 0 ? '+' : '−' }}{{ Math.abs(m.gain) }})</span></td>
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

      <!-- 未知岗位：已进比较（不再锁岗），点名 + 说明基线口径 -->
      <div v-if="st.plan.unmatched.length" class="dim" style="font-size:12px;margin-top:6px"
        title="现岗位名不在岗位表里 = 没有主/副属性要求可算。这些人**已经进比较**：现状基线取官方实测 total，换岗后的预测按同批已校准员工的中位口径外推，所以标注「未逐人校准」。入职不足 72h 的新人不在其列——Recruit 期只限制训练与特效，调岗照常参与。">
        ❓ 现岗位不在岗位表、已按官方实测基线进比较 {{ st.plan.unmatched.length }} 人：{{ unmatchedSummary }}
      </div>

      <!-- 官方数据不全：唯一一类不进比较的人 -->
      <div v-if="st.plan.locked.length" class="c-yellow" style="font-size:12px;margin-top:6px"
        title="官方效能数据不全（total 缺失）= 算不出收益。这些人不进比较、也不进任何汇总数——否则表头的总增益会凭空跳动。补齐官方数据后会自动参与。">
        🔒 官方数据不全、未进比较 {{ st.plan.locked.length }} 人：{{ lockedSummary(st.plan.locked) }}
      </div>

      <div class="dim" style="font-size:11px;margin-top:6px"
        title="先逐人按官方实测（working_stats）校准各岗位预测口径（自动检测 BUS2110 1.2× 属性倍率），当前岗位预测恒等于官方实测；再以实测编制模板（逐岗可编辑）为目标结构做匈牙利全局最优指派。管理补效按人摊开（缺口 × 公司级系数），所以表头增益 = 逐条之和，精确相等。有优先岗时先让优先岗坐到达标的人，再在其中取总效能最大的排法。">
        先按官方实测逐人校准各岗位预测（BUS2110 口径自动检测），再按编制模板全局最优指派；管理补效按人摊开，表头 = 逐条之和<template v-if="st.plan.priority.length">；有优先岗时先保优先岗达标，再取总效能最大</template>
      </div>
    </div>
  </div>
</template>

<script setup lang="ts">
// 分配建议卡（旧 renderSuggestions 移植）：收起 / 展开由 store.sugOpen 驱动（v-show，免整页重绘）。
// 收起 = 只留标题行（徽标给出条数与总效能）；展开才出概述、口径说明与逐条明细。
import { computed } from 'vue';
import ShellTable from '../../components/ShellTable.vue';
import type { TableCol } from '../../lib/ui/tableShell';
import { tableShell } from '../../lib/ui/tableShell';
import { lockedSummary } from '../../lib/employees';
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

/** 未知岗位点名（同类超过 4 人折叠） */
const unmatchedSummary = computed(() => {
  const list = st.plan?.unmatched ?? [];
  const names = list.slice(0, 4).map((u) => `${u.name}「${u.position}」`).join('、');
  return names + (list.length > 4 ? '…' : '');
});
</script>
