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
        总效能 <b style="color:#fff">{{ fmtInt(st.diff.totalBefore) }}</b> → <b style="color:#fff">{{ fmtInt(st.diff.totalAfter) }}</b>（{{ deltaTxt }} · {{ stayedTxt }}）
        　新入职 <b style="color:#fff">{{ st.diff.joined.length }}</b>：{{ joinedNames }}
        　离职 <b style="color:#fff">{{ st.diff.departed.length }}</b>：{{ departedNames }}
        　岗位变动 <b style="color:#fff">{{ st.diff.movedCount }}</b> 人
      </div>
      <div v-show="st.diffOpen" class="scroll-box">
        <table class="emp sug-tbl" style="margin-top:8px">
          <thead><tr><th>员工</th><th>岗位</th><th class="num">总效能</th><th class="num">工作属性</th><th class="num">在司天数</th></tr></thead>
          <tbody>
            <tr v-for="s in st.diff.stayed" :key="s.id">
              <td><a class="user-link" :href="'https://www.torn.com/profiles.php?XID=' + s.id" target="_blank" rel="noopener">{{ s.name }}</a></td>
              <td><template v-if="s.moved"><span class="dim">{{ s.posBefore }}</span> → <b style="color:#fff">{{ s.posAfter }}</b></template><span v-else class="dim">{{ s.posAfter }}</span></td>
              <td class="num">{{ s.totalBefore }}<span class="dim">→</span>{{ s.totalAfter }} {{ deltaSpan(s.totalAfter - s.totalBefore) }}</td>
              <td class="num"><template v-if="s.moved">{{ s.wsBefore }}<span class="dim">→</span>{{ s.wsAfter }}</template><span v-else class="dim">{{ s.wsBefore }}</span></td>
              <td class="num dim">{{ s.daysBefore }}→{{ s.daysAfter }}</td>
            </tr>
            <tr v-if="!st.diff.stayed.length"><td colspan="5" class="dim">无在职对比数据</td></tr>
          </tbody>
        </table>
      </div>
    </template>
  </div>
</template>

<script setup lang="ts">
// 昨日对比卡（旧 renderDiffCard 移植）
import { computed } from 'vue';
import { useEmployeesStore } from '../../lib/stores/employees';
import { fmtInt } from '../../lib/utils/format';

const st = useEmployeesStore();

const deltaTxt = computed(() => {
  const v = st.diff?.totalDelta ?? 0;
  return v > 0 ? `<span class="c-green">+${fmtInt(v)}</span>` : v < 0 ? `<span class="c-red">−${fmtInt(-v)}</span>` : '<span class="dim">±0</span>';
});
const stayedTxt = computed(() => {
  const v = st.diff?.stayedDelta ?? 0;
  const tip = '剔除入职/离职后，在职同人的总效能变化';
  return v > 0 ? `<span class="c-green" title="${tip}">同人 +${fmtInt(v)}</span>`
    : v < 0 ? `<span class="c-red" title="${tip}">同人 −${fmtInt(-v)}</span>`
    : '<span class="dim">同人 ±0</span>';
});
const joinedNames = computed(() => st.diff?.joined.map((e) => e.name).join('、') || '无');
const departedNames = computed(() => st.diff?.departed.map((e) => e.name).join('、') || '无');

function deltaSpan(d: number): string {
  if (!d) return '<span class="dim">±0</span>';
  return d > 0 ? `<span class="c-green">+${d}</span>` : `<span class="c-red">−${-d}</span>`;
}
</script>
