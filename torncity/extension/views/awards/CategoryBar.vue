<template>
  <div class="aw-catbar">
    <button
      v-for="c in cats" :key="c.cat"
      :class="{ active: st.cat === c.cat }"
      @click="st.setCat(c.cat)"
    >{{ c.catZh }}<span class="c">{{ c.unlocked }}/{{ c.total }}</span></button>
  </div>
</template>

<script setup lang="ts">
// 类别按钮条（需求 D8）：一级导航「点按钮切换视图」——「全部」纵向展示所有类别区块，
// 具体类别只渲染该区块；按钮自带 已解锁/总数 计数。不是筛选下拉。
// 类别清单用展示类别（目录枚举，store.displayCats），「全部」固定首位——原实现漏了该按钮，
// 点进具体类别后回不去（2026-12-07 修复）。
import { computed } from 'vue';
import { catZh } from '../../lib/awards';
import { useAwardsStore } from '../../lib/stores/awards';

const st = useAwardsStore();

const counters = computed(() => {
  const m = new Map<string, { total: number; unlocked: number }>();
  for (const v of st.views) {
    const c = m.get(v.cat) ?? { total: 0, unlocked: 0 };
    c.total++;
    if (v.state === 'unlocked') c.unlocked++;
    m.set(v.cat, c);
  }
  return m;
});

const cats = computed(() => {
  const m = counters.value;
  const list = [{ cat: 'all', catZh: '全部', total: st.views.length, unlocked: st.views.reduce((n, v) => n + (v.state === 'unlocked' ? 1 : 0), 0) }];
  for (const cat of st.displayCats) {
    list.push({ cat, catZh: catZh(st.kind, cat), total: m.get(cat)?.total ?? 0, unlocked: m.get(cat)?.unlocked ?? 0 });
  }
  return list;
});
</script>
