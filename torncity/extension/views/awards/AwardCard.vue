<template>
  <div class="aw-card" :class="{ locked: v.state === 'noprog' }" @click="emit('open', v)">
    <div v-if="v.state === 'unlocked'" class="aw-check">✓</div>
    <span v-if="v.state === 'noprog'" class="aw-np-badge">无进度</span>
    <div class="meta">
      <div class="name" :title="v.nameZh">{{ v.nameZh }}</div>
      <div v-if="v.nameSource !== 'en'" class="name-en">{{ v.nameEn }}</div>
    </div>
    <span class="aw-rar" :class="`r${v.rarityLv}`">{{ v.rarityZh }}</span>
    <div class="desc">{{ v.descZh }}</div>
    <div v-if="v.descSource !== 'en'" class="desc-en">{{ v.descEn }}</div>

    <div v-if="v.state === 'unlocked'" class="got">
      ✓ {{ fmtClock(v.ts) }}<span class="when">· {{ ago(v.ts) }}</span>
    </div>
    <template v-else-if="v.state === 'inprog' && v.prog">
      <template v-if="v.settled">
        <div class="pnum"><b>100% · 待官方结算</b></div>
        <div class="track"><i class="hot" style="width:100%"></i></div>
      </template>
      <template v-else>
        <div class="pnum">
          <span>{{ fmtInt(v.prog.current) }} / {{ fmtInt(v.prog.target) }}</span>
          <b>{{ v.pct }}%</b>
        </div>
        <div class="track"><i :class="{ hot: (v.pct ?? 0) >= 80 }" :style="`width:${v.pct}%`"></i></div>
      </template>
    </template>
    <div v-else class="noprog">{{ NO_PROGRESS_CARD }}</div>
  </div>
</template>

<script setup lang="ts">
// 奖项卡片（v0.16.17：去掉图标区，纯文字；中英双文、中文为主）：
// 中文名主标题（词典缺失时英文顶替）+ 英文名小字（中英不同才显示，避免重复行）+
// 稀有度徽标 + 条件中文 2 行 + 条件英文小字 + 进度条/✓日期/无进度标记。
import { NO_PROGRESS_CARD } from '../../lib/awards';
import type { AwardView } from '../../lib/awards';
import { ago, fmtClock, fmtInt } from '../../lib/utils/format';

defineProps<{ v: AwardView }>();
const emit = defineEmits<{ open: [v: AwardView] }>();
</script>
