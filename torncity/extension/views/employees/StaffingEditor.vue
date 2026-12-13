<template>
  <AppModal :open="open" @close="emit('update:open', false)">
    <div class="panel-title">编制编辑器（矿业公司）</div>
    <div class="form-row">
      <label>容量档</label>
      <select v-model.number="cap" class="in">
        <option v-for="l in ladder" :key="l.employees" :value="l.employees">
          {{ l.employees }} 人{{ l.cost ? `（升级 $${fmtInt(l.cost)}）` : '（初始）' }}{{ verifiedList.includes(l.employees) ? ' ✔实测' : '' }}
        </option>
        <option v-if="curCap != null && !ladder.some((l) => l.employees === curCap)" :value="curCap">{{ curCap }} 人（当前）</option>
      </select>
      <span class="dim" style="font-size:11px">切换容量档会载入该档预设模板</span>
    </div>

    <div style="max-height:var(--list-max-h);overflow-y:auto;margin:6px 0">
      <div v-for="p in posList" :key="p.name" class="form-row" :title="p.note">
        <label>
          {{ p.name }}
          <span v-if="p.special && p.special !== p.name" class="badge b-purple" style="font-size:10px;padding:0 5px">{{ p.special }}</span>
        </label>
        <input v-model.number="values[p.name]" class="in" type="number" min="0" max="20" step="1" style="width:64px">
        <span class="dim" style="font-size:11px;flex:1">{{ p.note.slice(0, 40) }}</span>
      </div>
    </div>

    <div class="kv"><span class="k">目标合计</span><span v-html="sumHtml"></span></div>
    <div class="dim" style="font-size:11px;margin:6px 0">
      目标人数就是编制本身：没有哪类岗位被锁定，名额一律按同行头部共识或你手填的值。<br>
      编制保存在本机（staffing.{{ typeId }}.{{ cap }}），不会向游戏提交任何操作。
    </div>
    <div style="display:flex;gap:8px;justify-content:flex-end">
      <button class="btn" :disabled="!benchReady" :title="benchTitle" @click="loadBench">从同行基准生成</button>
      <button class="btn" @click="loadPreset">恢复该档默认模板</button>
      <button class="btn" @click="emit('update:open', false)">取消</button>
      <button class="btn btn-pri" @click="save">保存编制</button>
    </div>
  </AppModal>
</template>

<script setup lang="ts">
// 编制编辑器（旧 openStaffingEditor 移植）：容量档切换载入预设 / 合计校验 / 保存本机
import { computed, reactive, ref, watch } from 'vue';
import { useEmployeesStore } from '../../lib/stores/employees';
import { fmtInt } from '../../lib/utils/format';
import { toast } from '../../components/toast';
import AppModal from '../../components/AppModal.vue';

const props = defineProps<{ open: boolean }>();
const emit = defineEmits<{ 'update:open': [v: boolean] }>();
const st = useEmployeesStore();

const cap = ref<number | null>(null);
const values = reactive<Record<string, number>>({});

const ladder = computed(() => st.pos?.adapter?.capacityLadder ?? []);
const verifiedList = computed(() => st.pos?.adapter?.presetVerified ?? []);
const curCap = computed(() => st.staffing?.capacity ?? null);
const typeId = computed(() => st.pos?.adapter?.typeId ?? '?');

const posList = computed(() => {
  const pos = st.pos;
  return Object.values(pos?.map ?? {})
    .sort((a, b) => (a.order ?? 999) - (b.order ?? 999))
    .map((p) => ({
      name: p.name,
      special: p.special,
      note: pos?.adapter?.positionNotes?.[p.name] || '',
    }));
});

const sum = computed(() => Object.values(values).reduce((s, v) => s + (Number(v) || 0), 0));
const sumHtml = computed(() => {
  const c = cap.value ?? 0;
  let html = `<b style="color:${sum.value > c ? 'var(--c-red)' : sum.value === c ? 'var(--c-green)' : 'inherit'}">${sum.value}</b> / 容量 ${c}`;
  if (sum.value < c) html += ` <span class="c-yellow">（余 ${c - sum.value} 个容量未编入岗位）</span>`;
  if (sum.value > c) html += ' <span class="c-red">（超出容量！）</span>';
  return html;
});

/** 同行基准是否可用（采样的容量档必须与当前选中的容量档一致） */
const benchReady = computed(() => !!st.bench && Object.keys(st.bench.targets).length > 0 && st.bench.capacity === cap.value);
const benchTitle = computed(() => {
  if (!st.bench || !Object.keys(st.bench.targets).length) return '还没有同行基准：先在员工页「调研同行」';
  if (st.bench.capacity !== cap.value) return '同行基准的容量档与当前选中的档位不一致，先切回该档';
  return '载入头部公司的中位编制（仍可逐岗改）';
});

/** 从同行基准生成：只填表单，不落库（保存仍走「保存编制」） */
function loadBench() {
  if (!benchReady.value || !st.bench) return;
  for (const el of posList.value) values[el.name] = st.bench.targets[el.name] ?? 0;
  toast('已载入同行共识编制，确认后保存', 'success');
}

function loadPreset() {
  const preset = st.pos?.adapter?.staffingPresets?.[cap.value as number];
  if (!preset) return;
  for (const el of posList.value) values[el.name] = preset[el.name] ?? 0;
}

// 打开时初始化：当前编制目标 + 容量档
watch(() => props.open, (v) => {
  if (!v) return;
  cap.value = st.staffing?.capacity ?? st.pos?.adapter?.staffingDefaultCapacity ?? null;
  for (const el of posList.value) values[el.name] = st.staffing?.targets?.[el.name] ?? 0;
});
watch(cap, () => loadPreset());

async function save() {
  const targets: Record<string, number> = {};
  for (const el of posList.value) {
    const v = Math.max(0, Math.min(20, Number(values[el.name]) || 0));
    if (v > 0) targets[el.name] = v;
  }
  const ok = await st.saveStaffing(cap.value as number, targets);
  if (ok) emit('update:open', false);
}
</script>
