<template>
  <AppModal :open="open" width="520px" @close="emit('update:open', false)">
    <div class="econ-form">
      <div class="panel-title">手动科目 · 贷款利息</div>
      <p class="dim" style="margin:0 0 8px">
        账本（收支构成 / 现金账 / 物品账 / 两张明细）<b>只统计真实日志</b>；这里只填日志里没有的固定支出——<b>贷款利息</b>。
        打工 / 公司工资走日志（Job pay），代持分成在「经营数据 · 代持」里按比例配置，都不在这里录。
        <b>贷款利息只出现在页面底部的「经常性覆盖」卡上</b>，不混进日志账。
      </p>

      <div class="row">
        <label>名称</label>
        <input v-model="form.label" class="in" placeholder="如：老王 3b 借款">
      </div>

      <div class="row"><label>本金</label><input v-model.number="form.principal" class="in num" type="number" placeholder="3000000000"></div>
      <div class="row"><label>月利率</label><input v-model.number="form.ratePct" class="in num" type="number" step="0.1" placeholder="3 表示 3%"></div>
      <div class="row"><label>起 / 止</label>
        <div style="display:flex;gap:6px;flex:1">
          <input v-model="form.startDate" class="in num" type="date">
          <input v-model="form.endDate" class="in num" type="date">
        </div>
      </div>
      <div class="dim" style="font-size:11px;margin:2px 0 6px">
        月息 ≈ <b class="num">{{ monthlyInterest }}</b>（本金 × 利率），按区间天数 / 30 摊到报表里。
      </div>

      <div class="row"><label>备注</label><input v-model="form.note" class="in" placeholder="可空"></div>

      <div class="toolbar" style="margin:10px 0 0">
        <button class="btn btn-pri" @click="submit">{{ editingId ? '保存修改' : '添加' }}</button>
        <button v-if="editingId" class="btn" @click="cancelEdit">取消编辑</button>
        <button class="btn" @click="emit('update:open', false)">关闭</button>
      </div>

      <div v-if="items.length" style="margin-top:12px">
        <div class="panel-title" style="font-size:12px">已添加</div>
        <div v-for="m in items" :key="m.id" class="econ-manual-row" :class="{ editing: editingId === m.id }">
          <span>{{ m.label || (m.type === 'loan' ? '贷款' : '旧科目') }}</span>
          <span class="dim num">{{ manualSummary(m) }}</span>
          <button v-if="m.type === 'loan'" class="btn" style="padding:1px 6px" @click="editItem(m)">{{ editingId === m.id ? '编辑中' : '改' }}</button>
          <span v-else class="badge b-yellow" style="margin-left:6px">旧科目·只能删</span>
          <button class="btn" style="padding:1px 6px" @click="remove(m.id)">删</button>
        </div>
      </div>
    </div>
  </AppModal>
</template>

<script setup lang="ts">
// 手动科目弹窗：只剩贷款利息（需求 §6 M17、§13）。固定月薪走日志（Job pay）、
// 代持分成走「经营数据 · 代持」的比例配置，两者都不再手工录；早期存下的
// salary / share 行仍照原样列出、可删，但不能再新建或改写（表单里没有它们的字段）。
import { computed, reactive, ref } from 'vue';
import AppModal from '../../components/AppModal.vue';
import { fmtShort } from '../../lib/utils/format';
import type { ManualEntry } from '../../lib/economy';

const props = defineProps<{ open: boolean; items: ManualEntry[] }>();
const emit = defineEmits<{ 'update:open': [v: boolean]; save: [list: ManualEntry[]] }>();

interface FormShape {
  label: string;
  principal?: number;
  ratePct?: number;
  startDate: string;
  endDate: string;
  note: string;
}

const form = reactive<FormShape>({
  label: '',
  principal: 3_000_000_000,
  ratePct: 3,
  startDate: '',
  endDate: '',
  note: '',
});

const monthlyInterest = computed(() => {
  const p = Number(form.principal) || 0;
  const r = (Number(form.ratePct) || 0) / 100;
  return fmtShort(p * r);
});

/** 正在编辑的那条（null = 新增模式） */
const editingId = ref<string | null>(null);

/** 把已有条目读回表单：贷款按本金 + 月利率（%）还原 */
function editItem(m: ManualEntry) {
  editingId.value = m.id;
  form.label = m.label ?? '';
  form.principal = m.principal;
  form.ratePct = m.rate != null ? Math.round(m.rate * 1000) / 10 : undefined;
  form.startDate = m.startDate ?? '';
  form.endDate = m.endDate ?? '';
  form.note = m.note ?? '';
}

function cancelEdit() {
  editingId.value = null;
  form.label = '';
  form.note = '';
}

/** 新增或保存修改：编辑时保留原 id，列表里就地替换 */
function submit() {
  const id = editingId.value ?? 'm_' + Date.now();
  const m: ManualEntry = {
    id,
    type: 'loan',
    label: form.label || '贷款',
    principal: Number(form.principal) || undefined,
    rate: (Number(form.ratePct) || 0) / 100,
    startDate: form.startDate || undefined,
    endDate: form.endDate || undefined,
    note: form.note || undefined,
  };
  const list = editingId.value
    ? props.items.map((x) => (x.id === editingId.value ? m : x))
    : [...props.items, m];
  emit('save', list);
  editingId.value = null;
  form.label = '';
  form.note = '';
}

function remove(id: string) {
  emit('save', props.items.filter((m) => m.id !== id));
}

function manualSummary(m: ManualEntry): string {
  if (m.type === 'loan') return `${fmtShort(m.principal ?? 0)} × ${((m.rate ?? 0) * 100).toFixed(1)}%/月`;
  return `${fmtShort(m.monthlyAmount ?? 0)}/月（旧）`;
}
</script>
