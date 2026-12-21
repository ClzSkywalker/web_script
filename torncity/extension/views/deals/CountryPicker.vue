<template>
  <div class="d-cfgcard cp-card">
    <h3><span class="badge cfgA">配置 A</span> 回收国家（官方回收口径 · 需求 D23）</h3>
    <div class="cp-chips">
      <button v-for="c in regions" :key="c.code" class="cp-chip" :class="{ on: isOn(c.name) }"
        :title="`${c.zh} · ${c.flightMinutes ? `单程 ${c.flightMinutes} 分钟` : '无需飞行'} · 约 ${countOf(c.name)} 件可回收`"
        @click="toggle(c.name)">
        <span class="f">{{ c.flag }}</span>
        <span class="n">{{ c.zh }}</span>
        <span class="c">{{ countOf(c.name) }}</span>
      </button>
    </div>
    <div class="cp-quick">
      <button class="btn" @click="apply(['Torn'])">仅主城</button>
      <button class="btn" @click="apply(['Torn', 'Hawaii'])">主城 + 夏威夷</button>
      <button class="btn" @click="apply(regions.map((r) => r.name))">全部 12 国</button>
      <button class="btn" @click="apply([])">清空（= 只认主城）</button>
    </div>
    <div class="d-cfgnote">
      只扫这些国家能回收的货；配置 A 的卖出基准取这些国家里的<b>最高回收价</b>（同价优先主城）。
      留空 = 不按国家筛选（沿用主城价）。配置 B（市场口径）不受影响。
      <br>⚠️ 取最高价 = 理想上限：真去卖要飞一趟（卡片会标飞行分钟），本模块不替你飞。
    </div>
  </div>
</template>

<script setup lang="ts">
// 回收国家选择器（需求 D23）：白名单同时决定配置 A 的「准入」与「基准取值范围」。
import { computed } from 'vue';
import { getCatalog, TORN_REGIONS } from '../../lib/catalog';
import { useDealsStore } from '../../lib/stores/deals';

const store = useDealsStore();
const regions = TORN_REGIONS;
const selected = computed<string[]>(() => store.settings.recoveryCountries ?? ['Torn']);

/** 每国可回收物品数（catalog 静态快照口径，仅作选择时的量级参考） */
const counts = computed<Record<string, number>>(() => {
  const out: Record<string, number> = {};
  for (const it of getCatalog()?.allItems() ?? []) {
    const seen = new Set<string>();
    for (const s of it.shops ?? []) {
      if (!s.country || s.sell == null || !(s.sell > 0) || seen.has(s.country)) continue;
      seen.add(s.country);
      out[s.country] = (out[s.country] ?? 0) + 1;
    }
  }
  return out;
});
const countOf = (name: string): number => counts.value[name] ?? 0;
const isOn = (name: string): boolean => selected.value.includes(name);

function apply(list: string[]): void {
  void store.updateSettings({ recoveryCountries: list });
}
function toggle(name: string): void {
  const cur = selected.value;
  const next = cur.includes(name) ? cur.filter((x) => x !== name) : [...cur, name];
  void store.updateSettings({ recoveryCountries: next });
}
</script>

<style scoped>
.cp-card { max-width: 760px; }
.cp-chips { display: flex; flex-wrap: wrap; gap: 6px; margin: 8px 0; }
.cp-chip {
  display: inline-flex; align-items: center; gap: 5px; cursor: pointer;
  border: 1px solid var(--c-border); background: transparent; color: var(--c-dim);
  border-radius: 999px; padding: 3px 10px; font-size: 12.5px; line-height: 1.4;
}
.cp-chip:hover { border-color: var(--c-blue); color: var(--c-text); }
.cp-chip.on { background: rgba(56, 189, 248, .14); border-color: var(--c-blue); color: var(--c-text); }
.cp-chip .c { color: var(--c-yellow); font-variant-numeric: tabular-nums; }
.cp-chip.on .c { color: var(--c-yellow); }
.cp-quick { display: flex; flex-wrap: wrap; gap: 6px; margin-bottom: 6px; }
</style>
