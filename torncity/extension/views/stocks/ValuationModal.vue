<template>
  <AppModal :open="open" width="520px" @close="emit('close')">
    <div style="font-weight:700;color:#fff;font-size:14px;margin-bottom:4px">估值参数与门槛</div>
    <div class="sk-note" style="margin-bottom:6px">只影响 ROI / 目标价的折算与门槛比较，不改游戏内数据。保存后立即重算并写入本地配置（随备份同步）。</div>

    <div class="sk-form-sec">门槛（机会成本）</div>
    <div class="sk-form-row">
      <label>门槛来源</label>
      <select class="in" v-model="form.thresholdMode">
        <option value="manual">手填门槛</option>
        <option value="bank">银行有效 APR（90 天最优）</option>
      </select>
      <span class="hint">{{ bankHint }}</span>
    </div>
    <div class="sk-form-row">
      <label>手填门槛 %</label>
      <input class="in sk-num" type="number" min="0" max="200" step="0.1" v-model="form.manual">
      <span class="hint">ROI ≥ 它算达标</span>
    </div>
    <div class="sk-form-row">
      <label>Bank Interest merit（0–10）</label>
      <input class="in sk-num" type="number" min="0" max="10" step="1" v-model="form.merits">
      <span class="hint">{{ meritHint }}</span>
    </div>
    <div class="sk-form-row">
      <label>持有 TCI（+10%）</label>
      <input type="checkbox" v-model="form.tci" :disabled="st.hasTciActual != null">
      <span class="hint" style="width:auto">{{ tciHint }}</span>
    </div>

    <div class="sk-form-sec">分红估值（折钱用）</div>
    <div class="sk-form-row"><label>100 能量值多少钱</label><input class="in sk-num" v-model="form.energy" placeholder="0 = 不估值"><span class="hint">MCS</span></div>
    <div class="sk-form-row"><label>50 神经值多少钱</label><input class="in sk-num" v-model="form.nerve" placeholder="0 = 不估值"><span class="hint">CBD</span></div>
    <div class="sk-form-row"><label>1000 快乐值多少钱</label><input class="in sk-num" v-model="form.happy" placeholder="0 = 不估值"><span class="hint">EVL</span></div>
    <div class="sk-form-row"><label>物品折价 %</label><input class="in sk-num" v-model="form.disc" placeholder="0"><span class="hint">所有物品分红</span></div>
    <div class="sk-form-row"><label>HRG 随机房产（每块）</label><input class="in sk-num" v-model="form.hrg" placeholder="留空 = 不估值"><span class="hint">需手填</span></div>
    <div class="sk-form-row"><label>BAG 弹药包（每块）</label><input class="in sk-num" v-model="form.bag" placeholder="留空 = 不估值"><span class="hint">直接进弹药</span></div>
    <div class="sk-form-row"><label>TCC 服装箱（每块）</label><input class="in sk-num" v-model="form.tcc" placeholder="留空 = 不估值"><span class="hint">随机服装箱</span></div>
    <div class="sk-note" style="margin-top:4px">
      点数单价自动取点数市场（数量 ≥10 的挂单中位）：{{ st.effectiveValuation.pointsUnit != null ? usd(st.effectiveValuation.pointsUnit) : '暂未取到（PTS 记为需估值）' }}。
      物品单价取官方估值 Value（无则回收价），再乘上面的折价 %。
    </div>

    <div class="sk-modal-foot">
      <button class="btn" @click="emit('close')">取消</button>
      <button class="btn btn-pri" @click="save">保存并重算</button>
    </div>
  </AppModal>
</template>

<script setup lang="ts">
// 估值参数弹窗：门槛（手填 / 银行 + merit + TCI）+ 分红折钱参数（能量/神经/快乐、物品折价、三只手填估值）
// 保存调用 store 的配置动作 → computed 立即重算 → flushConfig 写 settings['stocks.config']
import { computed, reactive, watch } from 'vue';
import AppModal from '../../components/AppModal.vue';
import { toast } from '../../components/toast';
import { useStocksStore } from '../../lib/stores/stocks';
import { usd } from './format';

const props = defineProps<{ open: boolean }>();
const emit = defineEmits<{ close: [] }>();
const st = useStocksStore();

const form = reactive({
  thresholdMode: 'manual',
  manual: '20',
  merits: '0',
  tci: false,
  energy: '',
  nerve: '',
  happy: '',
  disc: '0',
  hrg: '',
  bag: '',
  tcc: '',
});

function sync(): void {
  const c = st.config;
  form.thresholdMode = c.thresholdMode;
  form.manual = String(c.manualThresholdPct);
  form.merits = String(c.bankMerits);
  form.tci = st.effectiveHasTci;
  form.energy = c.valuation.energyPer100 > 0 ? String(c.valuation.energyPer100) : '';
  form.nerve = c.valuation.nervePer50 > 0 ? String(c.valuation.nervePer50) : '';
  form.happy = c.valuation.happyPer1000 > 0 ? String(c.valuation.happyPer1000) : '';
  form.disc = String(c.valuation.itemDiscountPct || 0);
  form.hrg = c.valuation.manualItemValue[22] != null ? String(c.valuation.manualItemValue[22]) : '';
  form.bag = c.valuation.manualItemValue[27] != null ? String(c.valuation.manualItemValue[27]) : '';
  form.tcc = c.valuation.manualItemValue[31] != null ? String(c.valuation.manualItemValue[31]) : '';
}

watch(() => props.open, (v) => { if (v) sync(); }, { immediate: true });

const bankHint = computed(() => {
  if (!st.bankHurdle) return '银行利率未取到 → 回退手填';
  return `${st.bankHurdle.days} 天：${st.bankHurdle.baseRatePct}% → ${st.bankHurdle.effectiveAprPct.toFixed(2)}%`;
});
const meritHint = computed(() => (st.meritAuto ? `已自动读到 ${st.meritLevel}` : '手填（拉取不到）'));
const tciHint = computed(() => {
  if (st.hasTciActual === true) return '已按实际持仓自动识别：持有且加成已激活（门槛自动含 TCI）';
  if (st.hasTciActual === false) return '已按实际持仓自动识别：未持有或未激活（门槛自动不含 TCI）';
  return 'Wiki / 社区口径，可手填覆盖（加载持仓后按实际识别）';
});

function numOf(raw: string, dflt: number): number {
  const v = parseFloat(String(raw ?? '').replace(/[$,]/g, ''));
  return Number.isFinite(v) ? Math.max(0, v) : dflt;
}
function optOf(raw: string): number | null {
  const s = String(raw ?? '').trim();
  if (!s) return null;
  const v = parseFloat(s.replace(/[$,]/g, ''));
  return Number.isFinite(v) && v > 0 ? v : null;
}

function save(): void {
  const stc = st;
  st.setThresholdMode(form.thresholdMode === 'bank' ? 'bank' : 'manual');
  st.setManualThreshold(numOf(form.manual, stc.config.manualThresholdPct));
  st.setBankMerits(numOf(form.merits, stc.config.bankMerits));
  st.setHasTci(form.tci);
  st.setValuation({
    energyPer100: numOf(form.energy, 0),
    nervePer50: numOf(form.nerve, 0),
    happyPer1000: numOf(form.happy, 0),
    itemDiscountPct: Math.min(100, numOf(form.disc, 0)),
    manualItemValue: { 22: optOf(form.hrg), 27: optOf(form.bag), 31: optOf(form.tcc) },
  });
  void stc.flushConfig();
  emit('close');
  toast('估值已更新，排行已重算');
}
</script>
