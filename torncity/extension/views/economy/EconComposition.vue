<template>
  <div class="econ-comp">
    <div v-for="c in cells" :key="c.kind" class="econ-comp-cell" :data-kind="c.kind">
      <div class="econ-comp-head">
        <span class="econ-comp-title" :class="c.dir === 'in' ? 'pos' : 'neg'">{{ c.title }}</span>
        <span v-if="c.kind === 'itemOut'" class="econ-comp-split">
          <button class="sbtn" :class="{ on: !splitItemOut }" @click="splitItemOut = false">卖出+消耗</button>
          <button class="sbtn" :class="{ on: splitItemOut }" @click="splitItemOut = true">只看消耗</button>
        </span>
        <span class="econ-comp-n">{{ c.count }} 项 · 合计 <b>{{ fmtShort(c.total) }}</b></span>
      </div>

      <div v-if="!c.total" class="econ-comp-empty">本区间没有{{ c.title.replace(' · ', '') }}</div>

      <template v-else>
        <div class="econ-comp-body">
          <div class="econ-donut">
            <svg :viewBox="`0 0 ${SIZE} ${SIZE}`" :width="SIZE" :height="SIZE" role="img" :aria-label="c.title + '构成'">
              <circle :cx="SIZE / 2" :cy="SIZE / 2" :r="R" fill="none" stroke="#262b31" :stroke-width="THICK" />
              <circle v-for="s in c.arcs" :key="s.key" :cx="SIZE / 2" :cy="SIZE / 2" :r="R" fill="none"
                :stroke="s.color" :stroke-width="THICK" :stroke-dasharray="`${s.len} ${CIRC - s.len}`"
                :stroke-dashoffset="-s.offset" :transform="`rotate(-90 ${SIZE / 2} ${SIZE / 2})`"
                class="econ-donut-seg" :class="{ dim: isDim(c.kind, s.key) }"
                @mouseenter="hover = c.kind + '|' + s.key" @mouseleave="hover = ''"
                @click="toggleFocus(c.kind, s.key)">
                <title>{{ s.name }} · {{ fmtShort(s.value) }} · {{ fmtPct(s.share) }}</title>
              </circle>
            </svg>
            <div class="econ-donut-c">
              <b>{{ fmtShort(c.total) }}</b>
              <span>合计</span>
            </div>
          </div>

          <div class="econ-comp-legend">
            <div v-if="expandedOther(c.kind)" class="econ-lg econ-lg-back" @click="toggleFocus(c.kind, '__other')">
              <span class="nm">‹ 返回全部（{{ otherRest(c.kind).length }} 项并入了其他）</span>
            </div>
            <div v-for="r in legendRows(c)" :key="r.key" class="econ-lg" :class="{ off: isDim(c.kind, r.key) }"
              :data-key="r.key" @mouseenter="hover = c.kind + '|' + r.key" @mouseleave="hover = ''"
              @click="toggleFocus(c.kind, r.key)">
              <i class="chip" :style="{ background: r.color }"></i>
              <span class="nm" :title="r.name">{{ r.name }}</span>
              <span class="am">{{ fmtShort(r.value) }}</span>
              <span class="pc">{{ fmtPct(r.share) }}</span>
            </div>
          </div>
        </div>

        <div class="econ-comp-foot">{{ c.foot }}</div>
      </template>
    </div>

    <div class="econ-comp-note">
      四个环的合计与结论带严格相等：收入 {{ fmtShort(r.cashIn + r.itemIn) }} = 现金 {{ fmtShort(r.cashIn) }} + 物品
      {{ fmtShort(r.itemIn) }}；支出 {{ fmtShort(r.spend) }} = 现金 {{ fmtShort(r.cashOut) }} + 物品
      {{ fmtShort(r.itemTransfer + r.itemConsume) }}。内部往来、帮派物资、未归类日志都不进这四张图。
    </div>
  </div>
</template>

<script setup lang="ts">
// 收支构成（方案 §4）：现金/物品 × 收入/支出 四个环图，Top 6 + 其他，点图例聚焦、点「其他」展开。
// 数据全部来自 Report（cashRows / itemRows），所以与结论带的合计天然闭合（§3.2）。
import { computed, ref } from 'vue';
import { composeSlices, groupCashRows, groupItemRows, type Slice, type SliceGroup } from '../../lib/economy';
import { fmtPct, fmtShort } from '../../lib/utils/format';
import type { Report } from '../../lib/economy';

const props = defineProps<{ report: Report }>();
const r = computed(() => props.report);

const SIZE = 116;
const THICK = 14;
const R = (SIZE - THICK) / 2 - 1;
const CIRC = 2 * Math.PI * R;

const splitItemOut = ref(false);
/** 聚焦态：kind → 扇区 key（同一时刻只让一张饼聚焦，避免四张图互相干扰） */
const focus = ref<Record<string, string>>({});
/** hover 态：`kind|key` */
const hover = ref('');

type Kind = 'cashIn' | 'cashOut' | 'itemIn' | 'itemOut';

const cashGroups = (dir: 'in' | 'out'): SliceGroup[] => groupCashRows(r.value.cashRows, dir);
const itemGroups = (kind: 'in' | 'out'): SliceGroup[] => groupItemRows(r.value.itemRows, kind, kind === 'out' && splitItemOut.value);

const CELL_META: Record<Kind, { title: string; dir: 'in' | 'out' }> = {
  cashIn: { title: '现金 · 收入', dir: 'in' },
  cashOut: { title: '现金 · 支出', dir: 'out' },
  itemIn: { title: '物品 · 收入', dir: 'in' },
  itemOut: { title: '物品 · 支出', dir: 'out' },
};

const arcsOf = (slices: Slice[]) => {
  let acc = 0;
  return slices.map((s) => {
    const span = s.share * CIRC;
    const len = Math.max(0, span - (slices.length > 1 ? 1.6 : 0));
    const offset = acc;
    acc += span;
    return { key: s.key, name: s.name, value: s.value, share: s.share, color: s.color, len, offset };
  });
};

const cells = computed(() => {
  const kinds: Kind[] = ['cashIn', 'cashOut', 'itemIn', 'itemOut'];
  return kinds.map((kind) => {
    const groups = kind === 'cashIn' ? cashGroups('in')
      : kind === 'cashOut' ? cashGroups('out')
        : kind === 'itemIn' ? itemGroups('in') : itemGroups('out');
    const { slices, total } = composeSlices(groups);
    const meta = CELL_META[kind];
    let foot: string;
    if (kind === 'cashIn') foot = '到账现金按科目：卖出、分红、犯罪、悬赏、利息，以及手动月薪与公司利润（区间摊派）';
    else if (kind === 'cashOut') foot = '付出现金按科目：买入、手续费、赌场、旅行、refill、点数、股票买入';
    else if (kind === 'itemIn') foot = '入袋物品按发生当日市值折算（max 官方回收价 / 官方估值）';
    else if (splitItemOut.value) {
      foot = `只算消耗 ${fmtShort(r.value.itemConsume)}（真花钱的那部分）；卖出 ${fmtShort(r.value.itemTransfer)} 是对冲项、已排除，所以本格合计 ≠ 结论带的「支出」`;
    } else {
      foot = `其中 消耗 ${fmtShort(r.value.itemConsume)} · 卖出 ${fmtShort(r.value.itemTransfer)}（卖出换回的钱在现金收入里，一起看才是净影响）`;
    }
    return {
      kind,
      title: meta.title,
      dir: meta.dir,
      slices,
      arcs: arcsOf(slices),
      total,
      count: groups.length,
      foot,
    };
  });
});

const otherOf = (kind: string): Slice | null => {
  const cell = cells.value.find((c) => c.kind === kind);
  return cell?.slices.find((s) => s.key === '__other') ?? null;
};
const otherRest = (kind: string): SliceGroup[] => otherOf(kind)?.rest ?? [];
const expandedOther = (kind: string): boolean => focus.value[kind] === '__other' && otherRest(kind).length > 0;

/** 图例行：普通态 = 扇区；「其他」聚焦态 = 被折叠项（可返回） */
function legendRows(cell: { kind: string; slices: Slice[] }): Slice[] {
  if (!expandedOther(cell.kind)) return cell.slices;
  return otherRest(cell.kind).slice(0, 11).map((g) => ({
    ...g, color: 'var(--cat-o)', share: g.value / (cells.value.find((c) => c.kind === cell.kind)?.total || 1),
  }));
}

function isDim(kind: string, key: string): boolean {
  const f = focus.value[kind];
  if (f) return f !== key && !(f === '__other' && otherRest(kind).some((g) => g.key === key));
  const h = hover.value;
  return h.startsWith(kind + '|') && h !== kind + '|' + key;
}

function toggleFocus(kind: string, key: string) {
  if (focus.value[kind] === key) {
    const next = { ...focus.value };
    delete next[kind];
    focus.value = next;
    return;
  }
  focus.value = { [kind]: key };
}
</script>
