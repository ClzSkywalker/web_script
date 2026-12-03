<template>
  <div class="econ-flow">
    <div class="econ-flow-bar">
      <button v-for="d in KINDS" :key="d.key" class="econ-chip" :class="{ on: kind === d.key }" @click="setKind(d.key)">
        {{ d.label }}<span v-if="d.key !== 'all'" class="cnt">{{ kindCount(d.key) }}</span>
      </button>
      <input v-model="q" class="in econ-flow-q" placeholder="搜物品 / 规则" @input="page = 1">
      <button class="econ-chip" :class="{ on: collapse }"
        title="除时间外完全相同（物品 / 性质 / 数量 / 金额 / 说明一致）的流水折成一条，标 ×N 与时间跨度；合计不受影响"
        @click="toggleCollapse">折叠重复</button>
      <span class="econ-seg">
        <button :disabled="!pageGroups.length" @click="expandPage">全部展开</button>
        <button :disabled="!expanded.size" @click="collapseAll">全部收起</button>
      </span>
      <span class="faint econ-flow-scope">作用于本页 {{ pageGroups.length }} {{ collapse ? '组' : '笔' }}</span>
      <span class="spacer"></span>
      <span class="dim num econ-flow-sum">
        匹配 <b>{{ filtered.length }}</b> 笔<template v-if="collapse"> · 折叠 <b>{{ groups.length }}</b> 组</template> ·
        流入 <b class="pos">{{ fmtShort(sumIn) }}</b> · 卖出 <b class="warn">{{ fmtShort(sumSale) }}</b> ·
        消耗 <b class="neg">{{ fmtShort(sumUse) }}</b>
      </span>
    </div>

    <ShellTable :shell="shell" @sort="onSort">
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

    <Pager v-if="pages > 1" v-model:page="page" :pages="pages"
      :total="collapse ? groups.length : filtered.length" :unit="collapse ? '组' : '笔'"
      :per="per" :pers="PERS" @update:per="setPer" />

    <div class="econ-flow-foot">
      <span class="faint">
        金额一律按发生当日市值（max 官方回收价 / 官方估值）；卖出与消耗分开记：卖出是对冲项（钱进了现金收入），消耗才是真花钱。
        帮派物资（表外备忘）不进本表，去「物品账」里看数量。
      </span>
    </div>
  </div>
</template>

<script setup lang="ts">
// 物品明细（方案 §5）：时间倒序逐笔，按性质筛选；一条日志的每个物品分录各一行。
import { computed, ref, watch } from 'vue';
import Pager from '../../components/Pager.vue';
import ShellTable from '../../components/ShellTable.vue';
import { groupDuplicates, itemFlowKey, itemIconUrl, stockLogoOfItem, type FlowGroup, type ItemFlowRow } from '../../lib/economy';
import { tableShell, type TableCol } from '../../lib/ui/tableShell';
import { fmtClock, fmtShort } from '../../lib/utils/format';

const props = defineProps<{ rows: ItemFlowRow[] }>();

const PERS = [30, 50, 100];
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
const page = ref(1);
const per = ref(PERS[0]);
const sortKey = ref('ts');
const sortDir = ref(2);
const expanded = ref(new Set<string>());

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

const TIPS: Record<string, string> = {
  ts: '按时间排序（降 → 升 → 回默认）',
  qty: '件数（点数 / 股票也按数量记）',
  unit: '估值单价 = max(官方回收价, 官方估值 Value)；股票取当日成交均价',
  amount: '数量 × 当日估值；估不到价时退回日志给的实付 / 实收',
  cat: '官方日志自带的一级分类（details.category）的中文名，原样来自 api.torn.com；规则与英文原型在行展开里',
};

const shell = computed(() => tableShell(COLS, { sortKey: sortKey.value, sortDir: sortDir.value, tips: TIPS }));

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

const pages = computed(() => Math.max(1, Math.ceil(groups.value.length / per.value)));
const pageGroups = computed(() => groups.value.slice((page.value - 1) * per.value, page.value * per.value));

const rowKey = (row: ItemFlowRow) => row.id + ':' + row.itemId;

function kindCount(key: 'in' | 'sale' | 'use'): number {
  return props.rows.filter((row) => row.kind === key).length;
}

function setKind(next: 'all' | 'in' | 'sale' | 'use') {
  kind.value = next;
  page.value = 1;
  expanded.value = new Set();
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

function toggleRow(key: string) {
  const next = new Set(expanded.value);
  if (next.has(key)) next.delete(key); else next.add(key);
  expanded.value = next;
}

function expandPage() {
  expanded.value = new Set(pageGroups.value.map((g) => rowKey(g.row)));
}

function toggleCollapse() {
  collapse.value = !collapse.value;
  page.value = 1;
  expanded.value = new Set();
}
function collapseAll() {
  expanded.value = new Set();
}

const iconUrl = itemIconUrl;
/** 股票行的本地 logo（`public/data/catalog/stock-logos/`）；不是股票 / 没图返回 undefined → 退化为「股」字 */
const stockIcon = (itemId: number): string | undefined => stockLogoOfItem(itemId);

watch([filtered, per, collapse], () => { page.value = 1; });
watch(pages, (n) => { if (page.value > n) page.value = n; });
</script>
