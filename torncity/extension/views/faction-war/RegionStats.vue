<template>
  <div class="region-strip">
    <span class="dim" :title="STRIP_TIP">地区分布 · 共 {{ total }} 人</span>
    <button v-for="d in st.regionStats" :key="d.region ?? '?'" type="button" class="rchip"
      :class="{ zero: !d.summary.count, on: st.filters.region === regionKey(d.region) }"
      :title="chipTitle(d)" @click="toggle(d.region)">
      {{ regionName(d.region) }}<b>{{ d.summary.count }}</b>
    </button>
  </div>
</template>

<script setup lang="ts">
// 地区分布统计条 = 地区筛选的单选开关（v0.16.6 起代替过滤条的「地区」下拉）：每个目的地一枚「地区名 + 人数」
// （已在 / 正飞往 / 在当地医院 = 同一地区）。点一枚 = 只看该地区，再点一次 = 取消（看全部），点另一枚 = 切换。
// 数据来自 store.regionStats（与表格同一套筛选，但不吃「地区」筛选本身）——选中某地后人数仍是全局分布，
// 才看得出「别处还有多少人」；12 个目的地固定全列，0 人的变暗——位置稳定，不随 3s 自动刷新的人数变化跳动
// （照样能点：盯着一个还没人的地区，有人到了表格里就会出现）。
import { computed } from 'vue';
import { useFactionWarStore } from '../../lib/stores/factionWar';
import { regionKey, regionName, regionSummaryText, type Region, type RegionSummary } from '../../lib/faction-war';

const st = useFactionWarStore();

const STRIP_TIP = '点击地区 = 只看该地区的成员（单选；再点一次取消 = 看全部）。\n人数是其它筛选条件下的全局分布，不随所选地区变化。\n已在某地、正飞往该地、在该地医院住院的成员算同一地区。';

const total = computed(() => st.regionStats.reduce((n, d) => n + d.summary.count, 0));

function chipTitle(d: { region: Region | null; summary: RegionSummary }): string {
  return `${regionName(d.region)}：${d.summary.count} 人 · ${regionSummaryText(d.summary)}\n点击只看该地区的成员（再点一次取消）`;
}

/** 单选开关：点没选中的 = 选它；点已选中的 = 取消（看全部） */
function toggle(region: Region | null) {
  const key = regionKey(region);
  st.filters.region = st.filters.region === key ? null : key;
}
</script>
