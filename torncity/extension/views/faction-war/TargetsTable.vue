<template>
  <ShellTable :shell="shell" stack @sort="onSort" @body-click="onBodyClick">
    <template v-for="g in units" :key="g.key">
      <tr v-if="g.grouped" class="grp-row">
        <td :colspan="COLS.length" class="grp-cell">
          <b>{{ g.name }}</b>
          <span class="badge" :class="g.abroad ? 'b-purple' : 'b-blue'">{{ g.count }} 人</span>
          <span class="dim" :title="SUMMARY_TIP">{{ g.text }}</span>
        </td>
      </tr>
      <tr v-for="r in g.rows" :key="r.xid" :title="rowTitle(r)"
        :class="{ expanded: expanded.has(r.xid) }" @click="toggleExpand(r, $event)">
        <td v-for="c in COLS" :key="c.key"
          :class="[c.key === 'online' ? 'sticky-col' : '', c.cls || '', mobileTdClass(c)]"
          :data-td-key="c.key"
          :data-label="c.m === 'popin' ? c.label : undefined"
          v-html="c.render(r, { now })"></td>
      </tr>
    </template>
  </ShellTable>
</template>

<script setup lang="ts">
// 目标看板表（9 列）：骨架走 ShellTable（thead/排序守卫统一），行渲染 = 列 render 输出的受控 HTML。
// 在线列冻结；操作列「私聊」为 data-chat 事件委托按钮（单次手动点击 → store.chat → torn.com 聊天桥）。
// 分组模式（grouped）：每个地区一行标题行（人数 / 在飞 / 住院 / 在线 / FF≥2），成员行跟在后面。
// 移动档（规范 §6）：stack 开启堆叠（targets.css 的 per-key 卡片排版），td 注入 m-stay/m-popin 类
// （tableShell.mobileTdClass）+ data-td-key 定位、popin 列 data-label 出标签——
// 委托 onBodyClick 对卡片形态同样生效（私聊/打 都在 td 内）。
// 点卡展开（G4v2 紧凑档的「找回入口」）：紧凑卡隐藏「出院」列，点卡片任意非链接处展开补一行；
// 桌面端 tr.expanded 无样式、点击无副作用。链接（名字/私聊/打）不触发展开。
import { computed, ref } from 'vue';
import ShellTable from '../../components/ShellTable.vue';
import { tableShell, mobileTdClass } from '../../lib/ui/tableShell';
import { COLS, TIPS, regionGroups, regionName, regionSummaryText, type FactionMemberRow } from '../../lib/faction-war';

const props = defineProps<{
  rows: FactionMemberRow[];
  sortKey?: string | null;
  sortDir?: 0 | 1 | 2;
  now: number;                       // store 30s tick 时刻（住院剩余/相对时间渲染基准）
  grouped?: boolean;                 // 按地区分组展示
}>();
const emit = defineEmits<{ sort: [key: string]; chat: [xid: number, name: string] }>();

/** 展示单元：分组 = 一个地区（带标题行）；不分组 = 单元（无标题行）。组内顺序 = 传入顺序（当前排序） */
interface Unit { key: string; grouped: boolean; name: string; abroad: boolean; count: number; text: string; rows: FactionMemberRow[] }

const SUMMARY_TIP = '在飞 = 正飞往该地区（落地后才可攻击）；住院 = 在该地区医院住院中；在线/闲置 = Torn 在线状态；\nFF≥2 = 非弱目标，后面是有 ffscouter 数据的人数。已在、正飞往、在当地医院住院的成员算同一地区。';

const units = computed<Unit[]>(() => (props.grouped
  ? regionGroups(props.rows, props.now).map((g) => ({
    key: g.region ?? '?', grouped: true, name: regionName(g.region),
    abroad: g.region !== 'Torn', count: g.count, text: regionSummaryText(g), rows: g.rows,
  }))
  : [{ key: 'all', grouped: false, name: '', abroad: false, count: props.rows.length, text: '', rows: props.rows }]));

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

/** 点卡展开（移动档紧凑卡的找回入口；不可变更新触发 Vue 重渲染） */
const expanded = ref<Set<number>>(new Set());
function toggleExpand(r: FactionMemberRow, e: MouseEvent) {
  if ((e.target as HTMLElement).closest('a')) return;   // 名字/私聊/打 链接不触发展开
  const next = new Set(expanded.value);
  if (next.has(r.xid)) next.delete(r.xid); else next.add(r.xid);
  expanded.value = next;
}

function rowTitle(r: FactionMemberRow): string {
  return `${r.position} · 入帮 ${r.daysInFaction} 天${r.revivable ? ' · 可复活' : ''}${r.earlyDischarge ? ' · 可早期出院' : ''}`;
}
</script>
