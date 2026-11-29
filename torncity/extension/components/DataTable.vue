<template>
  <div ref="wrapEl" class="tbl-wrap">
    <table class="emp" :style="shell.style">
      <colgroup v-html="shell.colgroup"></colgroup>
      <thead>
        <tr>
          <th v-for="c in cols" :key="c.key" :class="['g-' + c.group, { 'sticky-col': c.sticky }]"
            :data-key="c.key" :data-sticky="c.sticky ? 1 : undefined"
            title="点击排序（升→降→默认）" @click="onThClick($event, c)">
            {{ c.label }}<span v-if="tips?.[c.key]" class="th-q" :title="tips?.[c.key]" @click.stop>?</span><span v-if="sortKey === c.key && sortDir" class="sort-ind">{{ sortDir === 1 ? '▲' : '▼' }}</span><slot name="th" :col="c"></slot>
          </th>
        </tr>
      </thead>
      <tbody>
        <template v-for="row in rows" :key="row.id">
          <tr class="emp-row" :data-id="row.id" @click="emit('row-click', row)">
            <td v-for="c in cols" :key="c.key" :class="[c.cls, { 'sticky-col col-name-cell': c.sticky, 'sticky-col': c.sticky && !c.cls }]"
              :data-sticky="c.sticky ? 1 : undefined" v-html="cellHtml(row, c)"></td>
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
// 行为等价说明：th 内 ? 点击不触发排序（@click.stop，等价旧版 e.target.closest('.th-q') 守卫）；
// 名字链接点击冒泡 → 行展开同步切换（与旧版一致）。
import { computed } from 'vue';
import { tableShell } from '../lib/ui/tableShell';
import { DELTA_KEYS, renderDelta } from '../lib/employees/columns';
import type { CellCtx, EmpColumn, EmpRow } from '../lib/employees/types';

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

const shell = computed(() => tableShell(props.cols as never, {
  sortKey: props.sortKey ?? '',
  sortDir: props.sortDir,
  tips: props.tips || {},
}));

function cellHtml(row: EmpRow, c: EmpColumn): string {
  const dd = props.ctx.diffOn && DELTA_KEYS.has(c.key) ? renderDelta(row, c.key, props.ctx) : '';
  return c.render(row, props.ctx) + dd;
}

function onThClick(e: MouseEvent, c: EmpColumn) {
  if (!c.sort) return;
  emit('sort', c.key);
}
</script>
