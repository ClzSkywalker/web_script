<template>
  <div class="page nl-page">
    <div class="page-head">
      <div>
        <div class="nl-page-title">NPC Loot</div>
        <div class="nl-page-sub">组队掠夺 NPC 的排期、倒计时与参与指南 · 数据只读，不代操作</div>
      </div>
    </div>

    <div class="nl-statusbar" aria-live="polite">
      <span>{{ store.source === 'official' ? '官方状态截至' : '数据截至' }} <b class="nl-num">{{ dataTimeLocal }}</b>（TCT <span class="nl-num">{{ dataTimeUtc }}</span>）</span>
      <span class="nl-sep">·</span>
      <span v-if="store.source === 'official'" class="badge b-yellow">官方状态（降级）</span>
      <span v-else class="badge b-green">LZPT</span>
      <span class="nl-sep">·</span>
      <span class="nl-autopill">{{ autoText }}</span>
      <span class="nl-sep">·</span>
      <span>页面隐藏时暂停刷新</span>
      <span class="nl-sp"></span>
      <button class="btn btn-sm" type="button" :disabled="store.refreshing" @click="onRefresh">
        {{ store.refreshing ? '⟳ 同步中…' : '⟳ 刷新' }}
      </button>
    </div>

    <div v-if="view && store.stale" class="nl-banner warn">
      数据可能已过期：{{ staleText }}（最近一次成功更新于 {{ dataTimeLocal }}）
    </div>
    <div v-if="store.source === 'official'" class="nl-banner info">
      LZPT（Loot Rangers 排期数据）暂时不可用，已降级为官方 NPC 状态：可看住院 / 出院与官方等级文本，<b>没有</b>排期、顺序、血量与到 L4 的推算。
    </div>
    <div v-if="view && store.error && store.source !== 'official'" class="nl-banner warn" role="status">
      LZPT 刷新失败：{{ store.error }}<template v-if="store.failCount > 0">（已连续失败 {{ store.failCount }} 次，自动退避重试中）</template>
    </div>
    <div v-if="store.source === 'official' && store.officialErr" class="nl-banner warn" role="status">
      官方状态刷新异常：{{ store.officialErr }}
    </div>
    <div v-if="view && store.source !== 'official' && store.officialErr" class="nl-banner warn" role="status">
      官方状态降级失败：{{ store.officialErr }}
    </div>

    <template v-if="view">
      <ScheduleCard :view="view" />
      <ActionHint :hint="view.hint" />
      <NpcTable :view="view" />
    </template>
    <section v-else-if="!store.loading" class="card nl-errorcard">
      <div class="nl-error-t">暂时拿不到 NPC Loot 数据</div>
      <div class="nl-error-d">
        {{ store.error || 'LZPT 暂不可用；未配置官方 API key 时无法降级到官方状态。' }}
      </div>
      <div class="nl-error-d">
        LZPT 是 Loot Rangers 的社区第三方服务，可能临时不可用；页面会自动退避重试，并在可用时自动降级为官方 NPC 状态。
        <template v-if="store.officialErr">本次官方状态降级也失败：{{ store.officialErr }}</template>
      </div>
      <button class="btn" type="button" :disabled="store.refreshing" @click="onRefresh">
        {{ store.refreshing ? '⟳ 同步中…' : '重试' }}
      </button>
    </section>
    <section v-else class="card nl-skeleton" aria-busy="true">
      <div class="nl-skel-line w40"></div>
      <div class="nl-skel-line w70"></div>
      <div class="nl-skel-line"></div>
      <div class="nl-skel-line w40"></div>
    </section>

    <GuideAccordion />

    <div class="nl-foot">
      数据来源：排期 / 血量来自 Loot Rangers 的 LZPT 公开接口（社区维护，非官方承诺）；官方 API 仅作降级与状态校验。<br>
      本页只读展示与跳转，不自动加入战斗、不自动攻击、不操作游戏页面。
    </div>
  </div>
</template>

<script setup lang="ts">
// NPC Loot 页壳（#/npc-loot）：页头 + 状态条 + 横幅 + 排期卡 / 行动提示 / 排期表 + 指南
// 口径与交互：docs/npc-loot/需求文档.md §4；工程约定：docs/npc-loot/技术文档.md §5 / §6。
import { computed, onBeforeUnmount, onMounted } from 'vue';
import { useNpcLootStore } from '../lib/stores/npcLoot';
import { fmtLocalClockSecMs, fmtUtcClockSecMs, formatElapsed, NEAR_WINDOW_SEC, POLL_ATTACK_MS } from '../lib/npc-loot';
import ScheduleCard from './npc-loot/ScheduleCard.vue';
import ActionHint from './npc-loot/ActionHint.vue';
import NpcTable from './npc-loot/NpcTable.vue';
import GuideAccordion from './npc-loot/GuideAccordion.vue';

const store = useNpcLootStore();
const view = computed(() => store.view);

onMounted(() => { store.start(); });
onBeforeUnmount(() => { store.stop(); });

const dataTimeLocal = computed<string>(() => (store.dataAt > 0 ? fmtLocalClockSecMs(store.dataAt) : '—'));
const dataTimeUtc = computed<string>(() => (store.dataAt > 0 ? fmtUtcClockSecMs(store.dataAt) : '—'));

const autoText = computed<string>(() => {
  if (store.source === 'official') return '官方校验间隔 30 s';
  if (store.failCount > 0) return `失败重试 · 已连续 ${store.failCount} 次（退避 15 / 30 / 60 s）`;
  const v = view.value;
  if (v?.phase === 'attack') return `自动刷新 · ${POLL_ATTACK_MS / 1000} s`;
  if (v?.phase === 'scheduled' && v.clearRemainSec != null && v.clearRemainSec <= NEAR_WINDOW_SEC) return '自动刷新 · 10 s';
  return '自动刷新 · 30 s';
});

const staleText = computed<string>(() => formatElapsed(Math.max(0, (store.nowMs - store.dataAt) / 1000)));

function onRefresh(): void {
  void store.refreshManual();
}
</script>
