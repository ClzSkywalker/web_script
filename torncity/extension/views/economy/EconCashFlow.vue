<template>
  <div class="econ-flow">
    <!-- 工具条：方向 / 搜索 / 粒度 / 展开 / 合计 -->
    <div class="econ-flow-bar">
      <button v-for="d in DIRS" :key="d.key" class="econ-chip" :class="{ on: dir === d.key }" @click="setDir(d.key)">
        {{ d.label }}<span v-if="d.key !== 'all'" class="cnt">{{ dirCount(d.key) }}</span>
      </button>
      <input v-model="q" class="in econ-flow-q" placeholder="搜科目 / 规则 / 标题" @input="page = 1">
      <span class="econ-seg">
        <button :class="{ on: grain === 'each' }" @click="setGrain('each')">逐笔</button>
        <button :class="{ on: grain === 'day' }" @click="setGrain('day')">按日</button>
      </span>
      <button class="econ-chip" :class="{ on: collapse }"
        title="除时间外完全相同（科目 / 方向 / 金额 / 说明一致）的流水折成一条，标 ×N 与时间跨度；合计不受影响"
        @click="toggleCollapse">折叠重复</button>
      <span class="econ-seg">
        <button :disabled="!pageGroups.length" @click="expandPage">全部展开</button>
        <button :disabled="!expanded.size && !openDays.size" @click="collapseAll">全部收起</button>
      </span>
      <span class="faint econ-flow-scope">{{ grain === 'day' ? `作用于本页 ${pageDayRows.length} 天` : `作用于本页 ${pageGroups.length} ${collapse ? '组' : '笔'}` }}</span>
      <span class="spacer"></span>
      <span class="dim num econ-flow-sum">
        匹配 <b>{{ filtered.length }}</b> 笔<template v-if="collapse"> · 折叠 <b>{{ groups.length }}</b> 组</template> ·
        收 <b class="pos">{{ fmtShort(sumIn) }}</b> · 支 <b class="neg">{{ fmtShort(sumOut) }}</b> ·
        净 <b :class="sumNet >= 0 ? 'pos' : 'neg'">{{ fmtShort(sumNet) }}</b>
      </span>
    </div>

    <!-- 逐笔 -->
    <ShellTable v-if="grain === 'each'" :shell="shell" @sort="onSort">
      <template v-for="g in pageGroups" :key="g.row.id">
        <tr class="econ-flow-row" :class="{ open: expanded.has(g.row.id) }" :data-id="g.row.id" @click="toggleRow(g.row.id)">
          <td class="dim econ-ts">
            <span class="econ-caret">{{ expanded.has(g.row.id) ? '▾' : '▸' }}</span>{{ fmtClock(g.row.ts) }}
            <span v-if="g.count > 1" class="badge b-blue econ-xn"
              :title="`${g.count} 笔期间完全相同的流水：${fmtClock(g.from)} – ${fmtClock(g.to)}`">×{{ g.count }}</span>
          </td>
          <td>{{ g.row.label }}</td>
          <td class="dim" :title="g.row.officialCat">{{ g.row.officialCat || '—' }}</td>
          <td><span class="badge" :class="g.row.dir === 'in' ? 'b-green' : 'b-red'">{{ g.row.dir === 'in' ? '入' : '出' }}</span></td>
          <td class="num" :class="g.row.dir === 'in' ? 'pos' : 'neg'">{{ g.row.dir === 'in' ? '+' : '−' }}{{ fmtShort(g.row.amount) }}</td>
          <td class="dim econ-flow-desc" :title="g.row.title">
            {{ g.row.titleZh || g.row.title }}<span v-if="g.row.titleZh" class="econ-flow-en">{{ g.row.title }}</span>
          </td>
        </tr>
        <tr v-if="expanded.has(g.row.id)" class="econ-flow-sub">
          <td :colspan="COLS.length" class="econ-sub-cell">
            <div v-if="g.count > 1" class="econ-sub-line">
              <span class="econ-sub-k">折叠</span>
              <span>共 <b>{{ g.count }}</b> 笔 · {{ fmtClock(g.from) }} – {{ fmtClock(g.to) }}
                （每笔 {{ fmtShort(g.row.amount) }}，合计 {{ fmtShort(g.row.amount * g.count) }}）</span>
            </div>
            <div class="econ-sub-line">
              <span class="econ-sub-k">大类型</span>
              <span class="econ-sub-en">{{ g.row.catEn || '—' }}</span>
              <span v-if="g.row.officialCat" class="econ-sub-zh">{{ g.row.officialCat }}</span>
            </div>
            <div class="econ-sub-line">
              <span class="econ-sub-k">小类型</span>
              <span class="econ-sub-en">{{ g.row.title || '—' }}</span>
              <span v-if="g.row.titleZh" class="econ-sub-zh">{{ g.row.titleZh }}</span>
            </div>
            <div class="econ-sub-line">
              <span class="econ-sub-k">规则</span>
              <span>{{ g.row.ruleLabel || g.row.ruleId }}<template v-if="g.row.missing"><span
                class="badge b-yellow" style="margin-left:6px">日志无金额</span></template></span>
            </div>
            <div class="econ-sub-line">
              <span class="econ-sub-k">data</span>
              <span class="econ-raw">{{ g.row.raw || '（该条日志没有可摘要的 data 字段）' }}</span>
            </div>
          </td>
        </tr>
      </template>
      <tr v-if="!pageGroups.length">
        <td colspan="6" class="dim" style="text-align:center;padding:16px">
          {{ q ? `没有匹配「${q}」的流水` : '该区间没有现金流水' }}
        </td>
      </tr>
    </ShellTable>

    <!-- 按日 -->
    <ShellTable v-else :shell="dayShell" @sort="onDaySort">
      <template v-for="d in pageDayRows" :key="d.date">
        <tr class="econ-flow-row econ-flow-day" :class="{ open: openDays.has(d.date) }" :data-day="d.date" @click="toggleDay(d.date)">
          <td class="econ-ts"><span class="econ-caret">{{ openDays.has(d.date) ? '▾' : '▸' }}</span>{{ d.date.slice(5) }}
            <span class="faint">{{ WEEK[d.date] }}</span></td>
          <td class="num pos">+{{ fmtShort(d.income) }}</td>
          <td class="num neg">−{{ fmtShort(d.expense) }}</td>
          <td class="num" :class="d.net >= 0 ? 'pos' : 'neg'">{{ d.net >= 0 ? '+' : '−' }}{{ fmtShort(Math.abs(d.net)) }}</td>
          <td class="num dim">{{ d.count }}</td>
          <td class="econ-day-top">
            <span v-for="t in topOfDay(d.date)" :key="t.label" class="econ-day-tag"
              :class="t.dir === 'in' ? 'pos' : 'neg'" :title="`${t.label} ${t.dir === 'in' ? '+' : '−'}${fmtShort(t.amount)}`">
              {{ t.label }} {{ t.dir === 'in' ? '+' : '−' }}{{ fmtShort(t.amount) }}
            </span>
            <span v-if="!topOfDay(d.date).length" class="faint">—</span>
          </td>
          <td class="num econ-day-cum" :class="d.cumulative >= 0 ? 'pos' : 'neg'">
            {{ d.cumulative >= 0 ? '+' : '−' }}{{ fmtShort(Math.abs(d.cumulative)) }}
            <i class="econ-cum-bar" :style="{ width: cumWidth(d.cumulative) }"></i>
          </td>
        </tr>
        <tr v-if="openDays.has(d.date)" class="econ-flow-sub">
          <td :colspan="DAY_COLS.length" class="econ-sub-cell">
            <div class="econ-day-list">
              <div class="econ-day-line econ-day-line-head">
                <span>时间</span><span>科目</span><span>官方类别</span><span>金额</span>
              </div>
              <div v-for="g in dayGroupsAll(d.date)" :key="g.row.id + ':' + g.row.ts"
                class="econ-day-line" :title="`${g.row.title}${g.row.titleZh ? ' / ' + g.row.titleZh : ''}`">
                <span class="num faint">{{ fmtClock(g.row.ts).slice(6) }}</span>
                <span class="econ-day-km">{{ g.row.label }}
                  <span v-if="g.count > 1" class="badge b-blue econ-xn">×{{ g.count }}</span></span>
                <span class="faint">{{ g.row.officialCat || '—' }}</span>
                <span class="num" :class="g.row.dir === 'in' ? 'pos' : 'neg'">{{ g.row.dir === 'in' ? '+' : '−' }}{{ fmtShort(g.row.amount) }}</span>
              </div>
              <div v-if="!dayGroupsAll(d.date).length" class="dim">这一天没有现金流水</div>
            </div>
          </td>
        </tr>
      </template>
      <tr v-if="!pageDayRows.length">
        <td colspan="6" class="dim" style="text-align:center;padding:16px">该区间没有现金流水</td>
      </tr>
    </ShellTable>

    <Pager v-if="pages > 1" v-model:page="page" :pages="pages"
      :total="grain === 'day' ? days.length : (collapse ? groups.length : filtered.length)"
      :unit="grain === 'day' ? '天' : (collapse ? '组' : '笔')" :per="per" :pers="PERS" @update:per="setPer" />

  </div>
</template>

<script setup lang="ts">
// 现金明细（方案 §5）：时间倒序的逐笔流水 + 按日（含累计净额）两种粒度。
// 数据来自 store.flows.cash（与报表同一份解析结果），切粒度 / 筛选 / 翻页全在前端，零请求。
import { computed, ref, watch } from 'vue';
import Pager from '../../components/Pager.vue';
import ShellTable from '../../components/ShellTable.vue';
import { cashFlowKey, dailyCashFlow, groupDuplicates, type CashFlowRow, type FlowGroup } from '../../lib/economy';
import { tableShell, type TableCol } from '../../lib/ui/tableShell';
import { fmtClock, fmtShort } from '../../lib/utils/format';

const props = defineProps<{ rows: CashFlowRow[] }>();

const PERS = [30, 50, 100];
const WEEK: Record<string, string> = { 0: '日', 1: '一', 2: '二', 3: '三', 4: '四', 5: '五', 6: '六' };
const DIRS = [
  { key: 'all' as const, label: '全部' },
  { key: 'in' as const, label: '收入' },
  { key: 'out' as const, label: '支出' },
];

const dir = ref<'all' | 'in' | 'out'>('all');
const q = ref('');
const grain = ref<'each' | 'day'>('each');
/** 折叠重复流水（除时间外完全相同的折成一条） */
const collapse = ref(true);
const page = ref(1);
const per = ref(PERS[0]);
const sortKey = ref('ts');
const sortDir = ref(2);
const daySortKey = ref('date');
const daySortDir = ref(2);
/** 展开态：逐笔按行 id、按日按日期；只作用于当前页（见方案 §5.10） */
const expanded = ref(new Set<string>());
const openDays = ref(new Set<string>());

const COLS: TableCol[] = [
  { key: 'ts', label: '时间', w: 126, group: 'basic', sticky: true, cls: 'num' },
  { key: 'label', label: '科目', w: 132, group: 'basic' },
  { key: 'cat', label: '官方类别', w: 84, group: 'ws' },
  { key: 'dir', label: '方向', w: 56, group: 'ws' },
  { key: 'amount', label: '金额', w: 92, group: 'eff', cls: 'num' },
  { key: 'title', label: '说明', w: 210, group: 'ext' },
];

const DAY_COLS: TableCol[] = [
  { key: 'date', label: '日期', w: 96, group: 'basic', sticky: true, cls: 'num' },
  { key: 'income', label: '收入', w: 96, group: 'eff', cls: 'num' },
  { key: 'expense', label: '支出', w: 96, group: 'eff', cls: 'num' },
  { key: 'net', label: '净额', w: 96, group: 'ws', cls: 'num' },
  { key: 'count', label: '笔数', w: 50, group: 'act', cls: 'num' },
  { key: 'top', label: '主要科目', w: 196, group: 'ext' },
  { key: 'cumulative', label: '累计净额', w: 114, group: 'ext', cls: 'num' },
];

const TIPS: Record<string, string> = {
  ts: '按时间排序（降 → 升 → 回默认）。一条日志 = 一行，金额是该条日志全部现金分录之和',
  amount: '日志 data 里的金额；手动科目按区间天数摊销',
  cat: '官方日志自带的一级分类（details.category）的中文名，原样来自 api.torn.com，不是我们猜的',
  label: '科目：我们的财务口径（标题细分 + 官方类别兜底），规则与英文原型在行展开里',
  cumulative: '从区间首日一路加到当天：一眼看出哪几天在赚、哪几天在亏',
};
const DAY_TIPS: Record<string, string> = {
  date: '按日期排序（降 → 升 → 回默认）',
  net: '当日收入 − 当日支出',
  cumulative: '从区间首日累加到当天（与排序方向无关）',
};

const shell = computed(() => tableShell(COLS, { sortKey: sortKey.value, sortDir: sortDir.value, tips: TIPS }));
const dayShell = computed(() => tableShell(DAY_COLS, { sortKey: daySortKey.value, sortDir: daySortDir.value, tips: DAY_TIPS }));

const filtered = computed(() => {
  const needle = q.value.trim().toLowerCase();
  return props.rows.filter((row) => {
    if (dir.value !== 'all' && row.dir !== dir.value) return false;
    if (!needle) return true;
    return row.label.toLowerCase().includes(needle)
      || (row.ruleLabel || '').toLowerCase().includes(needle)
      || row.officialCat.toLowerCase().includes(needle)
      || row.titleZh.toLowerCase().includes(needle)
      || row.title.toLowerCase().includes(needle);
  });
});

const sorted = computed(() => {
  const key = sortKey.value;
  const sign = sortDir.value === 1 ? 1 : -1;
  if (!sortDir.value || key === 'ts') return [...filtered.value].sort((a, b) => (b.ts - a.ts) * (sortDir.value === 1 ? -1 : 1));
  return [...filtered.value].sort((a, b) => {
    const av = a.amount;
    const bv = b.amount;
    if (av === bv) return b.ts - a.ts;
    return (av - bv) * sign;
  });
});

const sumIn = computed(() => filtered.value.filter((x) => x.dir === 'in').reduce((s, x) => s + x.amount, 0));
const sumOut = computed(() => filtered.value.filter((x) => x.dir === 'out').reduce((s, x) => s + x.amount, 0));
const sumNet = computed(() => sumIn.value - sumOut.value);

/** 折叠后的组：count = 1 表示没合并；合计仍用未折叠的 filtered 算，所以折叠不影响对账 */
const groups = computed<FlowGroup<CashFlowRow>[]>(() => (collapse.value
  ? groupDuplicates(sorted.value, cashFlowKey)
  : sorted.value.map((row) => ({ row, count: 1, from: row.ts, to: row.ts }))));

const pages = computed(() => Math.max(1, Math.ceil((grain.value === 'day' ? days.value.length : groups.value.length) / per.value)));
const pageGroups = computed(() => groups.value.slice((page.value - 1) * per.value, page.value * per.value));

const days = computed(() => {
  const list = dailyCashFlow(filtered.value);
  if (!daySortDir.value || daySortKey.value === 'date') {
    return daySortDir.value === 1 ? [...list].reverse() : list;
  }
  const sign = daySortDir.value === 1 ? 1 : -1;
  return [...list].sort((a, b) => (a.net - b.net) * sign || (a.date < b.date ? 1 : -1));
});
const pageDayRows = computed(() => days.value.slice((page.value - 1) * per.value, page.value * per.value));

const dayAll = (date: string) => sorted.value.filter((row) => row.ts >= Date.parse(date + 'T00:00:00Z') / 1000
  && row.ts <= Date.parse(date + 'T23:59:59Z') / 1000);
const dayGroupsAll = (date: string): FlowGroup<CashFlowRow>[] => (collapse.value
  ? groupDuplicates(dayAll(date), cashFlowKey)
  : dayAll(date).map((row) => ({ row, count: 1, from: row.ts, to: row.ts })));
/**
 * 每天的「主要科目」：按科目把当天流水加起来，取金额最大的前三个。
 * 不展开也能看出这一天钱主要进出在哪（弹药 −60k / 赛车 −10k），比只有总数有用。
 */
const topByDay = computed(() => {
  const out = new Map<string, { label: string; amount: number; dir: 'in' | 'out' }[]>();
  for (const d of days.value) {
    const acc = new Map<string, { label: string; amount: number; dir: 'in' | 'out' }>();
    for (const r of dayAll(d.date)) {
      const hit = acc.get(r.label) ?? { label: r.label, amount: 0, dir: r.dir };
      hit.amount += r.amount;
      acc.set(r.label, hit);
    }
    out.set(d.date, [...acc.values()].sort((a, b) => b.amount - a.amount).slice(0, 3));
  }
  return out;
});
const topOfDay = (date: string) => topByDay.value.get(date) ?? [];

/** 累计净额那条细条：按区间内最大绝对值归一，用来看「哪几天把曲线拉上去/拽下来」 */
const cumMax = computed(() => Math.max(1, ...days.value.map((d) => Math.abs(d.cumulative))));
const cumWidth = (v: number) => `${Math.round((Math.abs(v) / cumMax.value) * 100)}%`;

function dirCount(key: 'in' | 'out'): number {
  return props.rows.filter((row) => row.dir === key).length;
}

function setDir(key: 'all' | 'in' | 'out') {
  dir.value = key;
  page.value = 1;
  expanded.value = new Set();
  openDays.value = new Set();
}

function setGrain(next: 'each' | 'day') {
  grain.value = next;
  page.value = 1;
  expanded.value = new Set();
  openDays.value = new Set();
}

function setPer(n: number) {
  per.value = n;
  page.value = 1;
}

function onSort(key: string) {
  if (key !== 'ts' && key !== 'amount') return;
  if (sortKey.value !== key) { sortKey.value = key; sortDir.value = 2; return; }
  if (sortDir.value === 2) { sortDir.value = 1; return; }
  sortKey.value = 'ts';
  sortDir.value = 2;
}

function onDaySort(key: string) {
  if (key !== 'date' && key !== 'net') return;
  if (daySortKey.value !== key) { daySortKey.value = key; daySortDir.value = 2; return; }
  if (daySortDir.value === 2) { daySortDir.value = 1; return; }
  daySortKey.value = 'date';
  daySortDir.value = 2;
}

function toggleRow(id: string) {
  const next = new Set(expanded.value);
  if (next.has(id)) next.delete(id); else next.add(id);
  expanded.value = next;
}

function toggleDay(date: string) {
  const next = new Set(openDays.value);
  if (next.has(date)) next.delete(date); else next.add(date);
  openDays.value = next;
}

/** 全部展开 / 全部收起：只作用于当前页（30 天 900+ 笔，全区间展开会渲染上万行） */
function expandPage() {
  if (grain.value === 'day') { openDays.value = new Set(pageDayRows.value.map((d) => d.date)); return; }
  expanded.value = new Set(pageGroups.value.map((g) => g.row.id));
}

function toggleCollapse() {
  collapse.value = !collapse.value;
  page.value = 1;
  expanded.value = new Set();
}

function collapseAll() {
  expanded.value = new Set();
  openDays.value = new Set();
}

watch([filtered, per, collapse], () => { page.value = 1; });
watch(pages, (n) => { if (page.value > n) page.value = n; });
</script>
