<template>
  <div ref="wrapEl" class="tbl-wrap tbl-stack tbl-compact">
    <table class="emp" :style="shell.style">
      <colgroup v-html="shell.colgroup"></colgroup>
      <thead>
        <tr>
          <th v-for="c in cols" :key="c.key" :class="['g-' + c.group, { 'sticky-col': c.sticky }]"
            :data-key="c.key" :data-sticky="c.sticky ? 1 : undefined"
            title="点击排序（升→降→默认）" @click="onThClick($event, c)">
            {{ c.label }}<span v-if="tips?.[c.key]" class="th-q" :data-tip="tips?.[c.key]" :title="tips?.[c.key]">?</span><span v-if="sortKey === c.key && sortDir" class="sort-ind">{{ sortDir === 1 ? '▲' : '▼' }}</span><slot name="th" :col="c"></slot>
          </th>
        </tr>
      </thead>
      <tbody>
        <template v-for="row in rows" :key="row.id">
          <tr class="emp-row" :class="{ expanded: openId === row.id }" :data-id="row.id" @click="emit('row-click', row)">
            <td v-for="c in cols" :key="c.key"
              :class="[c.cls, mobileTdClass(c), { 'sticky-col col-name-cell': c.sticky, 'sticky-col': c.sticky && !c.cls }]"
              :data-sticky="c.sticky ? 1 : undefined"
              :data-td-key="c.key"
              :data-label="c.m === 'popin' ? c.label : undefined" v-html="cellHtml(row, c)"></td>
          </tr>
          <tr v-if="openId === row.id" class="detail-row">
            <td :colspan="cols.length"><slot name="detail" :row="row"></slot></td>
          </tr>
        </template>
      </tbody>
    </table>
  </div>
</template>

<script setup lang="ts">
// 定宽列表格（布局契约组件化，见 docs/common/UI布局规范.md「表格规范」）：
// colgroup 定宽 + table-layout:fixed + --sticky-left 常量（零 DOM 测量，resize 免疫）；
// 表头吸顶；单元格 HTML 由列的 render(row, ctx) 提供（全部插值经 esc/kfmt/fmtInt 转义）。
// 行为等价说明：th 内 ? 点击不触发排序（onThClick 里 closest('.th-q') 守卫，与 ShellTable 同款）；
// 名字链接点击冒泡 → 行展开同步切换（与旧版一致）。
// 移动档（规范 §6）：容器带 .tbl-stack.tbl-compact + 列声明 m → ≤719px 由 employees.css 接管：
// 紧凑卡三行（名字|风险 / 岗位|总效能 / 薪|登），其余 popin 紧凑档隐藏、点卡展开（tr.expanded，
// 与下方详情分析卡同一 openId 状态）后回显；popin 列的列名来自 td 的 data-label。
import { computed } from 'vue';
import { tableShell, mobileTdClass } from '../../lib/ui/tableShell';
import { DELTA_KEYS, renderDelta, type CellCtx, type EmpColumn, type EmpRow } from '../../lib/employees';

const props = defineProps<{
  cols: EmpColumn[];
  rows: EmpRow[];
  ctx: CellCtx;
  sortKey: string | null;
  sortDir: 0 | 1 | 2;
  tips?: Record<string, string>;
  openId?: number | null;
}>();

const emit = defineEmits<{ sort: [key: string]; 'row-click': [row: EmpRow] }>();

const shell = computed(() => tableShell(props.cols, {
  sortKey: props.sortKey ?? '',
  sortDir: props.sortDir,
  tips: props.tips || {},
}));

function cellHtml(row: EmpRow, c: EmpColumn): string {
  const dd = props.ctx.diffOn && DELTA_KEYS.has(c.key) ? renderDelta(row, c.key, props.ctx) : '';
  return c.render(row, props.ctx) + dd;
}

function onThClick(e: MouseEvent, c: EmpColumn) {
  if ((e.target as HTMLElement).closest('.th-q')) return;  // ? 释义是 TapTip 的点击目标，不触发排序
  if (!c.sort) return;
  emit('sort', c.key);
}
</script>
