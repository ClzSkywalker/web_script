<template>
  <div class="card aw-summary" :class="{ 'is-folded': folded }" @click="folded = !folded">
    <div class="panel-title">
      <span class="aw-caret">{{ folded ? '▸' : '▾' }}</span> 汇总
      <span v-if="folded" class="dim aw-fold-line">
        总完成度 {{ s.pctTotal }}% · 最近解锁 {{ s.recent ? s.recent.nameZh : '—' }}
      </span>
    </div>
    <div v-show="!folded" class="aw-sum-row">
      <div class="aw-kpi">
        <div class="num">{{ s.pctTotal }}%</div>
        <div class="lbl">总完成度</div>
      </div>
      <div class="aw-kpi green">
        <div class="num">{{ s.honorGot }}<small>/{{ s.honorAll }}</small></div>
        <div class="lbl">荣誉</div>
      </div>
      <div class="aw-kpi blue">
        <div class="num">{{ s.medalGot }}<small>/{{ s.medalAll }}</small></div>
        <div class="lbl">奖章</div>
      </div>
      <div v-if="s.recent" class="aw-recent">
        <div>最近解锁：{{ s.recent.nameZh }}</div>
        <div class="t">{{ fmtClock(s.recent.ts) }} · {{ ago(s.recent.ts) }}</div>
      </div>
    </div>
  </div>
</template>

<script setup lang="ts">
// 汇总条（精简版，需求 D8）：总完成度 + 荣誉/奖章计数 + 最近解锁一行；可折叠（.card.is-folded 模式）。
import { computed, ref } from 'vue';
import { ago, fmtClock } from '../../lib/utils/format';
import { useAwardsStore } from '../../lib/stores/awards';

const st = useAwardsStore();
const folded = ref(false);
// 响应性关键：必须经 computed 读——`const s = st.summary` 会把解包后的值捕获成快照
// （组件在 v-else-if="st.catalog" 内创建时 roster 尚未返回，数字永远停在 0/532、0/375）
const s = computed(() => st.summary);
</script>
