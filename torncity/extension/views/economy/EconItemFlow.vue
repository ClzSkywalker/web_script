<template>
  <div class="econ-flow">
    <div class="econ-flow-bar">
      <button v-for="d in KINDS" :key="d.key" class="econ-chip" :class="{ on: kind === d.key }" @click="setKind(d.key)">
        {{ d.label }}<span v-if="d.key !== 'all'" class="cnt">{{ kindCount(d.key) }}</span>
      </button>
      <input v-model="q" class="in econ-flow-q" placeholder="搜物品 / 规则" @input="page = 1">
      <span class="econ-seg">
        <button :class="{ on: grain === 'each' }" @click="setGrain('each')">逐笔</button>
        <button :class="{ on: grain === 'day' }" @click="setGrain('day')">按日</button>
      </span>
      <button class="econ-chip" :class="{ on: collapse }"
        title="除时间外完全相同（物品 / 性质 / 数量 / 金额 / 说明一致）的流水折成一条，标 ×N 与时间跨度；合计不受影响"
        @click="toggleCollapse">折叠重复</button>
      <span class="econ-seg">
        <button :disabled="!pageGroups.length" @click="expandPage">全部展开</button>
        <button :disabled="!expanded.size && !openDays.size" @click="collapseAll">全部收起</button>
      </span>
      <span class="faint econ-flow-scope">{{ grain === 'day' ? `作用于本页 ${pageDayRows.length} 天` : `作用于本页 ${pageGroups.length} ${collapse ? '组' : '笔'}` }}</span>
      <span class="spacer"></span>
      <span class="dim num econ-flow-sum">
        匹配 <b>{{ filtered.length }}</b> 笔<template v-if="collapse && grain === 'each'"> · 折叠 <b>{{ groups.length }}</b> 组</template> ·
        流入 <b class="pos">{{ fmtShort(sumIn) }}</b> · 卖出 <b class="warn">{{ fmtShort(sumSale) }}</b> ·
        消耗 <b class="neg">{{ fmtShort(sumUse) }}</b>
      </span>
    </div>

    <!-- 逐笔 -->
    <ShellTable v-if="grain === 'each'" :shell="shell" @sort="onSort">
      <template v-for="g in pageGroups" :key="rowKey(g.row)">
        <tr class="econ-flow-row" :class="{ open: expanded.has(rowKey(g.row)) }" @click="toggleRow(rowKey(g.row))">
          <td class="dim econ-ts">
            <span class="econ-caret">{{ expanded.has(rowKey(g.row)) ? '▾' : '▸' }}</span>{{ fmtClock(g.row.ts) }}
            <span v-if="g.count > 1" class="badge b-blue econ-xn"
              :title="`${g.count} 笔期间完全相同的流水：${fmtClock(g.from)} – ${fmtClock(g.to)}`">×{{ g.count }}</span>
          </td>
          <td>
            <img v-if="g.row.itemId > 0" class="econ-flow-icon" :src="iconUrl(g.row.itemId)" :alt="g.row.name" loading="lazy">
            <img v-else-if="stockIcon(g.row.itemId)" class="econ-flow-icon econ-icon-stock" :src="stockIcon(g.row.itemId)"
              :alt="g.row.name" loading="lazy" :title="`${g.row.name} · 官方股票 logo`">
            <span v-else class="econ-icon-pts">{{ g.row.itemId === -1 ? 'P' : '股' }}</span>
            {{ g.row.name }}
          </td>
          <td><span class="badge" :class="KIND_BADGE[g.row.kind]">{{ KIND_LABEL[g.row.kind] }}</span></td>
          <td class="num">{{ g.row.kind === 'in' ? '+' : '−' }}{{ g.row.qty }}</td>
          <td class="num dim">{{ g.row.unitPrice == null ? '无价' : fmtShort(g.row.unitPrice) }}</td>
          <td class="num" :class="g.row.kind === 'in' ? 'pos' : 'neg'">{{ g.row.kind === 'in' ? '+' : '−' }}{{ fmtShort(g.row.amount) }}</td>
          <td class="dim" :title="g.row.officialCat">{{ g.row.officialCat || '—' }}</td>
          <td class="dim econ-flow-desc" :title="g.row.title">
            {{ g.row.titleZh || g.row.title }}<span v-if="g.row.titleZh" class="econ-flow-en">{{ g.row.title }}</span>
          </td>
        </tr>
        <tr v-if="expanded.has(rowKey(g.row))" class="econ-flow-sub">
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
              <span>{{ g.row.ruleLabel || g.row.ruleId }}<template v-if="!g.row.unitPrice"><span
                class="badge b-yellow" style="margin-left:6px">无价：金额按日志给的实付 / 实收或 0 计</span></template></span>
            </div>
            <div class="econ-sub-line">
              <span class="econ-sub-k">data</span>
              <span class="econ-raw">{{ g.row.raw || '（该条日志没有可摘要的 data 字段）' }}</span>
            </div>
          </td>
        </tr>
      </template>
      <tr v-if="!pageGroups.length">
        <td colspan="8" class="dim" style="text-align:center;padding:16px">
          {{ q ? `没有匹配「${q}」的流水` : '该区间没有物品流入 / 消耗' }}
        </td>
      </tr>
    </ShellTable>

    <!-- 按日 -->
    <ShellTable v-else :shell="dayShell" @sort="onDaySort">
      <template v-for="d in pageDayRows" :key="d.date">
        <tr class="econ-flow-row econ-flow-day" :class="{ open: openDays.has(d.date) }" :data-day="d.date" @click="toggleDay(d.date)">
          <td class="econ-ts"><span class="econ-caret">{{ openDays.has(d.date) ? '▾' : '▸' }}</span>{{ d.date.slice(5) }}
            <span class="faint">{{ WEEK[d.date] }}</span></td>
          <td class="num pos">+{{ fmtShort(d.valueIn) }}</td>
          <td class="num warn">−{{ fmtShort(d.valueSale) }}</td>
          <td class="num neg">−{{ fmtShort(d.valueConsume) }}</td>
          <td class="num" :class="d.net >= 0 ? 'pos' : 'neg'">{{ d.net >= 0 ? '+' : '−' }}{{ fmtShort(Math.abs(d.net)) }}</td>
          <td class="num dim">{{ d.count }}</td>
          <td class="econ-day-top">
            <span v-for="t in topOfDay(d.date)" :key="t.name" class="econ-day-tag"
              :class="t.net >= 0 ? 'pos' : 'neg'" :title="`${t.name}：流入 +${fmtShort(t.valueIn)} · 卖出 −${fmtShort(t.valueSale)} · 消耗 −${fmtShort(t.valueConsume)}`">
              {{ t.name }} {{ t.net >= 0 ? '+' : '−' }}{{ fmtShort(Math.abs(t.net)) }}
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
                <span>时间</span><span>物品</span><span>数量</span><span>金额</span>
              </div>
              <div v-for="g in dayGroupsAll(d.date)" :key="g.row.id + ':' + g.row.itemId"
                class="econ-day-line" :title="`${g.row.title}${g.row.titleZh ? ' / ' + g.row.titleZh : ''}`">
                <span class="num faint">{{ fmtClock(g.row.ts).slice(6) }}</span>
                <span class="econ-day-km">{{ g.row.name }}
                  <span class="badge" :class="KIND_BADGE[g.row.kind]">{{ KIND_LABEL[g.row.kind] }}</span>
                  <span v-if="g.count > 1" class="badge b-blue econ-xn">×{{ g.count }}</span></span>
                <span class="num">{{ g.row.kind === 'in' ? '+' : '−' }}{{ fmtQty(g.row.qty) }}</span>
                <span class="num" :class="g.row.kind === 'in' ? 'pos' : 'neg'">{{ g.row.kind === 'in' ? '+' : '−' }}{{ fmtShort(g.row.amount) }}</span>
              </div>
              <div v-if="!dayGroupsAll(d.date).length" class="dim">这一天没有物品流水</div>
            </div>
          </td>
        </tr>
      </template>
      <tr v-if="!pageDayRows.length">
        <td :colspan="DAY_COLS.length" class="dim" style="text-align:center;padding:16px">
          {{ q ? `没有匹配「${q}」的流水` : '该区间没有物品流入 / 消耗' }}
        </td>
      </tr>
    </ShellTable>

    <Pager v-if="pages > 1" v-model:page="page" :pages="pages"
      :total="grain === 'day' ? days.length : (collapse ? groups.length : filtered.length)"
      :unit="grain === 'day' ? '天' : (collapse ? '组' : '笔')" :per="per" :pers="PERS" @update:per="setPer" />

    <div class="econ-flow-foot">
      <span class="faint">
        金额一律按发生当日市值（max 官方回收价 / 官方估值）；卖出与消耗分开记：卖出是对冲项（钱进了现金收入），消耗才是真花钱。
        帮派物资（表外备忘）不进本表，去「物品账」里看数量。按日视图的「库存变动」从区间首日累加到当天。
      </span>
    </div>
  </div>
</template>

<script setup lang="ts">
// 物品明细（方案 §5）：逐笔 / 按日两种粒度（按日为默认，与现金明细一致）；
// 逐笔一条物品分录一行、按日按 UTC 自然日折叠并给累计库存变动；一条日志的每个物品分录各一行。
import { computed, ref, watch } from 'vue';
import Pager from '../../components/Pager.vue';
import ShellTable from '../../components/ShellTable.vue';
import {
  dailyItemFlow, groupDuplicates, itemFlowKey, itemIconUrl, rowsOnDay, stockLogoOfItem,
  type FlowGroup, type ItemFlowRow,
} from '../../lib/economy';
import { tableShell, type TableCol } from '../../lib/ui/tableShell';
import { fmtClock, fmtShort } from '../../lib/utils/format';

const props = defineProps<{ rows: ItemFlowRow[] }>();

const PERS = [30, 50, 100];
const WEEK: Record<string, string> = { 0: '日', 1: '一', 2: '二', 3: '三', 4: '四', 5: '五', 6: '六' };
const KINDS = [
  { key: 'all' as const, label: '全部' },
  { key: 'in' as const, label: '流入' },
  { key: 'sale' as const, label: '卖出' },
  { key: 'use' as const, label: '消耗' },
];
const KIND_LABEL: Record<ItemFlowRow['kind'], string> = { in: '流入', sale: '卖出', use: '消耗' };
const KIND_BADGE: Record<ItemFlowRow['kind'], string> = { in: 'b-green', sale: 'b-yellow', use: 'b-red' };

const kind = ref<'all' | 'in' | 'sale' | 'use'>('all');
/** 折叠重复流水（除时间外完全相同的折成一条） */
const collapse = ref(true);
const q = ref('');
/** 粒度：默认按日（先看趋势，再下钻到某一天） */
const grain = ref<'each' | 'day'>('day');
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
  { key: 'item', label: '物品', w: 150, group: 'basic' },
  { key: 'kind', label: '性质', w: 58, group: 'ws' },
  { key: 'qty', label: '数量', w: 54, group: 'eff', cls: 'num' },
  { key: 'unit', label: '单价', w: 76, group: 'eff', cls: 'num' },
  { key: 'amount', label: '金额', w: 92, group: 'eff', cls: 'num' },
  { key: 'cat', label: '官方类别', w: 84, group: 'act' },
  { key: 'title', label: '说明', w: 190, group: 'ext' },
];

const DAY_COLS: TableCol[] = [
  { key: 'date', label: '日期', w: 96, group: 'basic', sticky: true, cls: 'num' },
  { key: 'valueIn', label: '流入', w: 96, group: 'eff', cls: 'num' },
  { key: 'valueSale', label: '卖出', w: 96, group: 'eff', cls: 'num' },
  { key: 'valueConsume', label: '消耗', w: 96, group: 'eff', cls: 'num' },
  { key: 'net', label: '库存变动', w: 100, group: 'ws', cls: 'num' },
  { key: 'count', label: '笔数', w: 50, group: 'act', cls: 'num' },
  { key: 'top', label: '主要物品', w: 180, group: 'ext' },
  { key: 'cumulative', label: '累计变动', w: 104, group: 'ext', cls: 'num' },
];

const TIPS: Record<string, string> = {
  ts: '按时间排序（降 → 升 → 回默认）',
  qty: '件数（点数 / 股票也按数量记）',
  unit: '估值单价 = max(官方回收价, 官方估值 Value)；股票取当日成交均价',
  amount: '数量 × 当日估值；估不到价时退回日志给的实付 / 实收',
  cat: '官方日志自带的一级分类（details.category）的中文名，原样来自 api.torn.com；规则与英文原型在行展开里',
};
const DAY_TIPS: Record<string, string> = {
  date: '按日期排序（降 → 升 → 回默认）',
  valueIn: '当天流入物品的市值合计（按当日估值，不看实付）',
  valueSale: '当天卖出的市值合计——对冲项，钱进了现金收入',
  valueConsume: '当天消耗的市值合计——这才是真花钱',
  net: '库存变动 = 流入 − 卖出 − 消耗',
  cumulative: '从区间首日累加到当天（与排序方向无关）',
};

const shell = computed(() => tableShell(COLS, { sortKey: sortKey.value, sortDir: sortDir.value, tips: TIPS }));
const dayShell = computed(() => tableShell(DAY_COLS, { sortKey: daySortKey.value, sortDir: daySortDir.value, tips: DAY_TIPS }));

/** 件数：股数这类上千的数字加千分位，普通物品件数保持原样 */
const fmtQty = (n: number): string | number => (n >= 10_000 ? n.toLocaleString('en-US') : n);

const filtered = computed(() => {
  const needle = q.value.trim().toLowerCase();
  return props.rows.filter((row) => {
    if (kind.value !== 'all' && row.kind !== kind.value) return false;
    if (!needle) return true;
    return row.name.toLowerCase().includes(needle)
      || (row.ruleLabel || '').toLowerCase().includes(needle)
      || row.officialCat.toLowerCase().includes(needle)
      || row.titleZh.toLowerCase().includes(needle)
      || KIND_LABEL[row.kind].includes(needle);
  });
});

const sorted = computed(() => {
  if (!sortDir.value || sortKey.value === 'ts') return [...filtered.value].sort((a, b) => (b.ts - a.ts) * (sortDir.value === 1 ? -1 : 1));
  return [...filtered.value].sort((a, b) => {
    if (a.amount === b.amount) return b.ts - a.ts;
    return (a.amount - b.amount) * (sortDir.value === 1 ? 1 : -1);
  });
});

const sum = (pred: (row: ItemFlowRow) => boolean) => filtered.value.filter(pred).reduce((s, x) => s + x.amount, 0);
const sumIn = computed(() => sum((x) => x.kind === 'in'));
const sumSale = computed(() => sum((x) => x.kind === 'sale'));
const sumUse = computed(() => sum((x) => x.kind === 'use'));

/** 折叠后的组：count = 1 表示没合并；合计仍用未折叠的 filtered 算 */
const groups = computed<FlowGroup<ItemFlowRow>[]>(() => (collapse.value
  ? groupDuplicates(sorted.value, itemFlowKey)
  : sorted.value.map((row) => ({ row, count: 1, from: row.ts, to: row.ts }))));

const pages = computed(() => Math.max(1, Math.ceil((grain.value === 'day' ? days.value.length : groups.value.length) / per.value)));
const pageGroups = computed(() => groups.value.slice((page.value - 1) * per.value, page.value * per.value));

const days = computed(() => {
  const list = dailyItemFlow(filtered.value);
  if (!daySortDir.value || daySortKey.value === 'date') {
    return daySortDir.value === 1 ? [...list].reverse() : list;
  }
  const sign = daySortDir.value === 1 ? 1 : -1;
  return [...list].sort((a, b) => (a.net - b.net) * sign || (a.date < b.date ? 1 : -1));
});
const pageDayRows = computed(() => days.value.slice((page.value - 1) * per.value, page.value * per.value));

const dayAll = (date: string) => rowsOnDay(sorted.value, date);
const dayGroupsAll = (date: string): FlowGroup<ItemFlowRow>[] => (collapse.value
  ? groupDuplicates(dayAll(date), itemFlowKey)
  : dayAll(date).map((row) => ({ row, count: 1, from: row.ts, to: row.ts })));

/**
 * 每天的主要物品：按物品把当天流水折成净变动，取绝对值最大的前三个。
 * 不展开也能看出这一天货主要进出在哪（弹药 +60k / 血袋 −10k），比只有总数有用。
 * 只算当前页这几天（模板只给本页的行用它）；换页 / 翻页时才重算，不再对整段区间逐天各过滤一遍完整流水。
 */
const topByDay = computed(() => {
  const out = new Map<string, { name: string; valueIn: number; valueSale: number; valueConsume: number; net: number }[]>();
  for (const d of pageDayRows.value) {
    const acc = new Map<string, { name: string; valueIn: number; valueSale: number; valueConsume: number; net: number }>();
    for (const r of dayAll(d.date)) {
      const hit = acc.get(r.name) ?? { name: r.name, valueIn: 0, valueSale: 0, valueConsume: 0, net: 0 };
      if (r.kind === 'in') hit.valueIn += r.amount;
      else if (r.kind === 'sale') hit.valueSale += r.amount;
      else hit.valueConsume += r.amount;
      hit.net = hit.valueIn - hit.valueSale - hit.valueConsume;
      acc.set(r.name, hit);
    }
    out.set(d.date, [...acc.values()].sort((a, b) => Math.abs(b.net) - Math.abs(a.net)).slice(0, 3));
  }
  return out;
});
const topOfDay = (date: string) => topByDay.value.get(date) ?? [];

/** 累计变动那条细条：按区间内最大绝对值归一，用来看「哪几天把库存拉上去/拽下来」 */
const cumMax = computed(() => Math.max(1, ...days.value.map((d) => Math.abs(d.cumulative))));
const cumWidth = (v: number) => `${Math.round((Math.abs(v) / cumMax.value) * 100)}%`;

function kindCount(key: 'in' | 'sale' | 'use'): number {
  return props.rows.filter((row) => row.kind === key).length;
}

function setKind(next: 'all' | 'in' | 'sale' | 'use') {
  kind.value = next;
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

const rowKey = (row: ItemFlowRow) => row.id + ':' + row.itemId;

function toggleRow(key: string) {
  const next = new Set(expanded.value);
  if (next.has(key)) next.delete(key); else next.add(key);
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
  expanded.value = new Set(pageGroups.value.map((g) => rowKey(g.row)));
}

function toggleCollapse() {
  collapse.value = !collapse.value;
  page.value = 1;
  expanded.value = new Set();
  openDays.value = new Set();
}
function collapseAll() {
  expanded.value = new Set();
  openDays.value = new Set();
}

const iconUrl = itemIconUrl;
/** 股票行的本地 logo（`public/data/catalog/stock-logos/`）；不是股票 / 没图返回 undefined → 退化为「股」字 */
const stockIcon = (itemId: number): string | undefined => stockLogoOfItem(itemId);

watch([filtered, per, collapse], () => { page.value = 1; });
watch(pages, (n) => { if (page.value > n) page.value = n; });
</script>
