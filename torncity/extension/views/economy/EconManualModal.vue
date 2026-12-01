<template>
  <AppModal :open="open" width="520px" @close="emit('update:open', false)">
    <div class="econ-form">
      <div class="panel-title">手动科目</div>
      <p class="dim" style="margin:0 0 8px">
        日志里能算的都自动算了：工资、帮派分红、OC、犯罪、买卖。这里只填日志拿不到的——贷款利息、代持分成、固定月薪。
      </p>

      <div class="row">
        <label>类型</label>
        <select v-model="form.type" class="in">
          <option value="loan">贷款（按天摊息）</option>
          <option value="salary">固定月薪（打工）</option>
          <option value="share">代持分成（按月）</option>
        </select>
      </div>

      <div class="row">
        <label>名称</label>
        <input v-model="form.label" class="in" placeholder="如：老王 3b 借款 / 老板分成">
      </div>

      <template v-if="form.type === 'loan'">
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
      </template>

      <template v-else>
        <div class="row"><label>月额</label><input v-model.number="form.monthlyAmount" class="in num" type="number" placeholder="每月到手金额"></div>
        <div class="dim" style="font-size:11px;margin:2px 0 6px">月额会按月摊到报表的「工资 / 公司提取」科目。</div>
      </template>

      <div class="row"><label>备注</label><input v-model="form.note" class="in" placeholder="可空"></div>

      <div class="toolbar" style="margin:10px 0 0">
        <button class="btn btn-pri" @click="add">添加</button>
        <button class="btn" @click="emit('update:open', false)">关闭</button>
      </div>

      <div v-if="items.length" style="margin-top:12px">
        <div class="panel-title" style="font-size:12px">已添加</div>
        <div v-for="m in items" :key="m.id" class="econ-manual-row">
          <span>{{ m.label || m.type }}</span>
          <span class="dim num">{{ manualSummary(m) }}</span>
          <button class="btn" style="padding:1px 6px" @click="remove(m.id)">删</button>
        </div>
      </div>
    </div>
  </AppModal>
</template>

<script setup lang="ts">
// 手动科目弹窗：贷款 / 固定月薪 / 代持分成（需求 §6 M17、§13）
import { computed, reactive } from 'vue';
import AppModal from '../../components/AppModal.vue';
import { fmtShort } from '../../lib/utils/format';
import type { ManualEntry } from '../../lib/economy';

const props = defineProps<{ open: boolean; items: ManualEntry[] }>();
const emit = defineEmits<{ 'update:open': [v: boolean]; save: [list: ManualEntry[]] }>();

interface FormShape {
  type: ManualEntry['type'];
  label: string;
  principal?: number;
  ratePct?: number;
  startDate: string;
  endDate: string;
  monthlyAmount?: number;
  note: string;
}

const form = reactive<FormShape>({
  type: 'loan',
  label: '',
  principal: 3_000_000_000,
  ratePct: 3,
  startDate: '',
  endDate: '',
  monthlyAmount: undefined,
  note: '',
});

const monthlyInterest = computed(() => {
  const p = Number(form.principal) || 0;
  const r = (Number(form.ratePct) || 0) / 100;
  return fmtShort(p * r);
});

function add() {
  const m: ManualEntry = {
    id: 'm_' + Date.now(),
    type: form.type,
    label: form.label || (form.type === 'loan' ? '贷款' : form.type === 'salary' ? '月薪' : '代持分成'),
    principal: form.type === 'loan' ? Number(form.principal) || undefined : undefined,
    rate: form.type === 'loan' ? (Number(form.ratePct) || 0) / 100 : undefined,
    startDate: form.startDate || undefined,
    endDate: form.endDate || undefined,
    monthlyAmount: form.type === 'loan' ? undefined : Number(form.monthlyAmount) || undefined,
    note: form.note || undefined,
  };
  emit('save', [...props.items, m]);
  form.label = '';
  form.note = '';
}

function remove(id: string) {
  emit('save', props.items.filter((m) => m.id !== id));
}

function manualSummary(m: ManualEntry): string {
  if (m.type === 'loan') return `${fmtShort(m.principal ?? 0)} × ${((m.rate ?? 0) * 100).toFixed(1)}%/月`;
  return `${fmtShort(m.monthlyAmount ?? 0)}/月`;
}
</script>
