<template>
  <AppModal :open="open" width="640px" @close="close">
    <div class="panel-title">飞花参数</div>
    <div class="dim tc-hint">
      改动立即生效，只存本机并随备份同步；Torn Oracle 的 /settings 只当默认值，不会被改写。
    </div>

    <div class="tc-grp">
      <div class="tc-t">计划国家 <span class="dim">（取消勾选就不进计划；一个都不勾 = 全部）</span></div>
      <div class="tc-chips">
        <label v-for="c in st.countries" :key="c.code" class="tc-chip" :class="{ on: countryOn(c.code) }">
          <input type="checkbox" :checked="countryOn(c.code)" @change="toggleCountry(c.code)"> {{ c.name }}
        </label>
      </div>
    </div>

    <div class="tc-grp">
      <div class="tc-t">物品类别 <span class="dim">（一个都不勾 = 全部）</span></div>
      <div class="tc-chips">
        <label v-for="t in TYPES" :key="t" class="tc-chip" :class="{ on: typeOn(t) }">
          <input type="checkbox" :checked="typeOn(t)" @change="toggleType(t)"> {{ t }}
        </label>
      </div>
    </div>

    <div class="tc-grp">
      <div class="tc-t">行李与航程</div>
      <div class="tc-row">
        <label>容量<input v-model.number="form.capacity" class="in tc-num" type="number" min="1" max="500"></label>
        <label>额外格<input v-model.number="form.extraSlots" class="in tc-num" type="number" min="0" max="50"></label>
        <label>额外格放
          <select v-model="form.extraType" class="in tc-in">
            <option value="Flower">Flowers</option>
            <option value="Plushie">Plushies</option>
          </select>
        </label>
        <label>旅行方式
          <select v-model="form.travelType" class="in tc-in">
            <option value="standard">Standard</option>
            <option value="airstrip">Airstrip</option>
            <option value="wlt">Wind Lines</option>
            <option value="business">Business class</option>
          </select>
        </label>
        <label>排到几小时后<input v-model.number="form.endHours" class="in tc-num" type="number" min="0.5" max="16" step="0.5"></label>
      </div>
      <div class="dim tc-hint">容量 = 一趟能带几件；额外格只给「额外格放」那一类加包位；排到几小时后 = 只排从现在起这么多小时内能往返的趟。</div>
    </div>

    <div class="tc-grp">
      <div class="tc-t">卖价与筛选</div>
      <div class="tc-row">
        <label>卖价
          <select v-model="form.sellTo" class="in tc-in">
            <option value="best">取高</option>
            <option value="players">玩家</option>
            <option value="city">城市商店</option>
          </select>
        </label>
        <label>低于市价<input v-model.number="form.haircutPct" class="in tc-num" type="number" min="0" max="99" step="0.5">%</label>
        <label>最低每件利润<input v-model.number="form.minMargin" class="in tc-num" type="number" min="0"></label>
        <label>最高单价<input v-model.number="form.maxCost" class="in tc-num" type="number" min="0"></label>
      </div>
      <div class="dim tc-hint">卖价口径同时作用于看板与行程（同一套 margin）：取高 = 商店收价 vs 玩家价 × (1−折价)；低于市价只影响「玩家」这一边。</div>
    </div>

    <div class="tc-grp">
      <div class="tc-t">排程节奏</div>
      <div class="tc-row">
        <label>行程起点
          <select v-model="form.planMode" class="in tc-in">
            <option value="now">立即出发（当成在家）</option>
            <option value="state">按当前状态（在飞/在海外接着排）</option>
          </select>
        </label>
        <label>等待模式
          <select v-model="form.waitMode" class="in tc-in">
            <option value="now">立即出发（不等）</option>
            <option value="profit">利润优先</option>
            <option value="balanced">平衡</option>
          </select>
        </label>
        <label>最多等<input v-model.number="form.maxWait" class="in tc-num" type="number" min="0" max="480" :disabled="form.waitMode === 'now'">分钟</label>
        <label>「单趟推荐」出发窗<input v-model.number="form.oneWait" class="in tc-num" type="number" min="0" max="480">分钟（0 = 立即出发）</label>
      </div>
      <div class="dim tc-hint">
        行程是「在时间轴上挑总利润最高的一串」，等待本身也是一个选项：<b>立即出发</b> = 回来马上再走、绝不刻意等；<b>利润优先</b> = 只要等完更赚就等，等的上限就是右边这个分钟数；<b>平衡</b> = 同样受上限约束，但等 1 分钟要能挣回约 30% 的「当前最好每分钟收益」才值得等。
      </div>
    </div>

    <div class="tc-grp">
      <div class="tc-t">落地与药品</div>
      <div class="tc-row">
        <label>置信度目标<input v-model.number="form.landingTarget" class="in tc-num" type="number" min="0" max="99" step="5">%</label>
        <label>落地至少剩<input v-model.number="form.landingFloor" class="in tc-num" type="number" min="0" max="95" step="5">%</label>
      </div>
      <div class="dim tc-hint">置信度目标 / 落地至少剩 是向 Oracle 要预测时给的门槛：落地时货还在的概率 ≥ 目标、落地时货架至少还剩原来的这个百分比。</div>
      <div class="tc-row tc-sub">
        <label class="tc-check"><input v-model="form.drugPriority" type="checkbox"> 按药品冷却排出发</label>
      </div>
      <div class="tc-row" :class="{ off: !form.drugPriority }">
        <label>冷却剩不到<input v-model.number="form.maxDrugWait" class="in tc-num" type="number" min="1" max="240" :disabled="!form.drugPriority">分钟就等它结束再飞</label>
        <label>回城晚于冷却<input v-model.number="form.doseGrace" class="in tc-num" type="number" min="0" max="240" :disabled="!form.drugPriority">分钟内仍算赶上吃药</label>
      </div>
      <div class="dim tc-hint" :class="{ off: !form.drugPriority }">
        冷却 = 还要等多久才能吃药。勾上后：冷却在「冷却剩不到」的分钟数内结束，就先在家等到点再出发，等太久就不等了；
        冷却会在你出门后结束的那些趟，回城必须落在「冷却结束 + 回城容差」之内，超出的不排——你在飞机上没法吃药，白等一场。容差填 0 = 一分钟都不许晚。
      </div>
    </div>

    <div class="tc-acts">
      <button class="btn" @click="resetLocal">恢复 Torn Oracle 默认值</button>
      <span class="spacer"></span>
      <button class="btn" @click="close">取消</button>
      <button class="btn btn-pri" :disabled="saving" @click="save">{{ saving ? '保存中…' : '保存' }}</button>
    </div>
  </AppModal>
</template>

<script setup lang="ts">
// 飞花参数弹窗（参考脚本 Settings 页的分组口径，收敛成一张表单）
// 只改本地覆盖值：容量/额外格/旅行方式/卖价/排程/阈值/类别；不写回 Torn Oracle 的 /settings（D13）
import { reactive, ref, watch } from 'vue';
import AppModal from '../../components/AppModal.vue';
import { useTravelStore } from '../../lib/stores/travel';
import { toast } from '../../components/toast';

const props = defineProps<{ open: boolean }>();
const emit = defineEmits<{ close: [] }>();

const st = useTravelStore();
const saving = ref(false);

const TYPES = ['Flower', 'Plushie', 'Drug', 'Other', 'Artifact', 'Weapon', 'Armor', 'Clothing', 'Material', 'Tool', 'Medical', 'Alcohol'];

interface Form {
  capacity: number; extraSlots: number; extraType: string; travelType: string; endHours: number;
  sellTo: 'players' | 'city' | 'best'; haircutPct: number; minMargin: number; maxCost: number;
  landingTarget: number; landingFloor: number; drugPriority: boolean; maxDrugWait: number; doseGrace: number;
  waitMode: 'now' | 'profit' | 'balanced'; maxWait: number; planMode: 'now' | 'state'; oneWait: number;
  itemTypes: string[]; countries: string[];
}

const form = reactive<Form>({
  capacity: 28, extraSlots: 0, extraType: 'Flower', travelType: 'airstrip', endHours: 8,
  sellTo: 'best', haircutPct: 5, minMargin: 0, maxCost: 0,
  landingTarget: 75, landingFloor: 25, drugPriority: false, maxDrugWait: 30, doseGrace: 30,
  waitMode: 'profit', maxWait: 30, planMode: 'now', oneWait: 0,
  itemTypes: [], countries: [],
});

function fill(): void {
  const c = st.cfg;
  const o = st.oracleCfg;
  const v = st.overrides;
  form.capacity = c.capacity;
  form.extraSlots = c.extraSlots;
  form.extraType = c.extraType;
  form.travelType = c.travelType;
  form.endHours = v.endHours ?? o?.end_hours ?? 8;
  form.sellTo = c.sellTo;
  form.haircutPct = c.haircutPct;
  form.minMargin = v.minMargin ?? o?.min_margin ?? 0;
  form.maxCost = v.maxCost ?? o?.max_cost ?? 0;
  form.landingTarget = Math.round((v.landingTarget ?? o?.landing_target ?? 0.75) * 100);
  form.landingFloor = Math.round((v.landingFloor ?? o?.landing_floor ?? 0.25) * 100);
  form.drugPriority = v.drugPriority ?? false;
  form.maxDrugWait = v.maxDrugWait ?? 30;
  form.itemTypes = (v.itemTypes ?? o?.item_types ?? []).slice();
  form.countries = st.planCountries.slice();
}

watch(() => props.open, (v) => { if (v) fill(); }, { immediate: true });

function countryOn(code: string): boolean {
  return form.countries.length ? form.countries.includes(code) : true;
}
function toggleCountry(code: string): void {
  const all = st.countries.map((c) => c.code);
  const base = form.countries.length ? form.countries.slice() : all.slice();
  const next = base.includes(code) ? base.filter((c) => c !== code) : [...base, code];
  form.countries = next.length === all.length ? [] : next;
}

function typeOn(t: string): boolean {
  return form.itemTypes.length ? form.itemTypes.includes(t) : true;
}
function toggleType(t: string): void {
  const base = form.itemTypes.length ? form.itemTypes.slice() : TYPES.slice();
  const next = base.includes(t) ? base.filter((x) => x !== t) : [...base, t];
  form.itemTypes = next.length === TYPES.length ? [] : next;
}

async function save(): Promise<void> {
  saving.value = true;
  try {
    await st.patchOverrides({
      capacity: Math.max(1, Math.round(form.capacity || 28)),
      extraSlots: Math.max(0, Math.round(form.extraSlots || 0)),
      extraType: form.extraType,
      travelType: form.travelType,
      sellTo: form.sellTo,
      haircutPct: Math.min(99, Math.max(0, Number(form.haircutPct) || 0)),
      endHours: Math.min(16, Math.max(0.5, Number(form.endHours) || 8)),
      minMargin: Math.max(0, Number(form.minMargin) || 0),
      maxCost: Math.max(0, Number(form.maxCost) || 0),
      landingTarget: Math.min(0.99, Math.max(0, Number(form.landingTarget) / 100 || 0)),
      landingFloor: Math.min(0.95, Math.max(0, Number(form.landingFloor) / 100 || 0)),
      drugPriority: !!form.drugPriority,
      maxDrugWait: Math.min(240, Math.max(1, Number(form.maxDrugWait) || 30)),
      doseGrace: Math.min(240, Math.max(0, Number(form.doseGrace) || 0)),
      waitMode: form.waitMode,
      maxWait: Math.min(480, Math.max(0, Number(form.maxWait) || 0)),
      oneWait: Math.min(480, Math.max(0, Number(form.oneWait) || 0)),
      itemTypes: form.itemTypes.slice(),
    });
    st.setPlanMode(form.planMode);
    await st.setPlanCountries(form.countries.slice());
    toast('参数已保存', 'success');
    close();
  } catch (e) {
    toast('保存失败：' + (e as Error).message, 'error', 5000);
  } finally {
    saving.value = false;
  }
}

async function resetLocal(): Promise<void> {
  await st.patchOverrides({
    capacity: st.oracleCfg?.capacity ?? 28, extraSlots: st.oracleCfg?.extra_slots ?? 0,
    extraType: st.oracleCfg?.extra_type ?? 'Flower', travelType: st.oracleCfg?.travel_type ?? 'airstrip',
    sellTo: st.oracleCfg?.sell_to ?? 'best', haircutPct: st.oracleCfg?.haircut_pct ?? 5,
    endHours: st.oracleCfg?.end_hours ?? 8, minMargin: st.oracleCfg?.min_margin ?? 0,
    maxCost: st.oracleCfg?.max_cost ?? 0, landingTarget: st.oracleCfg?.landing_target ?? 0.75,
    landingFloor: st.oracleCfg?.landing_floor ?? 0.25, drugPriority: false, maxDrugWait: 30, doseGrace: 30,
    waitMode: 'profit', maxWait: 30, oneWait: 0,
    itemTypes: (st.oracleCfg?.item_types ?? []).slice(),
  });
  await st.setPlanCountries([]);
  fill();
  toast('已恢复默认值', 'info');
}

function close(): void { emit('close'); }
</script>

<style scoped>
.tc-hint { font-size: 11px; margin-bottom: 10px; }
.tc-grp { border-top: 1px solid var(--c-border); padding: 10px 0 4px; }
.tc-grp:first-of-type { border-top: 0; }
.tc-t { font-size: 12px; color: #fff; font-weight: 600; margin-bottom: 6px; }
.tc-t .dim { font-weight: 400; font-size: 11px; }
.tc-chips { display: flex; flex-wrap: wrap; gap: 6px; }
.tc-chip { display: inline-flex; align-items: center; gap: 4px; padding: 2px 9px; border-radius: 999px;
  border: 1px solid var(--c-border); color: var(--c-dim); font-size: 12px; cursor: pointer; user-select: none; }
.tc-chip.on { border-color: #3a4a58; background: #20262d; color: var(--c-text); }
.tc-chip input { margin: 0; accent-color: var(--c-accent); }
.tc-row { display: flex; flex-wrap: wrap; gap: 10px 14px; font-size: 12px; }
.tc-row label { display: flex; align-items: center; gap: 6px; color: var(--c-dim); }
.tc-num { width: 84px; }
.tc-in { min-width: 118px; }
.tc-check { color: var(--c-text); }
.tc-sub { margin-top: 6px; }
.off { opacity: .45; }
.tc-acts { display: flex; gap: 8px; align-items: center; margin-top: 12px; }
.tc-acts .spacer { flex: 1; }
</style>
