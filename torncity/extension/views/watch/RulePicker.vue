<template>
  <div class="w-rulepick">
    <div v-for="dim in DIMS" :key="dim" class="w-rulepick-row">
      <span class="k">{{ DIM_LABEL[dim] }}</span>
      <span class="chips">
        <label
          v-for="v in DIM_VALUES[dim]"
          :key="v.value"
          class="w-chip"
          :class="{ on: isOn(dim, v.value) }"
        >
          <input type="checkbox" :checked="isOn(dim, v.value)" @change="toggle(dim, v.value, $event)">
          {{ v.label }}
        </label>
      </span>
    </div>
  </div>
</template>

<script setup lang="ts">
// 规则选择器：每个维度勾「要盯的状态值」（v0.7.27 规则=状态条件，不再有事件开关）
import { DIM_LABEL, DIM_VALUES, cloneRules, type Dim, type WatchRules } from '../../lib/watch';

const props = defineProps<{ rules: WatchRules; onChange?: (r: WatchRules) => void }>();
const DIMS: Dim[] = ['bounty', 'state', 'loc', 'online', 'bazaar'];

function isOn(dim: Dim, value: string): boolean {
  return !!(props.rules[dim] as Record<string, boolean>)[value];
}

function toggle(dim: Dim, value: string, ev: Event) {
  const next = cloneRules(props.rules);
  (next[dim] as Record<string, boolean>)[value] = (ev.target as HTMLInputElement).checked;
  props.onChange?.(next);
}
</script>
