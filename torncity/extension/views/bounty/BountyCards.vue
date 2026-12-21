<template>
  <!-- 移动档卡片列表（规范 §6 记录型 → 卡片列表；双 DOM 与桌面表格 .b-table-desk 断点切换，零 JS 测量）。
       一屏约 3 张：R1 身份+赏金 / R2 状态+倒计时+位置 / R3 战力·FF·到期 / R4 事由+挂单 / R5 操作 + 明细。
       展开区（点「明细」或卡片空白处，同帮派战点卡展开）承担桌面 title 悬停信息在触屏上的找回：
       逐条悬赏明细 + 总池子 + 状态官方原文 + 出院/解除精确时刻；BS/FF/状态徽标另带 data-tip（TapTip）。 -->
  <div class="b-mcards">
    <article
      v-for="r in rows"
      :key="r.b.targetId"
      class="b-mcard"
      :class="{ open: expanded.has(r.b.targetId) }"
      @click="onCardClick(r, $event)"
    >
      <div class="b-mc-r1">
        <a class="b-target" :href="profileUrl(r.b.targetId)" target="_blank" rel="noopener" title="打开资料页">{{ r.b.targetName || ('#' + r.b.targetId) }}</a>
        <span class="b-xid">#{{ r.b.targetId }} · Lv{{ r.b.targetLevel }}</span>
        <span v-if="r.bounties.length > 1" class="b-multi" :title="`同一目标合并了 ${r.bounties.length} 条悬赏（赏金 = 最高单条 reward；份数 = 各条 quantity 合计），展开明细看每条`">{{ r.bounties.length }} 条</span>
        <span class="b-mc-reward" :title="rewardTitle(r)">{{ shortMoney(r.maxReward) }}</span>
        <span class="b-mc-qty" :title="r.bounties.length > 1 ? `合计份数（${r.bounties.map((x) => x.quantity).join(' + ')}）` : '份数'">×{{ r.totalQuantity }}</span>
      </div>

      <div class="b-mc-r2">
        <template v-if="r.st">
          <span class="badge" :class="stateClass(r.st.state)" :data-tip="stateTip(r.st)" :title="stateTip(r.st)">{{ stateLabel(r.st.state) }}</span>
          <span
            v-if="r.remain != null"
            class="b-cd"
            :class="{ hit: r.remain <= 180 }"
            :data-tip="dischargeTip(r.st) || undefined"
            :title="dischargeTip(r.st) || undefined"
          >{{ fmtRemain(r.remain) }}</span>
          <span v-if="locText(r.st)" class="b-loc" :data-tip="locTip(r.st)" :title="locTip(r.st)">{{ locText(r.st) }}</span>
        </template>
        <span v-else class="dim small">未核验</span>
      </div>

      <div class="b-mc-r3">
        <span class="b-mc-kv" :data-tip="bsTitle(r.ff)" :title="bsTitle(r.ff)"><i>战力</i><b>{{ bsText(r.ff) }}</b></span>
        <span class="b-mc-kv" :data-tip="ffTitle(r.ff)" :title="ffTitle(r.ff)"><i>FF</i><b>{{ ffText(r.ff) }}</b></span>
        <span class="b-mc-kv"><i>到期</i><b>{{ fmtUntil(r.earliestUntil) }}</b></span>
      </div>

      <div class="b-mc-r4">
        <span class="b-mc-reason">{{ r.reasonText || '—' }}</span>
        <span class="b-mc-lister">{{ r.listerText || '—' }}</span>
      </div>

      <div v-if="expanded.has(r.b.targetId)" class="b-mc-detail">
        <div class="b-mc-dt-h">
          {{ r.bounties.length > 1 ? `${r.bounties.length} 条悬赏明细` : '悬赏明细' }} · 最高单条 {{ fullMoney(r.maxReward) }} · 总池子 {{ fullMoney(r.poolReward) }}
        </div>
        <div v-for="(b, i) in r.bounties" :key="i" class="b-mc-dt-line">{{ bountyDetailLine(b) }}</div>
        <div v-if="r.st" class="b-mc-dt-line dim">状态原文：{{ stateTip(r.st) }}</div>
        <div v-if="r.st && dischargeTip(r.st)" class="b-mc-dt-line dim">{{ dischargeTip(r.st) }}</div>
      </div>

      <div class="b-mc-r5">
        <button
          type="button"
          class="b-mc-btn"
          :class="{ pri: !r.st }"
          :disabled="statusLoading"
          title="立即重新核验该玩家状态（1 次 profile 请求）"
          @click.stop="emit('refresh', r.b.targetId)"
        >刷新</button>
        <a class="b-mc-atk" :href="attackUrl(r.b.targetId)" target="_blank" rel="noopener" title="打开攻击页（你自己决定是否出手，本工具不代为攻击）">攻击</a>
        <button type="button" class="b-mc-toggle" @click.stop="toggle(r.b.targetId)">
          明细 <span class="b-mc-caret">▾</span>
        </button>
      </div>
    </article>
  </div>
</template>

<script setup lang="ts">
// 悬赏看板 · 移动档卡片（≤719px；规范 §6 记录型 → 卡片列表）。数据与桌面表格同源（BountyView 的 pageRows）。
import { ref, watch } from 'vue';
import type { MergedBountyRow } from '../../lib/bounty';
import {
  attackUrl, bountyDetailLine, bsText, bsTitle, dischargeTip, ffText, ffTitle, fmtRemain, fmtUntil,
  fullMoney, locText, locTip, profileUrl, rewardTitle, shortMoney, stateClass, stateLabel, stateTip,
} from './display';

const props = defineProps<{ rows: MergedBountyRow[]; statusLoading: boolean }>();
const emit = defineEmits<{ refresh: [targetId: number] }>();

/** 展开明细的 targetId 集合：自动刷新/排序后同目标保持展开，换页/过滤掉的目标自动清掉 */
const expanded = ref<Set<number>>(new Set());
watch(() => props.rows.map((r) => r.b.targetId), (ids) => {
  if (!expanded.value.size) return;
  const keep = new Set(ids);
  const next = new Set([...expanded.value].filter((id) => keep.has(id)));
  if (next.size !== expanded.value.size) expanded.value = next;
});

function toggle(id: number) {
  const next = new Set(expanded.value);
  if (next.has(id)) next.delete(id); else next.add(id);
  expanded.value = next;
}

/** 整卡可点（帮派战点卡展开同款）；链接 / 按钮 / 带 data-tip 的元素不触发展开 */
function onCardClick(r: MergedBountyRow, e: MouseEvent) {
  if ((e.target as HTMLElement).closest('a,button,[data-tip]')) return;
  toggle(r.b.targetId);
}
</script>
