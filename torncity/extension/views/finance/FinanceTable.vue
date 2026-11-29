<template>
  <ShellTable :shell="shell" @sort="onSort">
    <tr v-for="r in rows" :key="r.date" :title="rowTitle(r)">
      <td v-for="c in COLS" :key="c.key"
        :class="[c.key === 'date' ? 'sticky-col' : '', c.cls || '', c.key === 'profit' ? profitClass(r.profit) : '']">
        {{ cell(r, c.key) }}
      </td>
    </tr>
  </ShellTable>
</template>

<script setup lang="ts">
// 每日经营明细表（11 列，需求 §6.3）：骨架走 ShellTable（thead/排序守卫统一）+ table.emp 通用样式；
// 日期列冻结（--sticky-left 常量）；利润按正负着色；行 hover 展示来源/采集时间/辅助信息。
import { computed } from 'vue';
import ShellTable from '../../components/ShellTable.vue';
import { tableShell, type TableCol } from '../../lib/ui/tableShell';
import { fmtInt, fmtMoney } from '../../lib/utils/format';
import type { FinanceRow } from '../../lib/modules/finance';

const props = defineProps<{ rows: FinanceRow[]; sortKey?: string | null; sortDir?: 0 | 1 | 2 }>();
const emit = defineEmits<{ sort: [key: string] }>();

const COLS: TableCol[] = [
  { key: 'date', label: '日期', w: 92, group: 'basic', sticky: true },
  { key: 'income', label: '收入', w: 116, group: 'eff', cls: 'num' },
  { key: 'wages', label: '工资', w: 116, group: 'ws', cls: 'num' },
  { key: 'ad', label: '广告费', w: 104, group: 'ws', cls: 'num' },
  { key: 'profit', label: '利润', w: 116, group: 'eff', cls: 'num' },
  { key: 'effectiveness', label: '总效率', w: 84, group: 'ext', cls: 'num' },
  { key: 'produced', label: '产量', w: 84, group: 'ext', cls: 'num' },
  { key: 'sold', label: '销量', w: 84, group: 'ext', cls: 'num' },
  { key: 'stock', label: '库存', w: 84, group: 'ext', cls: 'num' },
  { key: 'price', label: '单价', w: 84, group: 'ext', cls: 'num' },
  { key: 'cost', label: '成本', w: 84, group: 'ext', cls: 'num' },
];

// 口径释义（需求 §2.1 表）
const TIPS: Record<string, string> = {
  date: '归属日 = 日报发布日（公司日结束日，Torn UTC；与冰蛙宝鉴标签一致）',
  income: '当日毛收入（API daily_income，公司日报结算值）',
  wages: '当日 Σ 全员日薪（采集时员工 wage 求和）',
  ad: '当日广告预算（detailed.advertising_budget，正常即当日实扣额）',
  profit: '利润 = 收入 − 工资 − 广告费 − 成本（冰蛙口径）',
  effectiveness: '总效率 = Σ 全员 effectiveness.total（全员总效能合计，冰蛙口径）',
  produced: '产量 = 今日库存 + 今日销量 − 昨日库存；无昨日记录时 = 销量（冰蛙同款兜底）',
  sold: '销量 = Σ 当日售出件数（stock.sold_amount，当日口径随日报重置）',
  stock: '库存 = Σ 当前在库件数（快照时刻实际值）',
  price: '单价 = Σ sold_worth ÷ Σ sold_amount（当日成交均价取整；0 销量记 0）',
  cost: '成本 = Σ(sold_amount × cost)；矿业 salt 自产为 0，贸易型公司自动有意义（通用版口径）',
};

const shell = computed(() => tableShell(COLS, {
  sortKey: props.sortKey ?? '',
  sortDir: props.sortDir ?? 0,
  tips: TIPS,
}));

const MONEY_KEYS = new Set(['income', 'wages', 'ad', 'profit', 'price', 'cost']);

function cell(r: FinanceRow, key: string): string {
  if (key === 'date') return r.date;
  const v = r[key as keyof FinanceRow] as unknown;
  return MONEY_KEYS.has(key) ? fmtMoney(v) : fmtInt(v);
}

function profitClass(v: number): string {
  return v > 0 ? 'c-green' : v < 0 ? 'c-red' : '';
}

function rowTitle(r: FinanceRow): string {
  const src = r.source === 'bingwa' ? '冰蛙宝鉴导入' : '自动采集';
  const extra = r.source === 'collect'
    ? ` · 客户 ${r.customers ?? '—'} · 员工 ${r.employeesHired ?? '—'}`
    : '';
  return `${src} · 记录时间 ${new Date(r.ts).toLocaleString()}${extra}`;
}

function onSort(key: string) { emit('sort', key); }
</script>
