<template>
  <div class="aw-page" :data-state="st.dataState">
    <div class="page-head">
      <h1>荣誉奖项</h1>
      <span class="route dim">#/awards</span>
      <span v-if="st.lastFullAt" class="route dim">· 进度更新于 {{ fmtClockAuto(st.lastFullAt) }}</span>
    </div>

    <div v-if="st.dictFailed" class="page-section"><div class="banner warn">翻译词典加载失败，全部奖项以英文原文展示（其余功能不受影响）。</div></div>
    <div v-if="st.rosterFailed" class="page-section"><div class="banner warn">已解锁清单获取失败，汇总/切换按钮计数可能不完整——点「刷新进度」或稍后重进页面可重试。</div></div>
    <div v-if="st.catalogError" class="page-section">
      <div class="card" style="text-align:center;padding:2rem 1rem">
        <div style="margin-bottom:8px">奖项目录加载失败：{{ st.catalogError }}</div>
        <div class="dim" style="font-size:12px;margin-bottom:12px">
          目录随扩展打包（构建期快照）——此错误属构建产物缺失，运行时不会请求 API 兜底。
          请运行 scripts/gen-awards-catalog.mjs 生成后重新构建。
        </div>
        <button class="btn" @click="retryCatalog">重试加载</button>
      </div>
    </div>

    <template v-else-if="st.catalog">
      <div class="page-section"><SummaryBar /></div>
      <div class="page-section page-primary">
        <AwardsToolbar />

        <!-- 空态（需求 §8.2）：目录为空 / 筛选无结果 -->
        <div v-if="!st.views.length" class="card dim" style="text-align:center;padding:2.5rem 1rem">
          奖项目录为空——运行 scripts/gen-awards-catalog.mjs 生成目录快照后重新构建。
        </div>
        <div v-else-if="!st.blocks.length" class="card dim aw-empty">
          <div class="big">没有匹配的奖项</div>
          <div>
            试试搜索英文名，或
            <button class="btn" style="margin-left:8px" @click="st.clearFilters()">清空筛选</button>
          </div>
        </div>

        <!-- 类别区块（「全部」= 纵向全部；单类别 = 一块） -->
        <template v-else>
          <div v-for="b in st.blocks" :key="b.cat" class="aw-cat">
            <div class="aw-cat-head">
              <span class="name">{{ b.catZh }}</span>
              <span class="en">{{ b.cat }}</span>
              <span class="ratio">已解锁 <b>{{ b.unlocked }}</b>/{{ b.total }}</span>
              <div class="mini-track"><i :style="`width:${b.total ? Math.round(b.unlocked / b.total * 100) : 0}%`"></i></div>
              <span v-if="b.total && b.unlocked === b.total" class="full">全解锁 ✓</span>
            </div>

            <template v-if="st.sortMode === 'rarity'">
              <div class="aw-grp-head"><span class="cnt">全部（稀有度排序）· <b>{{ countOf(b) }}</b> 项</span></div>
              <div class="aw-grid">
                <AwardCard v-for="v in firstItems(b)" :key="v.id" :v="v" @open="detail = $event" />
              </div>
            </template>
            <template v-else>
              <template v-for="g in b.groups" :key="g.state">
                <div class="aw-grp-head" :class="g.state">
                  <span class="cnt">{{ STATE_ZH[g.state] }} · <b>{{ g.items.length }}</b> 项</span>
                  <span class="cnt">已解锁 <b>{{ b.unlocked }}</b>/{{ b.total }}</span>
                </div>
                <div class="aw-grid">
                  <AwardCard v-for="v in g.items" :key="v.id" :v="v" @open="detail = $event" />
                </div>
              </template>
              <div v-if="!b.groups.length" class="dim" style="padding:6px 0;font-size:12px">
                该类别下没有匹配当前筛选的奖项
              </div>
            </template>
          </div>
        </template>
      </div>
      <AwardModal :v="detail" @close="detail = null" />
    </template>

    <div v-else class="page-section card" style="text-align:center;padding:2.5rem 1rem">正在加载奖项目录…</div>
  </div>
</template>

<script setup lang="ts">
// 荣誉奖项页（#/awards，需求 §7）：三段骨架 + 汇总条 + 工具条 + 类别按钮条 + 卡片网格。
// 根节点 data-state（idle/loading/partial/done/error）供实机核对选择（员工页先例）。
import { onMounted, ref } from 'vue';
import { STATE_ZH } from '../lib/awards';
import type { AwardView, CategoryBlock } from '../lib/awards';
import { useAwardsStore } from '../lib/stores/awards';
import { fmtClockAuto } from '../lib/utils/format';
import AwardCard from './awards/AwardCard.vue';
import AwardModal from './awards/AwardModal.vue';
import AwardsToolbar from './awards/AwardsToolbar.vue';
import SummaryBar from './awards/SummaryBar.vue';

const st = useAwardsStore();
const detail = ref<AwardView | null>(null);
onMounted(() => void st.init());

function retryCatalog() {
  st.catalogError = null;
  void st.init();
}

const countOf = (b: CategoryBlock) => b.groups.reduce((n, g) => n + g.items.length, 0);
const firstItems = (b: CategoryBlock) => b.groups[0]?.items ?? [];
</script>
