<template>
  <div class="dash-kpis">
    <!-- 飞花净利 + 飞行状态合并卡（2026-12-30 用户裁定：飞到某地区 + 还有多久的进度条并入此卡，
         账号状态卡只留落地时刻）。净利常驻主值（2026-12-30 二次裁定：收益与落地/剩余都要明显）；
         在飞时下方加徽标 + 进度条 + 落地/剩余微列。点击进扩展飞花页 -->
    <div class="dk a-green clk" title="打开扩展飞花页（飞行状态 · 净利明细）" role="link" tabindex="0" @click="router.push('/travel')" @keydown.enter="router.push('/travel')">
      <div class="hd"><span class="dot"></span>飞花净利<span class="meta" data-tip="D4：当日海外买入物品按当前市值估值 − 实付购买成本，收益归属购买当日；实际卖出价不参与；机票费不计入">净口径</span></div>
      <div class="v">${{ fmtShort(v.flyProfit) }}</div>
      <template v-if="fly">
        <div class="ov-badge-row"><span class="badge b-blue">飞行中 · {{ fly.destination || '—' }}</span></div>
        <div v-if="fly.pct != null" class="dash-bar ov-bar b-blue"><i :style="{ width: fly.pct + '%' }"></i></div>
        <div class="gym-mini ov-mini2">
          <div :title="`落地时刻 ${fly.arrivalClock}`"><span>落地</span><b>{{ fly.arrivalClock }}</b></div>
          <div :title="`剩余 ${fly.remainText}`"><span>还剩</span><b>{{ fly.remainText }}</b></div>
        </div>
      </template>
      <div class="sub">{{ v.trips }} 趟<span v-if="v.flyUnpricedQty"> · {{ v.flyUnpricedQty }} 件无价</span></div>
    </div>

    <!-- 消耗类：refill / bust / gym（原 crime 收入、吃药、nerve 消耗三卡 2026-12-30 并入状态栏 nerve 卡与药品 CD 卡） -->
    <div class="dk a-yellow clk" title="打开 Torn 点数商店（用 point 补能量 / 神经等）" role="link" tabindex="0" @click="onJump(TORN_URLS.points)" @keydown.enter="onJump(TORN_URLS.points)">
      <div class="hd"><span class="dot"></span>refill<span class="meta" data-tip="D17 裁定：Refill Energy / Refill Nerve 两种分别计数">E / N</span></div>
      <div class="gym-mini ov-mini2">
        <div><span>Energy</span><b>{{ v.refills.energy.count }}</b></div>
        <div><span>Nerve</span><b>{{ v.refills.nerve.count }}</b></div>
      </div>
    </div>

    <div class="dk a-blue clk" title="打开 Torn 监狱页（bust）" role="link" tabindex="0" @click="onJump(TORN_URLS.jail)" @keydown.enter="onJump(TORN_URLS.jail)">
      <div class="hd" data-tip="D17：当日 Bust success 日志条数（与 personalstats.busts 同口径，失败不计）；新鲜度 = 分钟级，账本覆盖到几点就统计到几点"><span class="dot"></span>bust</div>
      <div class="v">{{ v.busts }} 次</div>
    </div>

    <!-- gym 属性增量：复合卡（§7.3 微列数字用准主值字号）；与训练规划「实际锻炼记录」同口径。
         2026-12-30：微列加精确值 title（用户问「怎么刚好是 3m」——官方 *_increased 本就是原始属性点，
         真实日志样本单次 ~29 万，日增益以 m 计属正常量级）；四格改 2×2（二次裁定：四属性都练时
         大数值（+3.00m）在四列一排会挤压，两列两行每格有半卡宽度） -->
    <div class="dk a-gold clk" title="打开 Torn 锻炼页（gym）" role="link" tabindex="0" @click="onJump(TORN_URLS.gym)" @keydown.enter="onJump(TORN_URLS.gym)">
      <div class="hd" data-tip="gym 增量 = Torn 日 00:00 起当日 Gym train 官方日志 *_increased 原始值求和（属性点，非快照差）；高属性账号单次训练可达数十万点，日增益显示为 m 是正常量级；hover 微列看精确值；今日没练显示 +0"><span class="dot"></span>gym 属性增量</div>
      <div v-if="v.gym && !v.gymStale" class="gym-mini ov-mini2">
        <div v-for="c in gymCells" :key="c.k" :title="`${c.label} 精确值 ${c.exact}（官方 Gym train 日志原始值求和）`"><span>{{ c.label }}</span><b>{{ c.text }}</b></div>
      </div>
      <div v-else class="v v-dim">—</div>
      <div v-if="gymSub" class="sub">{{ gymSub }}</div>
    </div>
  </div>
</template>

<script setup lang="ts">
// 今日 KPI 区（2026-12-30 重构：7 卡 → 4 卡）。
// 跳转模型（用户裁定，推翻 2026-12-07「KPI 卡不放跳转入口」旧裁定）：卡片点击即跳转——
// 飞花卡进扩展飞花页（页内路由），其余经 openTorn 新标签开 Torn 官网页（红线评估=纯导航，见 jumpTargets.ts）。
// 合并：crime 收入 + nerve 消耗 → 状态栏「神经 · crime」卡；吃药 → 状态栏「药品 CD」卡；飞行状态 → 飞花净利卡。
// 复合卡（refill / gym）微列数字用准主值字号（18px），与单一主值卡同节奏（§7.3 复合卡节奏）。
import { computed } from 'vue';
import { useRouter } from 'vue-router';
import { fmtShort } from '../../lib/utils/format';
import type { LiveState } from '../../lib/stores/overview';
import type { OverviewLocal } from '../../lib/app/overview';
import { TORN_URLS, openTorn } from './jumpTargets';
import { travelStatus } from './travelStatus';

const props = defineProps<{ v: OverviewLocal; stale?: boolean; live: LiveState | null; tick: number }>();

const router = useRouter();

/** 在飞时返回飞行状态（目的地 / 进度 / 落地 / 剩余，与状态栏共享同一推导） */
const fly = computed(() => travelStatus(props.live, props.tick));

/** 卡片跳转（只导航，不代玩家操作） */
function onJump(url: string): void {
  openTorn(url);
}

const fmtDelta = (n: number): string => (n < 0 ? '—' : `+${fmtShort(n)}`);

/** gym 四微列：紧凑值 + 精确值（title 用）。官方 *_increased 是原始属性点（可带小数），精确值取整千分位 */
const gymCells = computed(() => {
  const g = props.v.gym;
  if (!g || props.v.gymStale) return [];
  const exact = (n: number): string => `+${Math.round(Math.max(0, n)).toLocaleString('en-US')}`;
  return [
    { k: 'strength', label: 'st', text: fmtDelta(g.stats.strength), exact: exact(g.stats.strength) },
    { k: 'defense', label: 'df', text: fmtDelta(g.stats.defense), exact: exact(g.stats.defense) },
    { k: 'speed', label: 'sp', text: fmtDelta(g.stats.speed), exact: exact(g.stats.speed) },
    { k: 'dexterity', label: 'dx', text: fmtDelta(g.stats.dexterity), exact: exact(g.stats.dexterity) },
  ];
});

// 2026-12-10 口径切换：日志通道给得出「今日练了多少」的确定值，无日志就是 +0；
// 只有日志尚未就绪时才提示，不再有“快照回退”这类异常文案。
const gymSub = computed(() => {
  if (!props.v.gym) return '当日锻炼日志未就绪';
  if (props.v.gymStale) return '数据异常，已置空';
  return '';
});
</script>
