<template>
  <div class="d-cfgcard">
    <h3><span class="badge" :class="profileId === 'A' ? 'cfgA' : 'cfgB'">配置 {{ profileId }}</span>
      {{ profileId === 'A' ? '官方回收门槛' : '市场门槛' }}（满足任一即命中）</h3>
    <div class="d-cfgrow">细分基准：
      <template v-if="profileId === 'A'"><b style="color:var(--c-yellow)">NPC 回收价</b><span class="u">（内置官方物品表 sellPrice，{{ sellCount }} 件可回收）</span></template>
      <select v-else :value="p.subBase" @change="onSubBase">
        <option value="market_price">市场价 MRKT</option>
        <option value="bazaar_average">Bazaar 均价 AVG</option>
      </select>
    </div>
    <div class="d-cfgrow">展示门槛：+$
      <input type="number" :value="p.showAmt" @change="onNum('showAmt', $event)"> 或 +
      <input type="number" :value="p.showPct" @change="onNum('showPct', $event)"><span class="u">%</span>
    </div>
    <div class="d-cfgrow">通知门槛：+$
      <input type="number" :value="p.notifyAmt" @change="onNum('notifyAmt', $event)"> 或 +
      <input type="number" :value="p.notifyPct" @change="onNum('notifyPct', $event)"><span class="u">%</span>
    </div>
    <div class="d-cfgrow" style="color:var(--c-yellow)">最低收益额：≥ $
      <input type="number" :value="p.minProfit" @change="onNum('minProfit', $event)">
      <span class="u">（必须满足）利润低于该值一律不算机会——防小商品卡着百分比门槛刷屏；只配利润门槛：把上面展示两栏清零即可</span>
    </div>
    <div class="d-cfgrow">数量门槛：≥
      <input type="number" :value="p.qtyMin" @change="onNum('qtyMin', $event)"><span class="u">件（0 = 关；按卖家合计数量，不可堆叠物品一件一条也照此合计）</span>
    </div>
    <div class="d-cfgnote">门槛按「全买该卖家该物品」的合计判定：总利润 = 基准价 × 合计数量 − Σ(挂单价 × 数量)，点位 = 总利润 ÷ (基准价 × 合计数量)。基准为参考价、不保证成交；改动即时重筛下方内容（D20）。展示门槛两栏都为 0 = 只按最低收益额筛；通知两栏都为 0 = 不弹通知只入列表；展示两栏与最低收益额全 0 = 该配置不展示任何物品。</div>
  </div>
</template>

<script setup lang="ts">
// 配置 A/B 门槛卡片（页内过滤配置条与监控配置弹窗共用；改动即时生效并落库）
import { computed } from 'vue';
import { getCatalog } from '../../lib/catalog';
import { useDealsStore } from '../../lib/stores/deals';
import { PROFILE_DEFAULTS, type ProfileId } from '../../lib/deals';

const props = defineProps<{ profileId: ProfileId }>();
const store = useDealsStore();
const p = computed(() => store.settings.profiles?.[props.profileId] ?? PROFILE_DEFAULTS[props.profileId]);
const sellCount = computed(() => getCatalog()?.allItems().filter((i) => i.sellPrice != null).length ?? 0);

function onNum(key: 'showAmt' | 'showPct' | 'notifyAmt' | 'notifyPct' | 'minProfit' | 'qtyMin', ev: Event): void {
  const v = Math.max(0, Number((ev.target as HTMLInputElement).value) || 0);
  void store.updateProfile(props.profileId, { [key]: v });
}
function onSubBase(ev: Event): void {
  void store.updateProfile('B', { subBase: (ev.target as HTMLSelectElement).value as 'market_price' | 'bazaar_average' });
}
</script>
