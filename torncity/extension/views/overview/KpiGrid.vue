<template>
  <div class="dash-kpis">
    <!-- 收益类 -->
    <div class="dk a-green">
      <div class="hd"><span class="dot"></span>飞花净利<span class="meta" data-tip="D4：当日海外买入物品按当前市值估值 − 实付购买成本，收益归属购买当日；实际卖出价不参与；机票费不计入">净口径</span></div>
      <div class="v">${{ fmtShort(v.flyProfit) }}</div>
      <div class="sub">{{ v.trips }} 趟<span v-if="v.flyUnpricedQty"> · {{ v.flyUnpricedQty }} 件无价</span></div>
    </div>

    <div class="dk a-pink">
      <div class="hd"><span class="dot"></span>crime 收入<span class="meta" data-tip="D14：现金收益 + 犯罪掉落物品按公共查价估值（max 回收价/官方估值）">含物折</span></div>
      <div class="v">${{ fmtShort(v.crime.total) }}</div>
      <div class="sub">
        −{{ v.crime.nerve }} nerve
      </div>
    </div>

    <!-- 消耗类 -->
    <div class="dk a-purple">
      <div class="hd"><span class="dot"></span>吃药</div>
      <div class="v">{{ v.drugs.total }} 个</div>
      <div class="sub">xan {{ v.drugs.xan }} · ext {{ v.drugs.ext }}</div>
    </div>

    <div class="dk a-yellow">
      <div class="hd"><span class="dot"></span>refill<span class="meta" data-tip="D17 裁定：Refill Energy / Refill Nerve 两种分别计数">E / N</span></div>
      <div class="gym-mini ov-mini2">
        <div><span>Energy</span><b>{{ v.refills.energy.count }}</b></div>
        <div><span>Nerve</span><b>{{ v.refills.nerve.count }}</b></div>
      </div>
    </div>

    <div class="dk a-blue">
      <div class="hd" data-tip="D17：当日 Bust success 日志条数（与 personalstats.busts 同口径，失败不计）；新鲜度 = 分钟级，账本覆盖到几点就统计到几点"><span class="dot"></span>bust</div>
      <div class="v">{{ v.busts }} 次</div>
      <div class="sub">当日计数 · 账本截至 {{ coveredClock }}<span v-if="stale" class="c-red"> · ⚠ 账本可能断档</span></div>
    </div>

    <div class="dk a-teal">
      <div class="hd" data-tip="D16 F2 实测口径：官方在每条耗 nerve 的日志上直接标值（犯罪主结果 2~8/次、bust 3/次），逐条求和即精确消耗；攻击不耗 nerve（耗能量）"><span class="dot"></span>nerve 消耗<span class="meta">今日总耗</span></div>
      <div class="v">{{ v.nerve.total }}</div>
      <div class="sub">crime {{ v.nerve.crime }} · bust {{ v.nerve.bust }}</div>
    </div>

    <!-- gym 属性增量：复合卡（§7.3 微列数字用准主值字号）；无日志可数，唯一保留的快照差值通道 -->
    <div class="dk a-gold">
      <div class="hd" data-tip="gym 增量 = 今日快照 − 昨日快照（唯一保留的快照差值场景：gym 无日志可数，新鲜度滞后至下次快照采集）；四维出现回退 = 采集异常，显示「—」"><span class="dot"></span>gym 属性增量</div>
      <div v-if="v.gym && !v.gymStale" class="gym-mini">
        <div><span>st</span><b>{{ fmtDelta(v.gym.stats.strength) }}</b></div>
        <div><span>df</span><b>{{ fmtDelta(v.gym.stats.defense) }}</b></div>
        <div><span>sp</span><b>{{ fmtDelta(v.gym.stats.speed) }}</b></div>
        <div><span>dx</span><b>{{ fmtDelta(v.gym.stats.dexterity) }}</b></div>
      </div>
      <div v-else class="v v-dim">—</div>
      <div v-if="gymSub" class="sub">{{ gymSub }}</div>
    </div>
  </div>
</template>

<script setup lang="ts">
// 今日 KPI 区（8 卡 → energy 消耗卡待 D6/F2 #4 结论后决定去留，当前 7 卡）：
// 复合卡（refill / gym）微列数字用准主值字号（18px），与单一主值卡同节奏（§7.3 复合卡节奏）。
// 2026-12-07 用户裁定：KPI 卡区**不放任何跳转入口**，也不标「在飞暂停」类提示——
// 账号状态卡（D10）已显示飞行中，数据停更属常识，三张卡各说一遍是噪音。
import { computed } from 'vue';
import { fmtShort, fmtClock } from '../../lib/utils/format';
import type { OverviewLocal } from '../../lib/app/overview';

const props = defineProps<{ v: OverviewLocal; stale?: boolean }>();

/** 账本覆盖时刻（新鲜度副标，D17 日志通道共用） */
const coveredClock = computed(() => {
  const ts = props.v.income.coveredAt;
  // coveredAt 是 Unix **秒**，fmtClock 按秒收；此前多乘 1000 会显示成 5 万年后的月日
  return ts ? fmtClock(ts) : '—';
});

const fmtDelta = (n: number): string => (n < 0 ? '—' : `+${fmtShort(n)}`);

// 2026-12-07 用户裁定：常态的「截至今日 HH:mm 采集」不展示（时间戳属于采集细节，不是业务数据）。
// 只保留真正需要用户知道的两类异常——没采集到、采集到但四维回退被置空。
const gymSub = computed(() => {
  if (!props.v.gym) return '今日快照未采集（次日自动）';
  if (props.v.gymStale) return '采集异常（四维出现回退），已置空';
  return '';
});
</script>
