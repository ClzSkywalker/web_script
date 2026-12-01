<template>
  <div class="ind-card">
    <h4>公司岗位 <span class="dim" style="font-weight:400">M = 体力 · I = 智力 · E = 耐力；增益为每日工作属性</span>
      <span style="flex:1"></span>
      <label style="display:flex;align-items:center;gap:5px;font-weight:400;font-size:11px">
        <input v-model="bilingual" type="checkbox"> 中英对照
      </label>
    </h4>
    <ShellTable v-if="positions.length" :shell="posShell" bare>
      <tr v-for="p in positions" :key="p.name">
        <td>{{ p.name }}</td>
        <td class="num dim">{{ trio(p.required) }}</td>
        <td class="num">{{ trio(p.dailyGains) }}</td>
        <td>{{ p.ability && p.ability !== 'None' ? p.ability : '—' }}</td>
        <td class="desc">
          {{ p.descriptionCN || p.description }}
          <div v-if="bilingual && p.descriptionCN" class="dim" style="font-size:10.5px;opacity:.75">{{ p.description }}</div>
        </td>
      </tr>
    </ShellTable>
    <div v-else class="dim" style="font-size:11.5px;padding:6px 0">
      该行业岗位资料待补全：跑 <code>node scripts/gen-industry-catalog.mjs --api</code> 生成正式 catalog（一次请求覆盖 39 类）。
    </div>
  </div>

  <div class="ind-card" style="margin-top:10px">
    <h4>公司特殊能力 <span class="dim" style="font-weight:400">达到对应星级解锁，花费为 Job Points</span>
      <span style="flex:1"></span>
      <label style="display:flex;align-items:center;gap:5px;font-weight:400;font-size:11px">
        <input v-model="bilingual" type="checkbox"> 中英对照
      </label>
    </h4>
    <ShellTable v-if="specials.length" :shell="spShell" bare>
      <tr v-for="s in specials" :key="s.rating">
        <td class="num">{{ s.rating }}★</td>
        <td>{{ s.name }}</td>
        <td class="num dim">{{ s.passive ? '被动' : `${s.cost} 点` }}</td>
        <td class="desc">
          {{ s.effectCN || s.description }}
          <div v-if="bilingual && s.effectCN" class="dim" style="font-size:10.5px;opacity:.75">{{ s.description }}</div>
        </td>
      </tr>
    </ShellTable>
    <div v-else class="dim" style="font-size:11.5px">暂无特殊能力数据</div>
  </div>
</template>

<script setup lang="ts">
// 公司名录参考表（岗位 / 特殊能力）：静态表，走公共表格层（ShellTable bare + tableShell）
import { computed, ref } from 'vue';
import ShellTable from '../../components/ShellTable.vue';
import type { TableCol } from '../../lib/ui/tableShell';
import { tableShell } from '../../lib/ui/tableShell';
import type { IndustryType, StatTriple } from '../../lib/industry';

const props = defineProps<{ type: IndustryType | null }>();

const bilingual = ref(false);
const positions = computed(() => props.type?.positions ?? []);
const specials = computed(() => [...(props.type?.specials ?? [])].sort((a, b) => a.rating - b.rating));

const POS_COLS: TableCol[] = [
  { key: 'name', label: '岗位', w: 132, group: 'basic' },
  { key: 'req', label: 'M / I / E 需求', w: 148, group: 'eff', cls: 'num' },
  { key: 'gain', label: 'M / I / E 增益', w: 148, group: 'act', cls: 'num' },
  { key: 'ability', label: '特殊', w: 96, group: 'eff' },
  { key: 'desc', label: '说明', w: 380, group: 'basic' },
];
const SP_COLS: TableCol[] = [
  { key: 'rating', label: '星级', w: 68, group: 'basic', cls: 'num' },
  { key: 'name', label: '名称', w: 150, group: 'basic' },
  { key: 'cost', label: '花费', w: 88, group: 'eff', cls: 'num' },
  { key: 'effect', label: '效果', w: 420, group: 'act' },
];
const posShell = computed(() => tableShell(POS_COLS, { sortable: false }));
const spShell = computed(() => tableShell(SP_COLS, { sortable: false }));

function trio(t: StatTriple): string {
  return `${t.manual_labor.toLocaleString()} / ${t.intelligence.toLocaleString()} / ${t.endurance.toLocaleString()}`;
}
</script>
