<template>
  <div class="ind-card">
    <h4>
      员工情况
      <span class="chip est">{{ isMine ? 'Full 全量（我司）' : '骨架 + 属性总量（他司）' }}</span>
      <span class="dim" style="font-weight:400;font-size:11px">
        {{ isMine ? 'stats/效能/工资随名单直接返回' : 'WS 逐人 1 次请求，7 天缓存，与排班调研互通' }}
      </span>
    </h4>

    <div class="cd-agg">
      <div class="cell"><div class="k" title="以名单长度为准；与 hired 不一致时以名单为准并标注">人数</div><div class="v">{{ rows.length }}</div></div>
      <div class="cell"><div class="k">中位 WS</div><div class="v">{{ agg.n ? fmtShort(agg.median) : '—' }}</div></div>
      <div class="cell"><div class="k">均值 WS</div><div class="v">{{ agg.n ? fmtShort(agg.mean) : '—' }}</div></div>
      <div class="cell"><div class="k" title="司内前 ⌈n/3⌉ 的下限，与排班调研「强的人」同口径">前 1/3 阈值</div><div class="v">{{ agg.n ? fmtShort(agg.threshold) : '—' }}</div></div>
      <div class="cell"><div class="k">总 WS</div><div class="v">{{ agg.n ? fmtShort(agg.sum) : '—' }}</div></div>
      <div class="cell"><div class="k">不活跃 &gt;24h</div><div class="v d-plus">{{ agg.inactive }}</div></div>
      <div class="cell"><div class="k" title="入职 <30 天：流失 / 挖人信号">新人 &lt;30 天</div><div class="v d-new">{{ agg.newHires }}</div></div>
      <div v-if="wsState === 'none'" class="cell"><div class="k">属性总量</div><div class="v dim" style="font-weight:400;font-size:12px">未采 · 点「补全 WS」</div></div>
      <div v-else-if="wsState === 'partial'" class="cell"><div class="k">已采</div><div class="v">{{ done }}/{{ total }}</div></div>
    </div>

    <div v-if="wsState === 'partial'" class="cd-pg-row">
      <div class="cd-pg"><i :style="{ width: `${total ? Math.round(done / total * 100) : 0}%` }"></i></div>
      <span class="cd-pg-t">{{ done }}/{{ total }} · 已采实时入表，可随时中断</span>
      <button class="btn" @click="emit('abort-ws')">中断</button>
    </div>

    <div class="cd-fbar">
      <select class="in" :value="fPos" @change="onPos">
        <option value="all">全部岗位</option>
        <option v-for="p in positions" :key="p" :value="p">{{ p }}（{{ counts[p] || 0 }}）</option>
      </select>
      <button class="cd-fchip" :class="{ on: fStrong }" :disabled="!agg.n" :title="agg.n ? '司内属性总量前 ⌈n/3⌉（排班调研同口径）' : '先补全 WS'" @click="fStrong = !fStrong">
        只看强人 {{ agg.n ? agg.strong : '—' }}
      </button>
      <button class="cd-fchip" :class="{ on: fInact }" title="最后动作 >24h" @click="fInact = !fInact">只看不活跃 {{ agg.inactive }}</button>
      <button class="cd-fchip" :class="{ on: fNew }" title="入职 <30 天" @click="fNew = !fNew">只看新人 {{ agg.newHires }}</button>
      <span class="cd-fcount">显示 {{ shown.length }} / {{ rows.length }}</span>
    </div>

    <div class="tbl-wrap staff cd-tbl-wrap" :class="{ mine: isMine }">
      <table class="emp">
        <thead>
          <tr>
            <th v-for="c in cols" :key="c.key" :class="[c.g, { num: c.num, 'no-sort': c.noSort }]" :title="c.tip || ''" @click="onSort(c)">
              {{ c.label }}<span v-if="indicator(c.key)" class="cd-sort-ind">{{ indicator(c.key) }}</span>
            </th>
          </tr>
        </thead>
        <tbody>
          <tr v-for="r in shown" :key="r.id">
            <td v-for="c in cols" :key="c.key" :class="{ num: c.num }" v-html="cell(r, c.key)"></td>
          </tr>
          <tr v-if="!shown.length"><td class="dim" style="padding:10px" :colspan="cols.length">当前筛选无员工</td></tr>
        </tbody>
      </table>
    </div>

    <div class="cd-cards">
      <div v-for="r in shown" :key="r.id" class="cd-ecard">
        <div class="cd-e1">
          <span class="epos" :title="notes[r.position] || r.position">{{ r.position }}</span>
          <span class="ename">{{ esc(r.name) }} <span v-if="r.tier === 'high'" class="chip hi mini">强</span><span v-else-if="r.tier === 'low'" class="chip lo mini">弱</span></span>
          <span class="ews"><b>{{ wsText(r) }}</b></span>
        </div>
        <div class="cd-e2">
          <span>入职 {{ r.days ?? '—' }} 天</span><span>·</span>
          <span :class="{ 'c-yellow': isInactive(r) }">最后动作 {{ lastText(r) }}</span><span>·</span>
          <span class="cd-st" :title="r.stateDesc || ''"><i class="cd-dot" :style="{ background: stateOf(r)[1] }"></i>{{ stateOf(r)[0] }}</span>
        </div>
        <div v-if="isMine" class="cd-e2">
          <span>效能 {{ r.eff ?? '—' }}{{ negText(r) }}</span><span>·</span>
          <span>工资 ${{ fmtInt(r.wage) }}</span><span>·</span>
          <span>M/I/E {{ fmtShort(r.stats?.manual_labor) }}/{{ fmtShort(r.stats?.intelligence) }}/{{ fmtShort(r.stats?.endurance) }}</span>
        </div>
        <div v-else-if="r.rank != null" class="cd-e2"><span>全服 #{{ fmtInt(r.rank) }}</span></div>
      </div>
      <div v-if="!shown.length" class="dim" style="padding:10px 2px">当前筛选无员工</div>
    </div>
  </div>
</template>

<script setup lang="ts">
import { computed, ref } from 'vue';
import type { DetailStaffRow, DetailAggregate } from '../../lib/app/companyDetail';
import { fmtShort, fmtInt, ago, esc } from '../../lib/utils/format';

const props = defineProps<{
  rows: DetailStaffRow[];
  agg: DetailAggregate;
  isMine: boolean;
  wsState: 'mine' | 'none' | 'partial' | 'full';
  done: number;
  total: number;
  notes: Record<string, string>;
}>();
const emit = defineEmits<{ 'fill-ws': []; 'abort-ws': [] }>();

interface Col { key: string; label: string; g: string; num?: boolean; noSort?: boolean; tip?: string; cycle?: string[] }
const base: Col[] = [
  { key: 'pos', label: '岗位', g: 'g-basic' },
  { key: 'name', label: '员工', g: 'g-basic' },
  { key: 'ws', label: 'WS 总量', g: 'g-ws', num: true },
];
const cols = computed<Col[]>(() => base.concat(props.isMine ? [
  { key: 'stats', label: '分项 M/I/E', g: 'g-ws', num: true, cycle: ['m', 'i', 'e'], tip: '仅我司（Full）：官方只对有权限的公司下发三项分项；点表头依次按 M / I / E 排' },
  { key: 'eff', label: '效能', g: 'g-eff', num: true, tip: 'effectiveness.total + 负分项徽标（药=毒瘾 / 离=不活跃）' },
  { key: 'wage', label: '工资', g: 'g-ext', num: true, tip: '仅我司；他司员工工资官方不提供' },
  { key: 'days', label: '入职', g: 'g-act', num: true },
  { key: 'last', label: '最后动作', g: 'g-act', num: true, tip: '>24h 标黄 = 不活跃信号' },
  { key: 'state', label: '状态', g: 'g-ext' },
] : [
  { key: 'rank', label: '全服排名', g: 'g-ws', num: true, tip: 'hof.working_stats.rank，顺带拿到 0 额外成本' },
  { key: 'days', label: '入职', g: 'g-act', num: true },
  { key: 'last', label: '最后动作', g: 'g-act', num: true, tip: '>24h 标黄 = 不活跃信号' },
  { key: 'state', label: '状态', g: 'g-ext' },
]));

const sortKey = ref('ws');
const sortDir = ref(-1);
const fPos = ref('all');
const fStrong = ref(false);
const fInact = ref(false);
const fNew = ref(false);
const counts = computed(() => {
  const out: Record<string, number> = {};
  for (const r of props.rows) out[r.position] = (out[r.position] || 0) + 1;
  return out;
});
const positions = computed(() => Object.keys(counts.value).sort((a, b) => (counts.value[b] || 0) - (counts.value[a] || 0) || a.localeCompare(b)));

const STATE: Record<string, [string, string]> = {
  Online: ['在线', '#4ade80'], Idle: ['闲置', '#facc15'], Offline: ['离线', '#8a919b'],
  Hospital: ['医院', '#ef4444'], Traveling: ['旅行', '#38bdf8'], Jail: ['监狱', '#c084fc'],
};
const stateOf = (r: DetailStaffRow): [string, string] => STATE[r.state || ''] || [r.state || '—', '#8a919b'];
const isInactive = (r: DetailStaffRow): boolean => r.last != null && (Date.now() / 1000 - r.last) > 86400;
const lastText = (r: DetailStaffRow): string => (r.last ? `${ago(r.last)}前` : '—');
const wsText = (r: DetailStaffRow): string => {
  if (r.total != null) return fmtShort(r.total);
  return !props.isMine && props.wsState !== 'full' ? '未采' : '—';
};
const NEG_LABEL: Record<string, string> = {
  drug_addiction: '药', alcohol_addiction: '酒', inactive: '离', hospital: '医',
  jail: '狱', traveling: '行', sleeping: '睡', illness: '病',
};
const negText = (r: DetailStaffRow): string => Object.entries(r.neg || {})
  .map(([k, v]) => `${NEG_LABEL[k] || k}-${v}`).join(' ');

const valueOf = (r: DetailStaffRow, key: string): string | number | null => {
  switch (key) {
    case 'pos': return r.position;
    case 'name': return r.name;
    case 'ws': return r.total;
    case 'rank': return r.rank;
    case 'm': return r.stats?.manual_labor ?? null;
    case 'i': return r.stats?.intelligence ?? null;
    case 'e': return r.stats?.endurance ?? null;
    case 'stats': return r.stats ? r.stats.manual_labor + r.stats.intelligence + r.stats.endurance : null;
    case 'eff': return r.eff;
    case 'wage': return r.wage;
    case 'days': return r.days;
    case 'last': return r.last;
    case 'state': return stateOf(r)[0];
    default: return null;
  }
};
const shown = computed(() => {
  let out = props.rows.slice();
  if (fPos.value !== 'all') out = out.filter((r) => r.position === fPos.value);
  if (fStrong.value) out = out.filter((r) => r.tier === 'high');
  if (fInact.value) out = out.filter(isInactive);
  if (fNew.value) out = out.filter((r) => r.days != null && r.days < 30);
  const key = sortKey.value;
  return out.sort((a, b) => {
    const va = valueOf(a, key), vb = valueOf(b, key);
    if (va == null && vb == null) return 0;
    if (va == null) return 1;                    // 缺值一律沉底（需求 §4.3.3）
    if (vb == null) return -1;
    if (typeof va === 'string' || typeof vb === 'string') return String(va).localeCompare(String(vb)) * sortDir.value;
    return (Number(va) - Number(vb)) * sortDir.value;
  });
});
function onPos(e: Event): void { fPos.value = (e.target as HTMLSelectElement).value; }
function onSort(c: Col): void {
  if (c.noSort) return;
  if (c.cycle) {
    const i = c.cycle.indexOf(sortKey.value);
    sortKey.value = c.cycle[(i + 1) % c.cycle.length];
    sortDir.value = -1;
  } else if (sortKey.value === c.key) {
    sortDir.value = -sortDir.value;
  } else {
    sortKey.value = c.key;
    sortDir.value = (c.key === 'pos' || c.key === 'name' || c.key === 'state') ? 1 : -1;
  }
}
function indicator(key: string): string {
  const c = cols.value.find((x) => x.key === key);
  if (c?.cycle && c.cycle.includes(sortKey.value)) return `${sortKey.value.toUpperCase()}${sortDir.value > 0 ? '▲' : '▼'}`;
  return sortKey.value === key ? (sortDir.value > 0 ? '▲' : '▼') : '';
}

function cell(r: DetailStaffRow, key: string): string {
  const tip = (s: string): string => ` title="${esc(s)}"`;
  switch (key) {
    case 'pos': return `<span${tip(props.notes[r.position] || r.position)}>${esc(r.position)}</span>`;
    case 'name': {
      const chip = r.tier === 'high'
        ? '<span class="chip hi mini" title="司内属性总量前 ⌈n/3⌉（排班调研同口径）">强</span>'
        : r.tier === 'low' ? '<span class="chip lo mini" title="司内属性总量后 ⌈n/3⌉">弱</span>' : '';
      return `<span class="cd-nm"${tip('外链 torn.com 玩家页')}>${esc(r.name)}</span>${chip}`;
    }
    case 'ws': return r.total != null ? `<b>${fmtShort(r.total)}</b>`
      : (!props.isMine && props.wsState !== 'full' ? '<span class="chip est" title="逐人 /user/{id}/hof 1 次请求">未采</span>' : '<span class="dim">—</span>');
    case 'rank': return r.rank != null ? `<span class="dim">#${fmtInt(r.rank)}</span>` : '<span class="dim">—</span>';
    case 'stats': return `${fmtShort(r.stats?.manual_labor)}<span class="dim"> · </span>${fmtShort(r.stats?.intelligence)}<span class="dim"> · </span>${fmtShort(r.stats?.endurance)}`;
    case 'eff': {
      const neg = Object.entries(r.neg || {}).map(([k, v]) =>
        `<span class="cd-mbadge" title="${esc(k)} 效能惩罚">${NEG_LABEL[k] || k} -${v}</span>`).join('');
      return `<b>${r.eff ?? '—'}</b>${neg}`;
    }
    case 'wage': return r.wage != null ? `$${fmtInt(r.wage)}` : '—';
    case 'days': {
      const chip = r.days != null && r.days < 7 ? '<span class="chip mid mini">新招</span>'
        : r.days != null && r.days < 30 ? '<span class="chip mid mini">新</span>' : '';
      return `${r.days ?? '—'} 天${chip}`;
    }
    case 'last': return `<span${isInactive(r) ? ' class="c-yellow" title="最后动作 >24h = 不活跃"' : ''}>${lastText(r)}</span>`;
    case 'state': {
      const [label, color] = stateOf(r);
      return `<span class="cd-st"><i class="cd-dot" style="background:${color}"></i>${esc(label)}</span>`;
    }
  }
  return '';
}
</script>
