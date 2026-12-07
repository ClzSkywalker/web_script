<template>
  <div class="toolbar">
    <input class="in" :value="st.filters.q" placeholder="搜索名字/岗位" style="width:160px" @input="onSearch">
    <PosDropdown v-model="posModel" :positions="st.pos?.map ?? null" :adapter="st.pos?.adapter ?? null"
      :counts="counts" :targets="st.staffing?.targets ?? null" />
    <span class="flt-pos-info" v-html="posInfoHtml" :title="posInfoTitle"></span>
    <label style="cursor:pointer" :title="RED_FLAG_TIP">
      <input v-model="st.filters.red" type="checkbox"> 只看红旗
    </label>
    <span class="th-q" :data-tip="RED_FLAG_TIP" :title="RED_FLAG_TIP">?</span>
    <label v-if="st.diff" style="cursor:pointer"
      title="在 MAN/INT/END/总/薪 单元格下方显示与「跨天前快照」（上一天最后一次加载）的差值（绿 + / 红 −，±0 灰色）；= 跨天效果 + 跨天后你在游戏里做的调整">
      <input v-model="st.diffOn" type="checkbox"> 对比跨天前 ±
    </label>
    <span v-else class="dim" title="每个 Torn 日（UTC 00:00 切 / 北京 08:00）打开页面即留存快照；跨天后打开即可用">对比跨天前 —</span>
    <span class="spacer"></span>
    <button class="btn" :disabled="st.xanLoading" @click="st.backfillXan()"
      :title="'Xan/日 数据按人逐个请求官方 API（每人 1 次、1000ms 串行）；当天已缓存的员工不发请求'">
      {{ st.xanLoading ? `补拉中 ${st.xanProgress?.done ?? 0}/${st.xanProgress?.total ?? 0}` : '补拉 Xan' }}
    </button>
    <button class="btn" @click="st.exportCsv()">导出 CSV</button>
  </div>
</template>

<script setup lang="ts">
// 工具条：搜索（300ms 防抖）/ 岗位下拉 / 岗位说明（弹性截断）/ 只看红旗 / 对比跨天前 ± / CSV
import { computed, ref, watch } from 'vue';
import { useEmployeesStore } from '../../lib/stores/employees';
import { esc, kfmt, fmtInt } from '../../lib/utils/format';
import { debounce } from '../../lib/utils/async';
import PosDropdown from './PosDropdown.vue';
import { RED_FLAG_TIP, STAT_TITLES } from '../../lib/employees';

const st = useEmployeesStore();

// v-model 代理：岗位选择联动 page=1（旧 setFilterPos）
const posModel = computed({
  get: () => st.filters.pos,
  set: (v: string) => st.setFilterPos(v),
});

// 搜索防抖（旧 300ms）+ 翻页重置
const qLocal = ref(st.filters.q);
const pushQ = debounce((v: string) => { st.filters.q = v; st.page = 1; }, 300);
function onSearch(e: Event) {
  const v = (e.target as HTMLInputElement).value;
  qLocal.value = v;
  pushQ(v);
}
// 外部重置（如路由/清空）时同步回输入框
watch(() => st.filters.q, (v) => { if (v !== qLocal.value) qLocal.value = v; });

// 岗位 → 在岗人数（旧 renderPosDropdown counts）
const counts = computed<Record<string, number>>(() => {
  const out: Record<string, number> = {};
  if (st.data) for (const e of st.data.employees) {
    const k = String(e.position ?? '—');
    out[k] = (out[k] || 0) + 1;
  }
  return out;
});

/** 岗位说明（旧 renderPosInfo 移植；输出受控 HTML，插值均经 esc/fmtInt） */
const posInfoHtml = computed(() => st.pos ? (posInfoBody(st.filters.pos).html || '') : '');
const posInfoTitle = computed(() => st.pos ? (posInfoBody(st.filters.pos).title || '') : '');

function posInfoBody(sel: string): { html: string; title: string } {
  // 先窄化到局部常量：下面几个分支里 `st.pos!` 只是把「不该为空」推给运行时，读起来还要自己反证
  const pos = st.pos;
  if (!pos) return { html: '', title: '' };
  const note = (n: string) => pos.adapter?.positionNotes?.[n] || '';
  if (sel === '__special__') {
    const specialNames = Object.values(pos.map).filter((p) => !!p.special)
      .map((p) => p.name + (p.special && p.special !== p.name ? `（${p.special}）` : '')).join('、');
    return {
      html: `<span class="dim">⚑ 特效岗（自带特殊效果）：${esc(specialNames) || '—'}</span>`,
      title: '岗位自带管理 / 清洁 / 秘书 / 市场 / 教练等特效；没有哪类岗位被锁定',
    };
  }
  if (sel === '__prod__') {
    const prod = Object.values(pos.map).filter((p) => !p.special).map((p) => p.name).join('、');
    return { html: `<span class="dim">生产岗（分配算法全局优化）：${esc(prod)}</span>`, title: '' };
  }
  const p = pos.map[sel];
  if (!p) return { html: '<span class="dim">选中具体岗位后，此处显示合格条件与职责</span>', title: '' };
  const reqTxt = p.req ? `${p.primary} ≥ ${kfmt(p.req)}` : '无要求';
  const req2Txt = p.req2 ? `${p.secondary} ≥ ${kfmt(p.req2)}` : '';
  const gainTxt = Object.entries(p.gain || {}).map(([k, v]) => `${k}+${v}`).join(' / ');
  const exact = `需求：${p.primary} ≥ ${fmtInt(p.req)}${p.req2 ? `，${p.secondary} ≥ ${fmtInt(p.req2)}` : ''}\n合格线按官方需求计（着色按 1.2× 需求比）\n训练增益：每次训练主属性 +50、副属性 +25（该岗位按上表比例分配训练点）`;
  const html = `<span class="pos-info"><span class="dim">合格：</span><b>${reqTxt}${req2Txt ? ` 且 ${req2Txt}` : ''}</b>`
    + `${gainTxt ? `<span class="dim">　训练增益</span> <b>${gainTxt}</b>` : ''}`
    + `${note(sel) ? `<span class="dim">　${esc(note(sel))}</span>` : ''}</span>`;
  return { html, title: exact };
}

// STAT_TITLES 引用保留（详情卡/未来扩展使用）
void STAT_TITLES;
</script>
