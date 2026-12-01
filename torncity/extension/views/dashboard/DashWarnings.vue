<template>
  <!-- 预警面板（需求 §3.4，v1 = 训练/库存/Debuff 三卡；星级预测 v1 不做——决策 D2/D3） -->
  <div class="dash-card" title="当前可用训练次数；每日按公司星级发放新次数，上限 20 次/天（F2 实测核对）">
    <div class="hd"><span class="dot" style="background:var(--c-accent)"></span>可用训练频次</div>
    <div style="font-size:20px;font-weight:800;color:#fff;line-height:1.2">
      {{ trains.current ?? '—' }}<span class="dim" style="font-size:12px;font-weight:400"> 次</span>
    </div>
    <div class="dim" style="font-size:12px;margin:4px 0 10px;font-variant-numeric:tabular-nums">
      明日预测 {{ trains.forecast ?? '—' }} / {{ trains.maxDaily }} 次
    </div>
    <span class="badge" :class="badgeCls">
      <template v-if="trains.current == null">无数据</template>
      <template v-else>{{ trains.over ? '⚠ 即将超限' : '✓ 次数安全' }}</template>
    </span>
  </div>

  <div class="dash-card" :title="`库存预警（复用经营数据快照）· 仓库总容量 ${stock.storageSpace ? fmtInt(stock.storageSpace) : '未知'}`">
    <div class="hd">
      <span class="dot" style="background:#fbbf24"></span>库存预警
      <span class="meta">容量 {{ stock.storageSpace ? fmtInt(stock.storageSpace) : '未知' }}</span>
    </div>
    <div v-if="!stock.items.length" class="dash-empty">
      <div class="ico">▦</div>
      <div>暂无经营数据记录</div>
      <div style="font-size:11px;line-height:1.7">
        在经营数据页采集或导入冰蛙历史后，本卡自动显示库存快照。
      </div>
    </div>
    <template v-else>
      <div class="dash-list">
        <template v-if="stock.warnCount > 0">
          <div v-for="it in warnItems" :key="it.name" class="dash-row">
            <div class="nm" :title="`${it.name} · ${it.reason}`">
              <b style="color:#fff">{{ it.name }}</b>
              <div class="c-red" style="font-size:11px">{{ it.reason }}</div>
            </div>
            <div class="num c-red">{{ fmtInt(it.inStock) }}<span class="dim" style="font-weight:400">/{{ it.target != null ? fmtInt(it.target) : '—' }}</span></div>
            <div style="font-size:11px" :class="daysCls(it.daysLeft)">{{ daysText(it.daysLeft) }}</div>
          </div>
        </template>
        <template v-else>
          <div v-for="it in stock.items" :key="it.name" class="dash-row">
            <div class="nm" :title="`${it.name} · 销量占比 ${it.sharePct.toFixed(0)}%`"><b style="color:#fff">{{ it.name }}</b></div>
            <div style="font-size:11px" :class="daysCls(it.daysLeft)">{{ daysText(it.daysLeft) }}</div>
          </div>
        </template>
      </div>
      <div class="foot" v-if="stockKind === 'aggregate'">
        ⚠ 汇总快照（{{ stockDate ?? '—' }}）：冰蛙行无逐商品明细与在途信息，单产品公司精确、多产品公司仅总量参考
      </div>
      <div class="foot" v-else>数据截至 {{ stockDate ?? '—' }} · 有预警仅列异常项，无预警列全部商品</div>
    </template>
  </div>

  <div class="dash-card" title="药瘾+未活跃+性别不符合计 ≤ −5 的员工（阈值固定 5，决策 D7）；处理动作在员工管理页">
    <div class="hd"><span class="dot" style="background:var(--c-purple)"></span>员工 Debuff 监控</div>
    <div style="margin-bottom:8px">
      <span class="dim" style="font-size:12px">Debuff 员工 </span>
      <b :class="debuff.length ? 'c-red' : 'c-green'" style="font-size:16px">{{ debuff.length }}</b>
      <span class="dim" style="font-size:12px"> 人</span>
    </div>
    <div class="dash-list">
      <div v-if="!debuff.length" class="dash-empty">
        <div class="ico c-green">✓</div>
        <div>效能良好，无严重 Debuff</div>
      </div>
      <div v-for="e in debuff" :key="e.id" class="dash-row">
        <div class="nm" :title="e.details">
          <b style="color:#fff">{{ e.name }}</b>
          <span class="dim" style="font-size:11px"> {{ e.details }}</span>
        </div>
        <div class="num c-red">{{ e.total }}</div>
      </div>
    </div>
    <div v-if="debuff.length" class="foot">处理动作在员工管理页（训练/调岗/开除）</div>
  </div>
</template>

<script setup lang="ts">
import { computed } from 'vue';
import { fmtInt } from '../../lib/utils/format';
import type { DashboardView } from '../../lib/app/dashboard';

const props = defineProps<{ trains: DashboardView['trains']; stock: DashboardView['stock']; stockDate: string | null; stockKind: 'raw' | 'aggregate' | 'none'; debuff: DashboardView['debuff'] }>();

const badgeCls = computed(() =>
  props.trains.current == null ? 'b-gray' : props.trains.over ? 'b-red' : 'b-green');
const warnItems = computed(() => props.stock.items.filter((i) => i.level !== 'none'));

function daysText(v: number | null): string {
  return v == null ? '—' : `${v.toFixed(1)} 天`;
}
function daysCls(v: number | null): string {
  if (v == null) return 'dim';
  return v < 1 ? 'c-red' : v < 3 ? 'c-yellow' : 'c-green';
}
</script>
