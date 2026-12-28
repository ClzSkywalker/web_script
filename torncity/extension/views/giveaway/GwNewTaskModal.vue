<template>
  <AppModal :open="open" width="480px" @close="emit('close')">
    <div class="panel-title">新建任务</div>
    <div v-if="error" class="gw-form-err">{{ error }}</div>
    <label class="gw-field">
      <span>任务名称</span>
      <input v-model="form.name" class="in" maxlength="40" placeholder="如：12 月帮派活动奖品" aria-label="任务名称">
    </label>
    <div class="gw-field">
      <span>形式（创建后不可改）</span>
      <div class="gw-seg gw-seg-full" role="tablist" aria-label="任务形式">
        <button type="button" role="tab" :aria-selected="form.form === 'cash'" :class="{ on: form.form === 'cash' }" @click="form.form = 'cash'">现金 · 档案页 Send Money</button>
        <button type="button" role="tab" :aria-selected="form.form === 'item'" :class="{ on: form.form === 'item' }" @click="form.form = 'item'">物品 · 物品页 Send</button>
      </div>
    </div>
    <div v-if="form.form === 'cash'" class="gw-field">
      <span>默认奖励（每人金额）</span>
      <div class="gw-money"><i>$</i><input v-model="form.money" class="in" inputmode="numeric" autocomplete="off" placeholder="如 1000000" aria-label="默认金额"></div>
    </div>
    <div v-else class="gw-grid2">
      <div class="gw-field">
        <span>默认物品</span>
        <GwItemPicker v-model="form.itemId" />
      </div>
      <label class="gw-field">
        <span>默认数量</span>
        <input v-model="form.qty" class="in" inputmode="numeric" autocomplete="off" placeholder="如 2" aria-label="默认数量">
      </label>
    </div>
    <label class="gw-field">
      <span>默认留言</span>
      <input v-model="form.message" class="in" placeholder="可空" aria-label="默认留言">
    </label>
    <div class="gw-toggle-row">
      <div class="gw-toggle-info">
        <b>自动预填发送弹窗</b>
        <span class="gw-hint">开启：点开 Torn 发送弹窗后自动填入金额 / 数量、UID、留言，确认键由你点。</span>
        <span class="gw-risk">辅助填写游戏内交互，自担风险（安全基线 SD-4）</span>
      </div>
      <button type="button" class="gw-switch" :class="{ on: form.autoFill }" role="switch" :aria-checked="form.autoFill" aria-label="自动预填发送弹窗" @click="form.autoFill = !form.autoFill"><i></i></button>
    </div>
    <div class="gw-modal-acts">
      <button class="btn" @click="emit('close')">取消</button>
      <button class="btn btn-pri" :disabled="saving" @click="void submit()">{{ saving ? '保存中…' : '创建并添加目标' }}</button>
    </div>
  </AppModal>
</template>

<script setup lang="ts">
// 新建任务弹窗（需求 §4.3）：名称 / 形式 / 默认奖励 / 默认留言 / 自动预填开关 → 建草稿并进详情
import { reactive, ref, watch } from 'vue';
import AppModal from '../../components/AppModal.vue';
import GwItemPicker from './GwItemPicker.vue';
import { useGiveawayStore } from '../../lib/stores/giveaway';
import { catalogItem } from '../../lib/catalog/store';
import { parsePosIntInput, type GiveawayForm } from '../../lib/giveaway';

const props = defineProps<{ open: boolean }>();
const emit = defineEmits<{ close: []; created: [id: string] }>();
const st = useGiveawayStore();

const saving = ref(false);
const error = ref('');
const form = reactive<{ name: string; form: GiveawayForm; money: string; itemId: string; qty: string; message: string; autoFill: boolean }>({
  name: '', form: 'cash', money: '', itemId: '', qty: '', message: '', autoFill: true,
});

watch(() => props.open, (open) => {
  if (!open) return;
  Object.assign(form, { name: '', form: 'cash', money: '', itemId: '', qty: '', message: '', autoFill: true });
  error.value = '';
});

async function submit(): Promise<void> {
  error.value = '';
  const name = form.name.trim();
  if (!name) { error.value = '请填任务名称'; return; }
  if (name.length > 40) { error.value = '任务名称最多 40 字'; return; }
  saving.value = true;
  try {
    if (form.form === 'cash') {
      const money = parsePosIntInput(form.money);
      if (money == null) { error.value = '默认金额需为正整数'; return; }
      const r = await st.createTask({ name, form: 'cash', defaultMoney: money, defaultMessage: form.message, autoFill: form.autoFill });
      if (!r.ok || !r.id) { error.value = r.reason ?? '创建失败'; return; }
      emit('created', r.id);
      return;
    }
    if (!form.itemId) { error.value = '请选择默认物品'; return; }
    const qty = parsePosIntInput(form.qty);
    if (qty == null) { error.value = '默认数量需为正整数'; return; }
    const r = await st.createTask({
      name, form: 'item', defaultItemId: form.itemId, defaultItemName: catalogItem(form.itemId)?.name ?? '',
      defaultQty: qty, defaultMessage: form.message, autoFill: form.autoFill,
    });
    if (!r.ok || !r.id) { error.value = r.reason ?? '创建失败'; return; }
    emit('created', r.id);
  } finally {
    saving.value = false;
  }
}
</script>
