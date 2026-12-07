<template>
  <AppModal :open="!!v" width="560px" @close="emit('close')">
    <div v-if="v" class="aw-modal">
      <button class="aw-m-close" @click="emit('close')">✕</button>
      <div class="m-head">
        <div class="m-meta">
          <div class="m-title">
            {{ v.nameZh }}<template v-if="v.nameSource !== 'en'">（{{ v.nameEn }}）</template>
          </div>
          <div class="m-sub">{{ v.kind === 'honor' ? '荣誉' : '奖章' }} · {{ catZh(v.kind, v.cat) }}</div>
          <div class="m-badges">
            <span class="aw-rar" :class="`r${v.rarityLv}`">{{ v.rarityZh }}</span>
            <span v-if="v.crimesV" class="m-chip">犯罪口径：Crimes {{ v.crimesV.toUpperCase() }}</span>
          </div>
        </div>
      </div>

      <hr>
      <div class="sec-t">达成条件</div>
      <div class="desc-zh">{{ v.descZh }}</div>
      <div class="desc-en">{{ v.descEn }}</div>

      <hr>
      <template v-if="v.state === 'unlocked'">
        <div class="m-state">状态：<b class="ok">已解锁</b> · {{ fmtClock(v.ts) }} {{ fmtTime(v.ts) }}</div>
      </template>
      <template v-else-if="v.state === 'inprog' && v.prog">
        <div v-if="v.settled" class="m-state">状态：<b class="warn">100% · 待官方结算</b>（官方偶发结算延迟）</div>
        <template v-else>
          <div class="m-state">
            状态：<b class="run">解锁中</b> ·
            {{ fmtInt(v.prog.current) }} / {{ fmtInt(v.prog.target) }}（{{ v.pct }}%）
          </div>
          <div class="track"><i :style="`width:${v.pct}%`"></i></div>
        </template>
      </template>
      <template v-else>
        <div class="m-state">
          状态：<b class="dim">未解锁 · 无进度</b>
          <div class="circ">{{ noProgressDetail(v.kind) }}</div>
        </div>
      </template>

      <div v-if="v.circ" class="circ">
        全服已有 <b>{{ fmtInt(v.circ) }}</b> 人解锁（约 {{ circPct(v.circ) }}%，基数按常量约 7 万估算<template v-if="v.kind === 'honor' && v.equipped"> · 当前佩戴 {{ fmtInt(v.equipped) }} 人</template>）
      </div>
    </div>
  </AppModal>
</template>

<script setup lang="ts">
// 详情弹窗（需求 §7.5）：中英文始终并排（翻译校对窗口）+ 类型/类别/稀有度徽标行 +
// 状态/进度 + circulation 解读（D6 基数常量）+ crimes_version；底部不设任何游戏内操作入口。
import AppModal from '../../components/AppModal.vue';
import { catZh, circPct, noProgressDetail } from '../../lib/awards';
import type { AwardView } from '../../lib/awards';
import { fmtClock, fmtInt, fmtTime } from '../../lib/utils/format';

defineProps<{ v: AwardView | null }>();
const emit = defineEmits<{ close: [] }>();
</script>
