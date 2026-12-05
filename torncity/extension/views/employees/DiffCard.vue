<template>
  <div class="card">
    <div class="panel-title" style="display:flex;align-items:center;gap:10px">
      结算前后对比
      <span v-if="st.diff" class="badge" :class="st.diff.settleCount === 1 ? 'b-blue' : 'b-yellow'" :title="PAIR_TIP">
        跨 {{ st.diff.settleCount }} 次结算
      </span>
      <span class="spacer" style="flex:1"></span>
      <button v-if="st.diff" class="btn" @click="st.diffOpen = !st.diffOpen">{{ st.diffOpen ? '收起 ▲' : '展开 ▼' }}</button>
    </div>

    <div v-if="!st.diff" class="dim" style="font-size:12px">
      暂无结算前快照：每个公司日（Torn 时间 18:00 结算）打开页面即留存，下一次结算后再打开，这里显示结算前后的变化。
    </div>
    <template v-else>
      <!-- 口径行：两端各是哪一次加载、跨了几次结算 -->
      <div class="dim" style="font-size:11.5px;margin-top:4px" :title="PAIR_TIP">
        结算前 <b style="color:#fff">{{ fmtTs(st.diff.beforeTs) }}</b>（上个公司日最后一次加载）
        　→ 结算后 <b style="color:#fff">{{ fmtTs(st.diff.afterTs) }}</b>（本公司日首次加载，已冻结）
        <span v-if="st.diff.settledAt">　最近一次结算 {{ fmtTs(st.diff.settledAt) }}（Torn 时间 18:00）</span>
      </div>

      <div style="font-size:12px;margin-top:4px">
        总效能 <b style="color:#fff">{{ fmtInt(st.diff.totalBefore) }}</b> → <b style="color:#fff">{{ fmtInt(st.diff.totalAfter) }}</b>（<span :class="delta.cls">{{ delta.text }}</span> · <span :class="stayed.cls" :title="STAYED_TIP">{{ stayed.text }}</span>）
        　新入职 <b style="color:#fff">{{ st.diff.joined.length }}</b>：{{ joinedNames }}
        　离职 <b style="color:#fff">{{ st.diff.departed.length }}</b>：{{ departedNames }}
        　岗位变动 <b style="color:#fff">{{ st.diff.movedCount }}</b> 人
      </div>

      <!-- 分量归因：同人变化落在哪几个官方分量上 -->
      <div v-if="compParts.length" style="font-size:12px;margin-top:4px" :title="COMP_TIP">
        <span class="dim">同人变化构成：</span>
        <template v-for="(c, i) in compParts" :key="c.key">
          <span v-if="i" class="dim"> · </span>
          <span :class="deltaParts(c.delta).cls" :title="`${c.label}：结算前合计 ${fmtInt(c.before)} → 结算后 ${fmtInt(c.after)}`">{{ c.label }} {{ deltaParts(c.delta).text }}</span>
        </template>
      </div>

      <!-- 结算后 → 现在：当天在游戏里做的调整（训练 / 调岗 / 入离职）单独一行，不混进结算效果 -->
      <div v-if="st.diff.live" style="font-size:12px;margin-top:4px" :title="LIVE_TIP">
        <span class="dim">结算后 → 现在：</span>
        总效能 <b style="color:#fff">{{ fmtInt(st.diff.live.totalBefore) }}</b> → <b style="color:#fff">{{ fmtInt(st.diff.live.totalAfter) }}</b>（<span :class="liveDelta.cls">{{ liveDelta.text }}</span>）
        <span class="dim">　岗位变动 {{ st.diff.live.movedCount }} 人 · 新入职 {{ st.diff.live.joined.length }} · 离职 {{ st.diff.live.departed.length }}</span>
      </div>

      <div v-show="st.diffOpen" class="scroll-box">
        <ShellTable :shell="shell" bare style="margin-top:8px">
          <tr v-for="s in stayedRows" :key="s.id">
            <td><a class="user-link" :href="'https://www.torn.com/profiles.php?XID=' + s.id" target="_blank" rel="noopener">{{ s.name }}</a></td>
            <td><template v-if="s.moved"><span class="dim">{{ s.posBefore }}</span> → <b style="color:#fff">{{ s.posAfter }}</b></template><span v-else class="dim">{{ s.posAfter }}</span></td>
            <td class="num">{{ s.totalBefore }}<span class="dim">→</span>{{ s.totalAfter }} <span :class="s.delta.cls">{{ s.delta.text }}</span></td>
            <td :class="s.comp.cls" :title="s.comp.title">{{ s.comp.text }}</td>
            <td class="num"><template v-if="s.moved">{{ s.wsBefore }}<span class="dim">→</span>{{ s.wsAfter }}</template><span v-else class="dim">{{ s.wsBefore }}</span></td>
            <td class="num dim">{{ s.daysBefore }}→{{ s.daysAfter }}</td>
          </tr>
          <tr v-if="!stayedRows.length"><td colspan="6" class="dim">无在职对比数据</td></tr>
        </ShellTable>
      </div>
    </template>
  </div>
</template>

<script setup lang="ts">
// 结算前后对比卡（旧 renderDiffCard / DiffCard「昨日对比」移植）：结算前 → 结算后（冻结）+ 分量归因 + 结算后 → 现在
import { computed } from 'vue';
import ShellTable from '../../components/ShellTable.vue';
import type { TableCol } from '../../lib/ui/tableShell';
import { tableShell } from '../../lib/ui/tableShell';
import { COMPONENTS, type CompDelta, type YesterdayDiff } from '../../lib/employees';
import { useEmployeesStore } from '../../lib/stores/employees';
import { fmtInt } from '../../lib/utils/format';

const st = useEmployeesStore();
// 在职对比表：静态表（无排序），走公共表格层（bare = 嵌卡内，无外框）
const COLS: TableCol[] = [
  { key: 'name', label: '员工', w: 120, group: 'basic' },
  { key: 'pos', label: '岗位', w: 180, group: 'basic' },
  { key: 'total', label: '总效能', w: 150, group: 'act', cls: 'num' },
  { key: 'comp', label: '分量变化', w: 250, group: 'eff' },
  { key: 'ws', label: '工作属性', w: 130, group: 'eff', cls: 'num' },
  { key: 'days', label: '在司天数', w: 100, group: 'eff', cls: 'num' },
];
const shell = computed(() => tableShell(COLS, { sortable: false }));

const PAIR_TIP = '公司日 = Torn 时间 18:00 结算划分（北京时间凌晨 2 点）。结算前 = 上个公司日结算前的最后一次加载，是能拿到的最贴近结算的状态；结算后 = 本公司日结算后的首次加载，落盘即冻结，当天再怎么调整都不会改写这一组数。跨 0 次或多次结算 = 中间没打开过页面。';
const STAYED_TIP = '剔除入职/离职后，在职同人的总效能变化';
const COMP_TIP = '同人总效能变化按官方九个分量拆开（只列有变化的，按幅度排序）。合计 = 同人口径的总变化；官方 total 允许 ±1 的舍入差。';
const LIVE_TIP = '结算之后到现在发生的变化：当天在游戏里做的训练、调岗、入离职都算在这里，不混进上面的结算效果。主表「对比结算前 ±」的差值 = 这两段之和。';

/** 涨跌文案与配色（模板里绑 :class，不拼 HTML 字符串） */
function deltaParts(v: number, prefix = ''): { cls: string; text: string } {
  if (!v) return { cls: 'dim', text: `${prefix}±0` };
  return v > 0 ? { cls: 'c-green', text: `${prefix}+${fmtInt(v)}` } : { cls: 'c-red', text: `${prefix}−${fmtInt(-v)}` };
}

const fmtTs = (ms: number | null | undefined): string => (ms == null ? '—'
  : new Date(ms).toLocaleString('zh-CN', { month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hour12: false }));

const delta = computed(() => deltaParts(st.diff?.totalDelta ?? 0));
const stayed = computed(() => deltaParts(st.diff?.stayedDelta ?? 0, '同人 '));
const liveDelta = computed(() => deltaParts(st.diff?.live?.totalDelta ?? 0));
const joinedNames = computed(() => st.diff?.joined.map((e) => e.name).join('、') || '无');
const departedNames = computed(() => st.diff?.departed.map((e) => e.name).join('、') || '无');

/** 汇总行：只留有变化的分量，按幅度降序 */
const compParts = computed<CompDelta[]>(() => (st.diff?.compDelta ?? [])
  .filter((c) => c.delta !== 0)
  .sort((a, b) => Math.abs(b.delta) - Math.abs(a.delta)));

type Stayed = YesterdayDiff['stayed'][number];

/** 逐人：这个人掉/涨在哪几个分量上（无变化显示 ±0） */
function compPartsOf(s: Stayed): { text: string; cls: string; title: string } {
  const parts = COMPONENTS
    .map((c) => ({ ...c, d: s.compAfter[c.key] - s.compBefore[c.key] }))
    .filter((c) => c.d !== 0)
    .sort((a, b) => Math.abs(b.d) - Math.abs(a.d));
  const top = parts[0];
  if (!top) return { text: '±0', cls: 'dim', title: '各分量均无变化' };
  return {
    text: parts.map((c) => `${c.label} ${deltaParts(c.d).text}`).join(' · '),
    cls: top.d > 0 ? 'c-green' : 'c-red',
    title: parts.map((c) => `${c.label}：结算前 ${fmtInt(s.compBefore[c.key])} → 结算后 ${fmtInt(s.compAfter[c.key])}`).join('\n'),
  };
}

const stayedRows = computed(() => (st.diff?.stayed ?? []).map((s) => ({ ...s, delta: deltaParts(s.totalAfter - s.totalBefore), comp: compPartsOf(s) })));
</script>
