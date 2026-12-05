<template>
  <div class="region-strip">
    <span class="dim" :title="STRIP_TIP">地区分布 · 共 {{ total }} 人</span>
    <span v-for="d in st.regionStats" :key="d.region ?? '?'" class="rchip"
      :class="{ zero: !d.summary.count, on: d.region != null && st.filters.region === d.region }"
      :title="chipTitle(d)">
      {{ regionName(d.region) }}<b>{{ d.summary.count }}</b>
    </span>
  </div>
</template>

<script setup lang="ts">
// 地区分布统计条：每个目的地一枚「地区名 + 人数」（已在 / 正飞往 / 在当地医院 = 同一地区）。
// 数据来自 store.regionStats（与表格同一套筛选，但不吃「地区」筛选本身）；12 个目的地固定全列，
// 0 人的变暗——位置稳定，不随 3s 自动刷新的人数变化跳动。
import { computed } from 'vue';
import { useFactionWarStore } from '../../lib/stores/factionWar';
import { regionName, regionSummaryText, type Region, type RegionSummary } from '../../lib/faction-war';

const st = useFactionWarStore();

const STRIP_TIP = '统计口径：与表格相同的筛选结果，但不含「地区」筛选本身（选了某地区后这里仍是全局分布）。\n已在某地、正飞往该地、在该地医院住院的成员算同一地区。';

const total = computed(() => st.regionStats.reduce((n, d) => n + d.summary.count, 0));

function chipTitle(d: { region: Region | null; summary: RegionSummary }): string {
  return `${regionName(d.region)}：${d.summary.count} 人 · ${regionSummaryText(d.summary)}\n${STRIP_TIP}`;
}
</script>
