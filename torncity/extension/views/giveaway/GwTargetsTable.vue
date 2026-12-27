<template>
  <div class="gw-tbl-desk">
    <ShellTable :shell="shell" @body-click="onBodyClick">
      <tr v-for="e in rows" :key="e.id" :class="rowClass(e)">
        <td v-for="c in cols" :key="c.key" :class="[c.cls || '']" v-html="c.render(e)"></td>
      </tr>
    </ShellTable>
  </div>
</template>

<script setup lang="ts">
// 普照助手 · 桌面目标表（定宽表骨架 ShellTable + 列 render；移动档换 GwTaskDetail 里的卡片列表）。
// 顺序固定为名单顺序（seq），不排序（静态表 sortable:false）；单元格内容全部经 esc 转义后 v-html 输出。
import { computed } from 'vue';
import ShellTable from '../../components/ShellTable.vue';
import { tableShell, type TableCol } from '../../lib/ui/tableShell';
import { esc, fmtClockAuto } from '../../lib/utils/format';
import { copyToClipboard } from '../../lib/ui/clipboard';
import { toast } from '../../components/toast';
import {
  entryActionInfo, entryChangedFromDefault, entryRewardText, entryStatusInfo,
  type GiveawayEntryRow, type GiveawayTask,
} from '../../lib/giveaway';

interface GwCol extends TableCol {
  render: (e: GiveawayEntryRow) => string;
}

const props = defineProps<{ task: GiveawayTask; entries?: GiveawayEntryRow[] }>();
const emit = defineEmits<{ open: [entryId: string] }>();
/** 当前页条目（详情页每页 50 条分页后传入；未传则整表） */
const rows = computed<GiveawayEntryRow[]>(() => props.entries ?? props.task.entries);

const cols = computed<GwCol[]>(() => {
  const t = props.task;
  return [
    {
      key: 'status', label: '状态', w: 78, group: 'eff',
      render: (e) => { const i = entryStatusInfo(e); return `<span class="badge ${i.cls}">${esc(i.text)}</span>`; },
    },
    {
      key: 'who', label: '目标', w: 168, group: 'basic',
      render: (e) => `${e.name ? `<span class="gw-tname">${esc(e.name)}</span> ` : ''}<button type="button" class="gw-uid" data-gw-copy="${esc(e.uid)}" title="点击复制 UID">#${esc(e.uid)}</button>`,
    },
    {
      key: 'reward', label: '奖励', w: 168, group: 'basic', cls: 'num',
      render: (e) => `<span class="gw-reward-cell">${entryChangedFromDefault(t, e) ? '<span class="gw-tag-changed">改</span>' : ''}<span>${esc(entryRewardText(t, e))}</span></span>`,
    },
    {
      key: 'msg', label: '留言', w: 238, group: 'basic',
      render: (e) => (e.message
        ? `<span class="gw-msg-cell" data-tip="${esc(e.message)}" title="${esc(e.message)}">${esc(e.message)}</span>`
        : '<span class="dim">—</span>'),
    },
    {
      key: 'time', label: '发送时间', w: 108, group: 'basic',
      render: (e) => (e.settledAt ? `<span class="dim gw-time">${esc(fmtClockAuto(e.settledAt))}</span>` : '<span class="dim">—</span>'),
    },
    {
      key: 'act', label: '操作', w: 58, group: 'act',
      render: (e) => {
        const a = entryActionInfo(t, e);
        return `<button type="button" class="${esc(a.cls)}" data-gw-entry="${esc(e.id)}">${esc(a.label)}</button>`;
      },
    },
  ];
});
const shell = computed(() => tableShell(cols.value, { sortable: false }));

function rowClass(e: GiveawayEntryRow): string {
  if (e.status === 'pending' && e.confirmAt) return 'gw-row-confirm';
  return e.status === 'pending' ? '' : 'gw-row-off';
}

async function copyUid(uid: string): Promise<void> {
  if (!uid) return;
  const ok = await copyToClipboard(uid);
  toast(ok ? `已复制 UID ${uid}` : '复制失败，请手动选择 UID', ok ? 'success' : 'error');
}

function onBodyClick(e: MouseEvent): void {
  const el = e.target;
  if (!(el instanceof Element)) return;
  const copyEl = el.closest<HTMLElement>('[data-gw-copy]');
  if (copyEl) {
    void copyUid(copyEl.dataset.gwCopy ?? '');
    return;
  }
  const actEl = el.closest<HTMLElement>('[data-gw-entry]');
  if (actEl) {
    const id = actEl.dataset.gwEntry ?? '';
    if (id) emit('open', id);
  }
}
</script>
