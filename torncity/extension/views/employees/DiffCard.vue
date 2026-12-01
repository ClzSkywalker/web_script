<template>
  <div class="card">
    <div class="panel-title" style="display:flex;align-items:center;gap:10px">
      昨日对比
      <span v-if="st.diff" class="badge b-blue">{{ st.diff.date }}</span>
      <span class="spacer" style="flex:1"></span>
      <button v-if="st.diff" class="btn" @click="st.diffOpen = !st.diffOpen">{{ st.diffOpen ? '收起 ▲' : '展开 ▼' }}</button>
    </div>

    <div v-if="!st.diff" class="dim" style="font-size:12px">
      暂无昨日快照：每天首次加载数据时自动留存，明天起这里显示逐日变化。
    </div>
    <template v-else>
      <div style="font-size:12px;margin-top:4px">
        总效能 <b style="color:#fff">{{ fmtInt(st.diff.totalBefore) }}</b> → <b style="color:#fff">{{ fmtInt(st.diff.totalAfter) }}</b>（<span :class="delta.cls">{{ delta.text }}</span> · <span :class="stayed.cls" :title="STAYED_TIP">{{ stayed.text }}</span>）
        　新入职 <b style="color:#fff">{{ st.diff.joined.length }}</b>：{{ joinedNames }}
        　离职 <b style="color:#fff">{{ st.diff.departed.length }}</b>：{{ departedNames }}
        　岗位变动 <b style="color:#fff">{{ st.diff.movedCount }}</b> 人
      </div>
      <div v-show="st.diffOpen" class="scroll-box">
        <ShellTable :shell="shell" bare style="margin-top:8px">
            <tr v-for="s in stayedRows" :key="s.id">
              <td><a class="user-link" :href="'https://www.torn.com/profiles.php?XID=' + s.id" target="_blank" rel="noopener">{{ s.name }}</a></td>
              <td><template v-if="s.moved"><span class="dim">{{ s.posBefore }}</span> → <b style="color:#fff">{{ s.posAfter }}</b></template><span v-else class="dim">{{ s.posAfter }}</span></td>
              <td class="num">{{ s.totalBefore }}<span class="dim">→</span>{{ s.totalAfter }} <span :class="s.delta.cls">{{ s.delta.text }}</span></td>
              <td class="num"><template v-if="s.moved">{{ s.wsBefore }}<span class="dim">→</span>{{ s.wsAfter }}</template><span v-else class="dim">{{ s.wsBefore }}</span></td>
              <td class="num dim">{{ s.daysBefore }}→{{ s.daysAfter }}</td>
            </tr>
            <tr v-if="!stayedRows.length"><td colspan="5" class="dim">无在职对比数据</td></tr>
        </ShellTable>
      </div>
    </template>
  </div>
</template>

<script setup lang="ts">
// 昨日对比卡（旧 renderDiffCard 移植）
import { computed } from 'vue';
import ShellTable from '../../components/ShellTable.vue';
import type { TableCol } from '../../lib/ui/tableShell';
import { tableShell } from '../../lib/ui/tableShell';
import { useEmployeesStore } from '../../lib/stores/employees';
import { fmtInt } from '../../lib/utils/format';

const st = useEmployeesStore();
// 在职对比表：静态表（无排序），走公共表格层（bare = 嵌卡内，无外框）
const COLS: TableCol[] = [
  { key: 'name', label: '员工', w: 120, group: 'basic' },
  { key: 'pos', label: '岗位', w: 180, group: 'basic' },
  { key: 'total', label: '总效能', w: 150, group: 'act', cls: 'num' },
  { key: 'ws', label: '工作属性', w: 130, group: 'eff', cls: 'num' },
  { key: 'days', label: '在司天数', w: 100, group: 'eff', cls: 'num' },
];
const shell = computed(() => tableShell(COLS, { sortable: false }));

const STAYED_TIP = '剔除入职/离职后，在职同人的总效能变化';

/** 涨跌文案与配色（模板里绑 :class，不拼 HTML 字符串） */
function deltaParts(v: number, prefix = ''): { cls: string; text: string } {
  if (!v) return { cls: 'dim', text: `${prefix}±0` };
  return v > 0 ? { cls: 'c-green', text: `${prefix}+${fmtInt(v)}` } : { cls: 'c-red', text: `${prefix}−${fmtInt(-v)}` };
}

const delta = computed(() => deltaParts(st.diff?.totalDelta ?? 0));
const stayed = computed(() => deltaParts(st.diff?.stayedDelta ?? 0, '同人 '));
const stayedRows = computed(() => (st.diff?.stayed ?? []).map((s) => ({ ...s, delta: deltaParts(s.totalAfter - s.totalBefore) })));
const joinedNames = computed(() => st.diff?.joined.map((e) => e.name).join('、') || '无');
const departedNames = computed(() => st.diff?.departed.map((e) => e.name).join('、') || '无');
</script>
