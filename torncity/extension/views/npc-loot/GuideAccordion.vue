<template>
  <section class="nl-guide" aria-label="规则与参与指南">
    <div class="nl-guide-head">
      <h2>规则与参与指南</h2>
      <span class="nl-card-s">社区口径整理 · 与需求文档 §2 同源</span>
      <span class="nl-grow"></span>
      <button class="nl-linkbtn" type="button" @click="expandAll">全部展开</button>
      <span class="nl-dim">·</span>
      <button class="nl-linkbtn" type="button" @click="collapseAll">全部收起</button>
    </div>
    <div class="nl-acc">
      <div v-for="s in GUIDE" :key="s.id" class="nl-acc-item" :class="{ open: isOpen(s.id) }">
        <button class="nl-acc-btn" type="button" :aria-expanded="isOpen(s.id)" @click="toggle(s.id)">
          <span class="nl-acc-chev" aria-hidden="true">▶</span>
          <span class="nl-acc-t">{{ s.title }}</span>
          <span class="nl-acc-s">{{ s.summary }}</span>
        </button>
        <div v-if="isOpen(s.id)" class="nl-acc-body">
          <template v-for="(b, bi) in s.blocks" :key="bi">
            <p v-if="b.kind === 'p'" class="nl-acc-p">{{ b.text }}</p>
            <ol v-else-if="b.kind === 'list' && b.ordered" class="nl-acc-ol">
              <li v-for="(it, ii) in b.items" :key="ii">{{ it }}</li>
            </ol>
            <ul v-else-if="b.kind === 'list'" class="nl-acc-ul">
              <li v-for="(it, ii) in b.items" :key="ii">{{ it }}</li>
            </ul>
            <div v-else-if="b.kind === 'chips'" class="nl-tchips">
              <span v-for="(it, ii) in b.items" :key="ii" class="nl-tchip">{{ it }}</span>
            </div>
            <ShellTable v-else-if="b.kind === 'table'" :shell="guideShell(s.id, b.head)" bare>
              <tr v-for="(row, ri) in b.rows" :key="ri">
                <td v-for="(cell, ci) in row.cells" :key="ci" :class="ci === 0 ? 'sticky-col' : ''">{{ cell }}</td>
              </tr>
            </ShellTable>
          </template>
        </div>
      </div>
    </div>
  </section>
</template>

<script setup lang="ts">
// 规则与参与指南（技术文档 §4.6 / §6.2）：结构化常量渲染，不用 v-html；默认仅展开第 1 块；不依赖 store。
// 指南表走 ShellTable 定宽契约（docs/common/UI布局规范.md §1.5）：每块的列集不同，列宽按块给常量，
// Σw = 560（= 原表 min-width），首列冻结；长文本列在 npc-loot.css 里恢复换行。
import { ref } from 'vue';
import ShellTable from '../../components/ShellTable.vue';
import { tableShell, type TableCol, type TableShell } from '../../lib/ui/tableShell';
import { GUIDE } from '../../lib/npc-loot';

/** 各指南表的列宽（按所在块给常量，Σ = 560）；未登记的块按列数均分 */
const GUIDE_TABLE_W: Record<string, number[]> = {
  levels: [64, 132, 364],
  steps: [160, 140, 260],
  drops: [150, 205, 205],
};
const GUIDE_TABLE_W_TOTAL = 560;

function guideCols(sectionId: string, head: string[]): TableCol[] {
  const preset = GUIDE_TABLE_W[sectionId];
  const even = Math.round(GUIDE_TABLE_W_TOTAL / Math.max(1, head.length));
  return head.map((label, i) => ({
    key: 'c' + i,
    label,
    w: preset?.[i] ?? even,
    group: 'basic',
    sticky: i === 0,
  }));
}

/** 同一张表反复渲染 → 按表头签名缓存 shell（避免每次渲染重建 colgroup / ths） */
const guideShells = new Map<string, TableShell>();
function guideShell(sectionId: string, head: string[]): TableShell {
  const key = sectionId + '|' + head.join('|');
  let shell = guideShells.get(key);
  if (!shell) {
    shell = tableShell(guideCols(sectionId, head), { sortable: false });
    guideShells.set(key, shell);
  }
  return shell;
}

const openIds = ref<string[]>([GUIDE[0]?.id ?? 'when']);

function isOpen(id: string): boolean {
  return openIds.value.includes(id);
}
function toggle(id: string): void {
  openIds.value = isOpen(id) ? openIds.value.filter((x) => x !== id) : [...openIds.value, id];
}
function expandAll(): void {
  openIds.value = GUIDE.map((s) => s.id);
}
function collapseAll(): void {
  openIds.value = [];
}
</script>
