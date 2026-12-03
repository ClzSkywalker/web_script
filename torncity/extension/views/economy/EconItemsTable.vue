<template>
  <ShellTable :shell="shell" @body-click="onBodyClick" @sort="onSort">
    <template v-for="r in sortedRows" :key="r.itemId">
      <tr class="econ-row" :class="{ open: expanded === r.itemId }" :data-item="r.itemId" title="点击查看该物品的日志明细">
        <td>
          <div class="econ-item">
            <img v-if="r.itemId > 0" class="econ-icon" :src="iconUrl(r.itemId)" :alt="r.name" loading="lazy">
            <img v-else-if="stockIcon(r.itemId)" class="econ-icon econ-icon-stock" :src="stockIcon(r.itemId)"
              :alt="r.name" loading="lazy" :title="`${r.name} · 官方股票 logo`">
            <span v-else class="econ-icon econ-icon-pts">{{ r.itemId === -1 ? 'P' : '股' }}</span>
            <span class="econ-name">{{ r.name }}</span>
            <span v-if="!r.priced" class="badge b-yellow" title="官方回收价与市场价都没取到，金额按 0 计">无价</span>
          </div>
        </td>
        <td class="num" :title="r.costPaid > 0 && r.costPaid !== r.valueIn ? `市值 ${fmtShort(r.valueIn)} · 实付 ${fmtShort(r.costPaid)}` : ''">
          <div class="q1">{{ r.qtyIn ? fmtQty(r.qtyIn) : '—' }}</div>
          <div class="q2">{{ r.valueIn ? '+' + fmtShort(r.valueIn) : '' }}</div>
        </td>
        <td class="num">
          <div class="q1">{{ r.qtyOut ? fmtQty(r.qtyOut) : '—' }}</div>
          <div class="q2">{{ r.valueSale ? '−' + fmtShort(r.valueSale) : '' }}</div>
        </td>
        <td class="num">
          <div class="q1">{{ r.qtyConsume ? fmtQty(r.qtyConsume) : '—' }}</div>
          <div class="q2">{{ r.valueConsume ? '−' + fmtShort(r.valueConsume) : '' }}</div>
        </td>
        <td class="num">{{ r.unitPrice == null ? '—' : fmtShort(r.unitPrice) }}</td>
        <td class="num" :class="r.net >= 0 ? 'pos' : 'neg'">{{ r.net >= 0 ? '+' : '−' }}{{ fmtShort(Math.abs(r.net)) }}</td>
        <td>
          <div class="econ-pct">
            <span class="econ-pct-track"><i :style="{ width: Math.round(r.share * 100) + '%' }"></i></span>
            <span class="dim num econ-pct-num">{{ fmtPct(r.share) }}</span>
          </div>
        </td>
      </tr>
      <!-- 行展开：该物品的日志明细（每笔可改判「帮派 / 我的」） -->
      <tr v-if="expanded === r.itemId" class="econ-detail-row">
        <td :colspan="COLS.length" style="padding:0">
          <div class="econ-detail">
            <div class="econ-detail-head">
              <b>{{ r.name }}</b>
              <span>{{ allDetails.length > details.length ? `已显示 ${details.length} / ${allDetails.length} 笔` : `${details.length} 笔` }} · 单价 {{ r.unitPrice == null ? '无价' : fmtShort(r.unitPrice) }}</span>
              <span class="dim">流入 / 卖出 / 消耗一律按发生当日的市值</span>
            </div>
            <div class="econ-detail-list">
              <div v-for="d in details" :key="d.id" class="econ-detail-item">
                <div class="econ-detail-l1">
                  <span class="dim econ-detail-time">{{ fmtClockSpan(d.lastTs, d.ts, d.count) }}</span>
                  <span v-if="(d.count ?? 1) > 1" class="badge b-green" title="期间完全相同的操作，已折叠">×{{ d.count }}</span>
                  <span class="badge" :class="verdict(d.id) === 'faction' ? 'b-yellow' : d.dir === 'in' ? 'b-green' : 'b-red'">
                    {{ verdict(d.id) === 'faction' ? '帮派·备忘'
                      : d.reason === 'hold' ? (d.dir === 'in' ? '回补' : '暂存')
                        : d.dir === 'in' ? '流入'
                          : (d.reason === 'consume' || d.reason === 'loss' ? '消耗' : '卖出/赠予') }}
                  </span>
                  <span class="econ-detail-title" :title="d.title">
                    {{ d.titleZh || d.title }}
                    <span v-if="d.titleZh" class="econ-detail-rawtitle">{{ d.title }}</span>
                  </span>
                  <span class="num econ-detail-qty">{{ d.dir === 'in' ? '+' : '−' }}{{ fmtQty(d.qty) }}</span>
                  <span class="num econ-detail-amt">{{ verdict(d.id) === 'faction' ? '免支' : fmtShort(d.amount) }}</span>
                  <button v-if="d.dir === 'out' && d.rule === 'item-use'" class="econ-verdict"
                    :class="{ on: verdict(d.id) === 'faction' }"
                    :title="verdict(d.id) === 'faction' ? '这笔算帮派物资（不计我的支出）——点一下改为算我的' : '这笔算我的（按估值计消耗）——点一下改为帮派的'"
                    @click.stop="emit('verdict', d.id, verdict(d.id) === 'faction' ? 'own' : 'faction')">
                    {{ verdict(d.id) === 'faction' ? '帮派' : '我的' }}
                    <span class="econ-verdict-hint">切换</span>
                  </button>
                </div>
                <div class="econ-detail-l2">
                  <span class="econ-detail-meta">
                    <span v-if="d.catEn" class="econ-detail-en">{{ d.catEn }}</span>
                    <span v-if="d.officialCat">（{{ d.officialCat }}）</span>
                    <span v-if="d.title" class="econ-detail-en"> · {{ d.title }}</span>
                    <span v-if="d.titleZh">（{{ d.titleZh }}）</span>
                    <span v-if="d.label" class="econ-detail-rule"> · 规则 {{ d.label }}</span>：
                  </span>
                  <span class="faint">{{ d.raw }}</span>
                </div>
              </div>
              <div v-if="allDetails.length > details.length" class="econ-detail-more">
                <button class="btn" @click.stop="shown += 100">再显示 {{ Math.min(100, allDetails.length - details.length) }} 笔</button>
                <span class="faint">共 {{ allDetails.length }} 笔，只渲染前 {{ details.length }} 笔以保住滚动流畅</span>
              </div>
              <div v-if="!details.length" class="dim">该区间没有可展开的明细</div>
            </div>
          </div>
        </td>
      </tr>
    </template>
    <tr v-if="!rows.length">
      <td colspan="7" class="dim" style="text-align:center;padding:18px">该区间没有物品流入 / 消耗</td>
    </tr>
    <template v-if="memo.length">
      <tr class="econ-memo-head">
        <td :colspan="COLS.length" class="dim">
          帮派物资（{{ memo.length }} 种 · 帮派的不是我的，只记数量，不计入库存变动）
        </td>
      </tr>
      <tr v-for="m in memo" :key="'m' + m.itemId" class="econ-memo-row">
        <td>
          <div class="econ-item">
            <img class="econ-icon" :src="iconUrl(m.itemId)" :alt="m.name" loading="lazy">
            <span class="econ-name">{{ m.name }}</span>
            <span class="badge b-yellow">帮派</span>
          </div>
        </td>
        <td class="num">
          <div class="q1">{{ m.qtyIn || '—' }}</div>
          <div class="q2 dim">借入 / 收到</div>
        </td>
        <td class="num dim">—</td>
        <td class="num">
          <div class="q1">{{ m.qtyOut || '—' }}</div>
          <div class="q2 dim">用掉 / 归还</div>
        </td>
        <td class="num">{{ m.unitPrice == null ? '—' : fmtShort(m.unitPrice) }}</td>
        <td class="num dim">不计入</td>
        <td class="dim">—</td>
      </tr>
    </template>
  </ShellTable>
</template>

<script setup lang="ts">
// 物品账（需求 §10.2 ④）：每行按行为拆开——流入 / 卖出 / 消耗 → 库存变动（一律按当日市值）
// 点表头排序（升 → 降 → 回默认），点行展开该物品的日志明细；每笔使用可改判「帮派物资 / 我的」
import { computed, ref } from 'vue';
import ShellTable from '../../components/ShellTable.vue';
import { tableShell, type TableCol } from '../../lib/ui/tableShell';
import { fmtClockSpan, fmtPct, fmtShort } from '../../lib/utils/format';

/** 件数：股数这类上千的数字加千分位，普通物品件数保持原样 */
const fmtQty = (n: number): string | number => (n >= 10_000 ? n.toLocaleString('en-US') : n);
import { collapseDetails, itemEventDetails, itemIconUrl, stockLogoOfItem, type ItemQuote, type ItemRow, type MemoRow, type RawLogEntry } from '../../lib/economy';

const props = defineProps<{
  rows: ItemRow[];
  memo: MemoRow[];
  entries: RawLogEntry[];
  pointsPrice: number | null;
  memoOverrides: Record<string, 'faction' | 'own'>;
  quotes: Map<number, ItemQuote>;
}>();

const emit = defineEmits<{
  verdict: [logId: string, value: 'faction' | 'own'];
}>();

const COLS: TableCol[] = [
  { key: 'name', label: '物品', w: 190, group: 'basic', sticky: true },
  { key: 'qtyIn', label: '流入', w: 86, group: 'eff', cls: 'num' },
  { key: 'qtyOut', label: '卖出', w: 86, group: 'ws', cls: 'num' },
  { key: 'qtyConsume', label: '消耗', w: 86, group: 'act', cls: 'num' },
  { key: 'unitPrice', label: '单价', w: 80, group: 'ext', cls: 'num' },
  { key: 'net', label: '库存变动', w: 92, group: 'ext', cls: 'num' },
  { key: 'share', label: '占比', w: 84, group: 'ext' },
];

const TIPS: Record<string, string> = {
  qtyIn: '流入：件数 + 市值（一律按发生当日的估值，不看实付）——这笔进收入',
  qtyOut: '卖出：件数 + 市值（不看实收，实收在现金账里）——这笔进支出',
  qtyConsume: '消耗：件数 + 市值——这才是真消费（帮派物资不计）',
  unitPrice: '估值单价 = max(官方回收价, 官方估值 Value)，就是游戏物品弹窗里那个 Value；点数取点市场中位价',
  net: '库存变动 = 流入市值 − 卖出市值 − 消耗市值。正数=这期攒下了货（还没落袋），负数=拿走的比拿进来的多；卖空了就是 0',
  share: '占比：有流出（卖出 / 消耗）的按「消耗 + 卖出」总额算，只进不出的按「流入」总额算',
};

/** 排序：同列点击循环 降序 → 升序 → 默认（report 给的顺序） */
const sortKey = ref('');
const sortDir = ref(0);
const shell = computed(() => tableShell(COLS, { tips: TIPS, sortKey: sortKey.value, sortDir: sortDir.value }));

function onSort(key: string) {
  if (sortKey.value !== key) { sortKey.value = key; sortDir.value = 2; return; }
  if (sortDir.value === 2) { sortDir.value = 1; return; }
  sortKey.value = '';
  sortDir.value = 0;
}

/** 件数列按金额排序（金额才是决策依据），其余按自身数值 */
const sortValue = (r: ItemRow, key: string): number | string => {
  switch (key) {
    case 'qtyIn': return r.valueIn;
    case 'qtyOut': return r.valueSale;
    case 'qtyConsume': return r.valueConsume;
    case 'unitPrice': return r.unitPrice ?? -1;
    case 'net': return r.net;
    case 'share': return r.share;
    default: return r.name;
  }
};

const sortedRows = computed(() => {
  const key = sortKey.value;
  if (!key || !sortDir.value) return props.rows;
  const dir = sortDir.value === 1 ? 1 : -1;
  return [...props.rows].sort((a, b) => {
    const av = sortValue(a, key), bv = sortValue(b, key);
    if (typeof av === 'string' || typeof bv === 'string') return String(av).localeCompare(String(bv), 'zh') * dir;
    return (av - bv) * dir;
  });
});

const expanded = ref<number | null>(null);

/** 单笔判定：只有逐笔改判，默认算自己的（与 rules.ts 的 item-use 一致） */
function verdict(logId: string): 'faction' | 'own' {
  return props.memoOverrides?.[logId] ?? 'own';
}

const allDetails = computed(() => {
  if (expanded.value == null) return [];
  return collapseDetails(itemEventDetails(props.entries, expanded.value, {
    quotes: props.quotes,
    pointsPrice: props.pointsPrice,
    memoOverrides: props.memoOverrides,
  }));
});
/** 先渲染 60 笔，其余按「再显示 100 笔」追加——不静默截断，也不一次渲染上万行 */
const shown = ref(60);
const details = computed(() => allDetails.value.slice(0, shown.value));

function onBodyClick(e: MouseEvent) {
  const tr = (e.target as HTMLElement).closest<HTMLElement>('tr.econ-row');
  if (!tr) return;
  const id = Number(tr.dataset.item);
  if (!Number.isFinite(id)) return;
  expanded.value = expanded.value === id ? null : id;
  shown.value = 60;
}

/** Torn 官方物品图标（www.torn.com 展示资源，非请求接口） */
const iconUrl = itemIconUrl;

/**
 * 股票行（负号 id 段）的图标：官方股票 logo 已经由 scripts/fetch-stock-logos.mjs 落到包里，
 * 查不到（不是股票 / 目录没生成 / 这只股没 logo）返回 undefined，模板里退化回「股」字徽标。
 */
const stockIcon = (itemId: number): string | undefined => stockLogoOfItem(itemId);

</script>
