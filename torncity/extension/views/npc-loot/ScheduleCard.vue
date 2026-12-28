<template>
  <section class="nl-sched" :class="cardClass" aria-live="polite">
    <div class="nl-sched-main">
      <template v-if="view.phase === 'scheduled'">
        <div class="nl-sched-eyebrow">
          下一场组队开打 <span class="badge" :class="badge.cls">{{ badge.text }}</span>
        </div>
        <div class="nl-sched-big">
          <span class="nl-rlabel">剩余</span>{{ formatBlockCountdown(view.clearRemainSec ?? 0) }}
        </div>
        <div class="nl-sched-sub">
          开打时间 <b>{{ fmtLocalTime(view.clearAt ?? 0) }}</b>（TCT {{ fmtUtcTime(view.clearAt ?? 0) }}）· 来源 Loot Rangers 排期；开打后约 5 分钟窗口
        </div>
        <div v-if="warnText" class="nl-sched-warn">⚠ {{ warnText }}</div>
      </template>

      <template v-else-if="view.phase === 'attack'">
        <div class="nl-sched-eyebrow"><span class="nl-dot-live"></span>正在开打 · 5 分钟窗口</div>
        <div class="nl-sched-big live">
          进行中
          <span v-if="liveTargetName" class="badge b-red">可能正在打：{{ liveTargetName }}</span>
        </div>
        <div class="nl-sched-sub">
          本轮按顺序逐只击杀（order）；血量在掉的那只通常就是当前目标（<b>仅供参考</b>）。想参加请自己打开攻击页并加入。
        </div>
      </template>

      <template v-else-if="view.phase === 'paused'">
        <div class="nl-sched-eyebrow">下一场组队开打 <span class="badge b-gray">暂停</span></div>
        <div class="nl-sched-big muted">暂停中</div>
        <div class="nl-sched-sub">原因：<b>{{ view.reason ?? '未知' }}</b> · Loot Rangers 排期暂停；恢复后页面会自动显示下一场。</div>
        <div class="nl-sched-sub">（Loot Rangers 原话：Attacking will resume after {{ view.reason ?? '…' }}）</div>
      </template>

      <template v-else-if="view.phase === 'idle'">
        <div class="nl-sched-eyebrow">下一场组队开打 <span class="badge b-gray">未排期</span></div>
        <div class="nl-sched-big muted">未排期</div>
        <div class="nl-sched-sub">
          Loot Rangers 尚未公布下一场（LZPT <code>time.clear = 0</code>：每场结束到下一场发布前常为未排期）；页面会自动刷新，公布后显示精确倒计时。
        </div>
        <div v-if="view.nextRoutine" class="nl-sched-next">
          下一场惯例场次（估算）：<b>{{ view.nextRoutine.localLabel }}</b>（TCT {{ view.nextRoutine.tct }}）· 约 {{ formatCountdown(view.nextRoutine.remainSec) }} 后
          <span class="nl-sched-next-note">社区惯例估算，非官方排期；实际以 Loot Rangers 公告为准</span>
        </div>
        <div class="nl-sched-sub">社区惯例约每天 4 场（TCT = UTC，比北京时间慢 8 小时；右侧为你当前展示时区）：</div>
        <div class="nl-sched-times">
          <span v-for="s in view.routineSlots ?? []" :key="s.tct" class="nl-tchip">{{ s.tct }} TCT → {{ s.localLabel }}</span>
        </div>
        <div v-if="idleSummary" class="nl-sched-sub" style="margin-top:6px">{{ idleSummary }}</div>
      </template>

      <template v-else>
        <div class="nl-sched-eyebrow">下一场组队开打 <span class="badge b-yellow">降级态</span></div>
        <div class="nl-sched-big sm">排期不可用</div>
        <div class="nl-sched-sub">
          LZPT 暂时不可用，排期 / 顺序 / 血量暂缺；已降级为官方 NPC 状态，页面会定期重试 LZPT。
        </div>
      </template>
    </div>

    <div class="nl-sched-side">
      <template v-if="view.phase === 'fallback'">
        <div class="nl-side-t">降级态可见</div>
        <div class="nl-sched-sub">住院状态与预计出院倒计时 · 官方 <code>Loot level</code> 文本 · 资料 / 攻击页跳转</div>
        <div class="nl-side-note">不会伪造排期、顺序或血量；LZPT 恢复后自动切回完整视图。</div>
      </template>
      <template v-else>
        <div class="nl-side-t">{{ orderTitle }}</div>
        <div class="nl-order-chips">
          <span v-for="c in view.orderChips" :key="c.id" class="nl-ochip" :class="'is-' + c.tone">
            <i></i>{{ c.name }}<em>{{ c.label }}</em>
          </span>
        </div>
        <div class="nl-side-note">{{ sideNote }}</div>
      </template>
    </div>
  </section>
</template>

<script setup lang="ts">
// 排期卡（技术文档 §6.2）：四态 + 降级态；纯展示，无请求 / 无操作，数据全来自 view。
import { computed } from 'vue';
import {
  formatBlockCountdown, formatCountdown, fmtLocalTime, fmtUtcTime,
  type NpcLootView,
} from '../../lib/npc-loot';

const props = defineProps<{ view: NpcLootView }>();

const cardClass = computed<string>(() => {
  const v = props.view;
  switch (v.phase) {
    case 'scheduled': {
      const remain = v.clearRemainSec ?? 0;
      if (remain <= 300) return 'nl-sched--urgent';
      if (remain <= 600) return 'nl-sched--sched';
      return 'nl-sched--calm';
    }
    case 'attack': return 'nl-sched--attack';
    case 'paused': return 'nl-sched--paused';
    case 'fallback': return 'nl-sched--fallback';
    default: return 'nl-sched--idle';
  }
});

const badge = computed<{ cls: string; text: string }>(() => {
  const remain = props.view.clearRemainSec ?? 0;
  if (remain <= 180) return { cls: 'b-red', text: '入队窗口' };
  if (remain <= 300) return { cls: 'nl-b-orange', text: '就位窗口' };
  if (remain <= 600) return { cls: 'b-yellow', text: '准备阶段' };
  return { cls: 'b-blue', text: '已排期' };
});

const warnText = computed<string>(() => {
  const ws = props.view.clearAtLevelWarnings;
  if (!ws.length) return '';
  const parts = ws.map((w) => (w.kind === 'hospital' ? `${w.name} 仍在住院` : `${w.name} 预计仅 L${w.level ?? 1}`));
  return `按当前出院时间推算，开打时 ${parts.join('、')}（未到 IV）`;
});

const liveTargetName = computed<string>(() => {
  const id = props.view.liveTargetId;
  if (id == null) return '';
  return props.view.rows.find((r) => r.id === id)?.name ?? '';
});

const idleSummary = computed<string>(() => {
  const near = props.view.nearestL4;
  if (!near) return '';
  const parts: string[] = [];
  if (near.atL4.length) parts.push(`已达 L4：${near.atL4.join('、')}`);
  if (near.nextUp) parts.push(`最近到 L4：${near.nextUp.name} 还剩 ${formatCountdown(near.nextUp.remainSec)}`);
  return parts.join('；');
});

const orderTitle = computed<string>(() => {
  switch (props.view.phase) {
    case 'scheduled': return '本轮顺序（order）';
    case 'attack': return '本轮顺序（order）';
    case 'idle': return '参考顺序（order）';
    case 'paused': return '当前顺序（order）';
    default: return '本轮顺序（order）';
  }
});

const sideNote = computed<string>(() => {
  const v = props.view;
  if (v.phase === 'attack') return '先让队友丢 temp、看干扰值（Distraction）上来再出手；被打死 / 逃跑 / 僵持不影响中奖资格。';
  if (v.phase === 'idle') return '排期公布前，可作为了解「一般先打谁」的参考；本轮实际参战以 next 为准。';
  if (v.phase === 'paused') return '暂停原因来自 LZPT time.reason；非活动期间该字段常为空。';
  return '“去打”只打开游戏页，由你自己点加入 / 出手；本页不代操作。';
});
</script>
