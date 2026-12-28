<template>
  <AppModal :open="open" width="460px" @close="close">
    <template v-if="task && entry">
      <div class="panel-title gw-em-title">
        {{ entry.name || ('#' + entry.uid) }}
        <span v-if="entry.name" class="dim gw-em-uid">#{{ entry.uid }}</span>
        <span class="badge" :class="entryStatusInfo(entry).cls">{{ entryStatusInfo(entry).text }}</span>
      </div>

      <template v-if="editable">
        <template v-if="task.form === 'cash'">
          <label class="gw-field">
            <span>金额</span>
            <div class="gw-money"><i>$</i><input v-model="moneyInput" class="in" inputmode="numeric" autocomplete="off" aria-label="金额"></div>
          </label>
        </template>
        <div v-else class="gw-grid2">
          <div class="gw-field">
            <span>物品</span>
            <GwItemPicker v-model="itemIdInput" />
          </div>
          <label class="gw-field">
            <span>数量</span>
            <input v-model="qtyInput" class="in" inputmode="numeric" autocomplete="off" aria-label="数量">
          </label>
        </div>
        <label class="gw-field">
          <span>留言</span>
          <textarea v-model="msgInput" class="in" rows="3" aria-label="留言"></textarea>
        </label>
      </template>
      <div v-else class="gw-em-readonly">
        <span>奖励：<b>{{ entryRewardText(task, entry) }}</b></span>
        <span>留言：<b>{{ entry.message || '—' }}</b></span>
      </div>

      <div v-if="isConfirm" class="gw-em-block">
        <div class="gw-em-note warn">上次你点过确认（{{ fmtClockAuto(entry.confirmAt) }}），但没识别到成功提示。先到 Torn 日志确认是否已经发出，再选一个：</div>
        <div class="gw-em-acts">
          <button class="btn" :disabled="st.saving" @click="void act('notSent')">没发成（恢复待发）</button>
          <button class="btn btn-pri" :disabled="st.saving" @click="void act('markSent')">标记已发</button>
          <button class="btn" :disabled="st.saving" @click="void act('skip')">跳过</button>
        </div>
      </div>
      <div v-else-if="entry.status === 'pending' && task.status === 'draft'" class="gw-em-block">
        <div class="gw-em-acts">
          <span class="gw-em-label">还没开始发放；可在这里修改或删除这条。</span>
          <button class="btn btn-danger" :disabled="st.saving" @click="deleteConfirm = true">删除这条</button>
        </div>
      </div>
      <div v-else-if="entry.status === 'pending' && task.status === 'active'" class="gw-em-block">
        <div class="gw-em-acts">
          <span class="gw-em-label">在 Torn 页面打开这个人的发送弹窗，浮窗会接着填；也可以直接在这里标记：</span>
          <button class="btn" :disabled="st.saving" @click="void act('markSent')">标记已发</button>
          <button class="btn" :disabled="st.saving" @click="void act('markFail')">标记失败</button>
          <button class="btn" :disabled="st.saving" @click="void act('skip')">跳过</button>
          <button class="btn btn-danger gw-em-del" :disabled="st.saving" @click="deleteConfirm = true">删除这条</button>
        </div>
      </div>
      <div v-else-if="entry.status === 'pending' && task.status === 'finished'" class="gw-em-block">
        <div class="gw-em-note info">任务已结束，这条还没发。点页头「重新开始」（需没有其它进行中任务）后可继续发放。</div>
      </div>
      <div v-else class="gw-em-block">
        <div class="gw-em-acts">
          <span class="gw-em-label">已结算（{{ entry.settledAt ? fmtClockAuto(entry.settledAt) : '—' }}）。把这条放回待发，会真的需要再发一次：</span>
          <button class="btn btn-danger" :disabled="st.saving" @click="resetConfirm = true">重置为待发</button>
        </div>
      </div>

      <div v-if="errorText" class="gw-form-err">{{ errorText }}</div>

      <div class="gw-modal-acts">
        <template v-if="editable">
          <button class="btn" @click="close">取消</button>
          <button class="btn btn-pri" :disabled="st.saving" @click="void save()">保存修改</button>
        </template>
        <template v-else>
          <button class="btn" @click="close">关闭</button>
        </template>
      </div>

      <GwConfirm
        :open="resetConfirm" title="重置为待发" :text="resetText" ok-text="重置为待发" danger
        @ok="void doReset()" @cancel="resetConfirm = false"
      />
      <GwConfirm
        :open="deleteConfirm" title="删除条目" :text="deleteText" ok-text="删除" danger
        @ok="void doDelete()" @cancel="deleteConfirm = false"
      />
    </template>
    <template v-else>
      <div class="panel-title">目标条目</div>
      <p class="dim">这条目标已不存在。</p>
      <div class="gw-modal-acts"><button class="btn" @click="close">关闭</button></div>
    </template>
  </AppModal>
</template>

<script setup lang="ts">
// 普照助手 · 条目弹窗（需求 §4.4）：可编辑区 + 状态区（待发 / 待确认 / 已发·跳过·失败 的各自动作）
import { computed, ref, watch } from 'vue';
import AppModal from '../../components/AppModal.vue';
import GwConfirm from './GwConfirm.vue';
import GwItemPicker from './GwItemPicker.vue';
import { toast } from '../../components/toast';
import { useGiveawayStore } from '../../lib/stores/giveaway';
import { catalogItem } from '../../lib/catalog/store';
import { fmtClockAuto } from '../../lib/utils/format';
import {
  entryEditable, entryRewardText, entryStatusInfo, parsePosIntInput,
  type EntryEventType, type EntryFieldsPatch, type GiveawayEntryRow, type GiveawayTask,
} from '../../lib/giveaway';

const props = defineProps<{ open: boolean; taskId: string; entryId: string }>();
const emit = defineEmits<{ close: [] }>();
const st = useGiveawayStore();

const task = computed<GiveawayTask | null>(() => st.getTask(props.taskId) ?? null);
const entry = computed<GiveawayEntryRow | null>(() => task.value?.entries.find((e) => e.id === props.entryId) ?? null);
const editable = computed(() => (!!task.value && !!entry.value && entryEditable(task.value, entry.value)));
const isConfirm = computed(() => entry.value?.status === 'pending' && !!entry.value.confirmAt);

const moneyInput = ref('');
const itemIdInput = ref('');
const qtyInput = ref('');
const msgInput = ref('');
const errorText = ref('');
const resetConfirm = ref(false);
const deleteConfirm = ref(false);

const resetText = computed(() => {
  const e = entry.value;
  return e ? `将把 ${e.name ? e.name + ' ' : ''}#${e.uid} 重置为「待发」。如果之前确实已经发过，重发前请先核对，避免重复发放。` : '';
});
const deleteText = computed(() => {
  const e = entry.value;
  return e ? `删除 ${e.name ? e.name + ' ' : ''}#${e.uid} 这一条目标。` : '';
});

function syncForm(): void {
  const e = entry.value;
  const t = task.value;
  errorText.value = '';
  resetConfirm.value = false;
  deleteConfirm.value = false;
  if (!e || !t) return;
  moneyInput.value = t.form === 'cash' ? String(e.money ?? '') : '';
  itemIdInput.value = t.form === 'item' ? (e.itemId ?? '') : '';
  qtyInput.value = t.form === 'item' ? String(e.qty ?? '') : '';
  msgInput.value = e.message ?? '';
}

watch(
  () => (props.open ? `${props.entryId}:${entry.value?.status ?? ''}:${entry.value?.confirmAt ?? ''}` : ''),
  (v) => { if (v) syncForm(); },
  { immediate: true },
);

function close(): void {
  resetConfirm.value = false;
  deleteConfirm.value = false;
  emit('close');
}

async function save(): Promise<void> {
  const t = task.value;
  const e = entry.value;
  if (!t || !e) return;
  errorText.value = '';
  const fields: EntryFieldsPatch = { message: msgInput.value };
  if (t.form === 'cash') {
    const money = parsePosIntInput(moneyInput.value);
    if (money == null) { errorText.value = '金额须为正整数'; return; }
    fields.money = money;
  } else {
    if (!itemIdInput.value) { errorText.value = '请选择物品'; return; }
    const qty = parsePosIntInput(qtyInput.value);
    if (qty == null) { errorText.value = '数量须为正整数'; return; }
    fields.itemId = itemIdInput.value;
    fields.itemName = catalogItem(itemIdInput.value)?.name ?? e.itemName ?? '';
    fields.qty = qty;
  }
  const r = await st.updateEntry(t.id, e.id, fields);
  if (!r.ok) { errorText.value = r.reason ?? '保存失败'; return; }
  toast('已保存', 'success');
  close();
}

async function act(type: EntryEventType): Promise<void> {
  const t = task.value;
  const e = entry.value;
  if (!t || !e) return;
  const r = await st.entryAction(t.id, e.id, type);
  if (r.ok) close();
}

async function doReset(): Promise<void> {
  resetConfirm.value = false;
  const t = task.value;
  const e = entry.value;
  if (!t || !e) return;
  const r = await st.entryAction(t.id, e.id, 'reset');
  if (r.ok) close();
}

async function doDelete(): Promise<void> {
  deleteConfirm.value = false;
  const t = task.value;
  const e = entry.value;
  if (!t || !e) return;
  const r = await st.deleteEntry(t.id, e.id);
  if (r.ok) close();
}
</script>
