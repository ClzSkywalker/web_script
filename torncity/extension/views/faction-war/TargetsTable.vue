<template>
  <ShellTable :shell="shell" @sort="onSort" @body-click="onBodyClick">
    <tr v-for="r in rows" :key="r.xid" :title="rowTitle(r)">
      <td v-for="c in COLS" :key="c.key"
        :class="[c.key === 'online' ? 'sticky-col' : '', c.cls || '']"
        v-html="c.render(r, { now })"></td>
    </tr>
  </ShellTable>
</template>

<script setup lang="ts">
// 目标看板表（9 列）：骨架走 ShellTable（thead/排序守卫统一），行渲染 = 列 render 输出的受控 HTML。
// 在线列冻结；操作列「私聊」为 data-chat 事件委托按钮（单次手动点击 → store.chat → torn.com 聊天桥）。
import { computed } from 'vue';
import ShellTable from '../../components/ShellTable.vue';
import { COLS, TIPS } from '../../lib/faction-war/columns';
import { tableShell } from '../../lib/ui/tableShell';
import type { FactionMemberRow } from '../../lib/faction-war/types';

const props = defineProps<{
  rows: FactionMemberRow[];
  sortKey?: string | null;
  sortDir?: 0 | 1 | 2;
  now: number;                       // store 30s tick 时刻（住院剩余/相对时间渲染基准）
}>();
const emit = defineEmits<{ sort: [key: string]; chat: [xid: number, name: string] }>();

const shell = computed(() => tableShell(COLS, { sortKey: props.sortKey ?? '', sortDir: props.sortDir ?? 0, tips: TIPS }));

function onSort(key: string) { emit('sort', key); }

/** 操作列私聊按钮（事件委托；href 由 render 输出的 <a class="tgt-chat" data-chat> 承载） */
function onBodyClick(e: MouseEvent) {
  const a = (e.target as HTMLElement).closest<HTMLElement>('a.tgt-chat');
  if (!a) return;
  e.preventDefault();
  const xid = Number(a.getAttribute('data-chat'));
  if (Number.isFinite(xid) && xid > 0) emit('chat', xid, a.getAttribute('data-name') ?? '');
}

function rowTitle(r: FactionMemberRow): string {
  return `${r.position} · 入帮 ${r.daysInFaction} 天${r.revivable ? ' · 可复活' : ''}${r.earlyDischarge ? ' · 可早期出院' : ''}`;
}
</script>
