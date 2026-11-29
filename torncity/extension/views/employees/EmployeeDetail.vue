<template>
  <div class="detail-card">
    <div class="detail-sec">
      <b>效能分解（{{ row.name }} · {{ row.position }}）</b>
      <span :class="check.ok ? 'c-green' : 'c-yellow'" title="官方分量之和应等于总效能（±1）">
        和={{ check.sum }} / 总={{ check.total }}{{ check.ok ? ' ✔' : ' ⚠ 差 ' + check.diff }}
      </span>
      <div v-for="c in compRows" :key="c.k" class="comp-row">
        <span class="comp-label">{{ c.label }}</span>
        <span class="comp-bar"><div :style="{ width: c.w + '%', background: c.color }"></div></span>
        <span class="comp-val">{{ c.val }}</span>
      </div>
    </div>

    <div v-if="row.p" class="detail-sec"><b>岗位拟合</b>
      <template v-for="f in fitBits" :key="f.label">
        <span class="dim">{{ f.label }}·{{ STAT_TITLES[f.stat] }}</span>
        {{ fmtInt(f.v) }} / {{ fmtInt(f.req) }}（{{ f.pct }}%，{{ f.ef }}pt）&nbsp;
      </template>
      <span class="dim">单次训练增益</span> <b class="c-green">+{{ trainGainPt }}pt</b>
    </div>

    <div v-if="top4Html" class="detail-sec"><b>最优岗位 TOP4（按综合拟合）</b><br><span v-html="top4Html"></span></div>

    <div v-if="posPredHtml" class="detail-sec"><b>各岗位官方口径预测</b>
      <span class="dim" :title="POS_PRED_TIP">（{{ basis }}，当前岗位锚定官方实测{{ resid }}）</span><br>
      <span v-html="posPredHtml"></span>
    </div>

    <div class="detail-sec"><b>备注</b>（仅保存在本机）<br>
      <textarea class="note-in" :value="noteText" placeholder="备注…" @input="onNote"></textarea>
    </div>
  </div>
</template>

<script setup lang="ts">
// 行详情卡（旧 renderDetail 移植）：效能分量条 / 岗位拟合 / TOP4 / 官方口径预测 / 备注（500ms 防抖保存）
import { computed } from 'vue';
import { useEmployeesStore } from '../../lib/stores/employees';
import * as Eff from '../../lib/modules/effectiveness';
import { calibrateRow, positionPredictions } from '../../lib/modules/allocation';
import { STAT_TITLES } from '../../lib/employees/rows';
import { esc, fmtInt } from '../../lib/utils/format';
import { debounce } from '../../lib/utils/async';
import type { EmpRow } from '../../lib/employees/types';

const props = defineProps<{ row: EmpRow }>();
const st = useEmployeesStore();

// 效能分量条（COMP_LIST）
const COMP_LIST: [string, string, number][] = [
  ['working_stats', '工作属性', 100], ['settled_in', '安定', 10], ['book', '读书加成', 10],
  ['merits', 'Merit 点', 10], ['director_education', '管理者教育', 32], ['management', '管理加成', 32],
  ['wrong_gender', '性别不匹配', 10], ['addiction', '毒瘾', 20], ['inactivity', '不活跃', 20],
];
const check = computed(() => Eff.checkTotal(props.row.comp));
const compRows = computed(() => COMP_LIST.map(([k, label, cap]) => {
  const v = Number(props.row.comp[k]) || 0;
  const w = Math.min(100, (Math.abs(v) / cap) * 100);
  const color = v < 0 ? 'var(--c-red)' : k === 'working_stats' ? 'var(--c-blue)' : 'var(--c-green)';
  return { k, label, w, color, val: `${v > 0 && k !== 'working_stats' ? '+' : ''}${v}` };
}));

// 岗位拟合（主/副）
const fitBits = computed(() => {
  const p = props.row.p;
  if (!p) return [];
  return (['primary', 'secondary'] as const).flatMap((pk) => {
    const stat = p[pk];
    const req = pk === 'primary' ? p.req : p.req2;
    if (!stat || !req) return [];
    const v = props.row.stats[stat] ?? 0;
    return [{ label: pk === 'primary' ? '主' : '副', stat, v, req, pct: ((v / req) * 100).toFixed(0), ef: Eff.effStat(v, req) }];
  });
});
const trainGainPt = computed(() => props.row.p ? Eff.trainGain(props.row.stats, props.row.p) : 0);

// 最优岗位 TOP4（综合拟合降序）
const top4Html = computed(() => {
  if (!st.pos?.map || !props.row.p) return '';
  return Object.values(st.pos.map)
    .map((p) => ({ name: p.name, cf: Eff.compositeFit(props.row.stats, p) }))
    .sort((a, b) => b.cf - a.cf).slice(0, 4)
    .map((x) => {
      const cls = x.cf < 1 ? 'c-red' : x.cf < 1.5 ? 'c-yellow' : 'c-green';
      const cur = x.name === props.row.position ? ' <b class="c-blue">(当前)</b>' : '';
      return `${esc(x.name)} <span class="${cls}">${(x.cf * 100).toFixed(0)}%</span>${cur}`;
    }).join(' · ');
});

// 各岗位官方口径预测（与分配算法同源）
const POS_PRED_TIP = '与分配建议同源：以官方 working_stats 实测为锚（当前岗位 = 实测值），按官方公式外推其余岗位（自动检测 BUS2110 1.2× 属性口径）。分配建议即按此矩阵全局最优指派。';
const calib = computed(() => (st.pos?.map ? calibrateRow(props.row, st.pos.map) : null));
const basis = computed(() => calib.value?.mult && calib.value.mult > 1 ? 'BUS2110 1.2× 口径' : '裸公式口径');
const resid = computed(() => {
  const d = calib.value?.delta ?? 0;
  return d ? `，残差 ${d > 0 ? '+' : ''}${d}` : '';
});
const posPredHtml = computed(() => {
  if (!st.pos?.map || !props.row.p || !calib.value) return '';
  return positionPredictions(props.row, st.pos.map)
    .map((x) => {
      const hard = st.pos!.hardSet.has(x.name);
      const cur = x.current ? ' <span class="c-blue">(当前)</span>' : '';
      return `${hard ? '⚑ ' : ''}${esc(x.name)} <b class="${x.current ? 'c-blue' : 'c-green'}">${fmtInt(x.pred)}</b>${cur}`;
    }).join(' · ');
});

// 备注（懒加载于展开时；输入防抖 500ms 落库）
const noteText = computed(() => st.notes[props.row.id] ?? '');
const saveDeb = debounce((id: number, v: string) => st.saveNote(id, v), 500);
function onNote(e: Event) {
  const v = (e.target as HTMLTextAreaElement).value;
  st.notes[props.row.id] = v;
  saveDeb(props.row.id, v);
}
</script>
