<template>
  <div>
    <div class="gw-head">
      <div>
        <h1>普照助手</h1>
        <p class="gw-sub">本地任务清单 · 仅存在这台浏览器，不上传、不同步</p>
      </div>
      <button class="btn" :class="{ 'btn-pri': !active }" @click="newOpen = true">+ 新建任务</button>
    </div>

    <div v-if="st.error" class="banner error gw-banner">
      <span>{{ st.error }}</span>
      <button class="btn" @click="void st.load()">重试</button>
    </div>

    <section v-if="active && activeSt && activeAmount" class="gw-hero">
      <div class="gw-hero-top">
        <div class="gw-title">
          <span class="badge" :class="taskStatusInfo(active).cls">{{ taskStatusInfo(active).text }}</span>
          <span class="badge gw-b-outline">{{ active.form === 'cash' ? '现金' : '物品' }}</span>
          <h2>{{ active.name }}</h2>
          <span v-if="active.note" class="gw-note-inline">{{ active.note }}</span>
        </div>
        <div class="gw-hero-date">开始于 {{ active.startedAt ? fmtClockAuto(active.startedAt) : '—' }}</div>
      </div>
      <div class="gw-hero-mid">
        <div class="gw-hero-stats">
          <div><span>已发</span><b class="c-green">{{ activeSt.sent }}</b></div>
          <div><span>待发</span><b class="c-blue">{{ activeSt.pending }}</b></div>
          <div><span>跳过</span><b class="dim">{{ activeSt.skipped }}</b></div>
          <div><span>失败</span><b class="c-red">{{ activeSt.failed }}</b></div>
        </div>
        <div class="gw-hero-amt">已发 <b>{{ activeAmount.done }}</b> <span class="dim">/</span> 计划 {{ activeAmount.plan }}</div>
      </div>
      <div class="gw-progress" title="进度 = 已处理（已发 + 跳过 + 失败）/ 总数"><i :style="{ width: activePct + '%' }"></i></div>
      <div class="gw-hero-foot">
        <div class="gw-hero-hint">
          <template v-if="activeCur">
            当前目标 <b>{{ activeCur.name || '#' + activeCur.uid }} #{{ activeCur.uid }}</b> · {{ entryRewardText(active, activeCur) }}
            <span v-if="activeSt.confirm" class="c-yellow">　另有 {{ activeSt.confirm }} 条待确认，需到日志核对</span>
          </template>
          <template v-else>所有待发目标已处理，可结束任务</template>
        </div>
        <div class="gw-hero-acts">
          <button class="btn btn-pri" :disabled="!EXEC_READY" :title="execTitle" @click="void openTargetPage(active)">打开目标页</button>
          <button class="btn" @click="void openDetail(active.id)">查看明细</button>
          <button class="btn btn-danger" @click="ending = active">结束任务</button>
        </div>
      </div>
    </section>

    <div class="gw-filter">
      <div class="gw-seg" role="tablist" aria-label="筛选任务">
        <button type="button" role="tab" :aria-selected="filter === 'all'" :class="{ on: filter === 'all' }" @click="filter = 'all'">全部 <i>{{ st.tasks.length }}</i></button>
        <button type="button" role="tab" :aria-selected="filter === 'draft'" :class="{ on: filter === 'draft' }" @click="filter = 'draft'">草稿 <i>{{ draftCount }}</i></button>
        <button type="button" role="tab" :aria-selected="filter === 'finished'" :class="{ on: filter === 'finished' }" @click="filter = 'finished'">已结束 <i>{{ finishedCount }}</i></button>
      </div>
      <input v-model="query" class="in gw-search" type="search" placeholder="搜索任务名" aria-label="搜索任务名">
    </div>

    <div v-if="!st.loaded && st.loading" class="gw-empty-list">读取中…</div>
    <div v-else-if="!others.length" class="gw-empty-list">
      <template v-if="!st.tasks.length">
        <h3>还没有发放任务</h3>
        <p>点右上角「新建任务」创建第一个。任务只存本机，不发请求、不上传。</p>
        <p class="dim">配好「发给谁 · 每人多少 · 留言是什么」；发放时在 Torn 档案页 / 物品页用浮窗逐条引导，确认键由你点。</p>
      </template>
      <template v-else>没有匹配的任务。</template>
    </div>
    <template v-else>
      <article v-for="t in others" :key="t.id" class="gw-task" @click="void openDetail(t.id)">
        <div class="gw-task-main">
          <div class="gw-task-line">
            <span class="badge" :class="taskStatusInfo(t).cls">{{ taskStatusInfo(t).text }}</span>
            <span class="badge gw-b-outline">{{ t.form === 'cash' ? '现金' : '物品' }}</span>
            <h3>{{ t.name }}</h3>
            <span v-if="t.note" class="gw-note-inline">{{ t.note }}</span>
          </div>
          <div class="gw-task-sub">{{ summaryOf(t) }}</div>
        </div>
        <span class="gw-task-date">{{ dateOf(t) }}</span>
        <div class="gw-task-acts">
          <button class="btn" @click.stop="void openDetail(t.id)">打开</button>
          <button class="btn" :disabled="st.saving" @click.stop="void onCopy(t.id)">复制</button>
          <button class="btn btn-danger" @click.stop="pendingDelete = t">删除</button>
        </div>
      </article>
    </template>

    <GwNewTaskModal :open="newOpen" @close="newOpen = false" @created="onCreated" />
    <GwConfirm
      :open="!!pendingDelete" title="删除任务" :text="deleteText" ok-text="删除" danger
      @ok="void doDelete()" @cancel="pendingDelete = null"
    />
    <GwConfirm
      :open="!!ending" title="结束任务" :text="endText" ok-text="结束任务" danger
      @ok="void doEnd()" @cancel="ending = null"
    />
  </div>
</template>

<script setup lang="ts">
// 普照助手 · 任务列表页（需求 §4.2）：进行中卡置顶 + 筛选 / 搜索 + 任务卡；新建 / 复制 / 删除 / 结束任务
import { computed, ref, watch } from 'vue';
import { useRouter } from 'vue-router';
import GwConfirm from './GwConfirm.vue';
import GwNewTaskModal from './GwNewTaskModal.vue';
import { useGiveawayStore } from '../../lib/stores/giveaway';
import { fmtClockAuto, fmtMoney } from '../../lib/utils/format';
import {
  GIVEAWAY_EXEC_READY, amountSummary, entryRewardText, taskStats, taskStatusInfo, type GiveawayTask,
} from '../../lib/giveaway';
import { openTargetPage } from './giveawayActions';

const IS_PWA = import.meta.env.MODE === 'pwa';
const EXEC_READY = GIVEAWAY_EXEC_READY && !IS_PWA;
const execTitle = IS_PWA
  ? '发放需在浏览器扩展里执行（PWA 没有内容脚本）'
  : '执行端（Torn 页面浮窗 / 预填）暂未开放';
const st = useGiveawayStore();
const router = useRouter();

const newOpen = ref(false);
const filter = ref<'all' | 'draft' | 'finished'>('all');
const query = ref('');
const pendingDelete = ref<GiveawayTask | null>(null);
const ending = ref<GiveawayTask | null>(null);

const active = computed(() => st.activeTask);
const activeSt = computed(() => (active.value ? taskStats(active.value) : null));
const activeAmount = computed(() => (active.value && activeSt.value ? amountSummary(active.value, activeSt.value) : null));
const activePct = computed(() => {
  const s = activeSt.value;
  return s && s.total ? Math.round((s.processed / s.total) * 100) : 0;
});
const activeCur = computed(() => {
  const t = active.value;
  if (!t) return null;
  return t.entries.find((e) => e.status === 'pending' && !e.confirmAt) ?? t.entries.find((e) => e.status === 'pending') ?? null;
});
// 进行中任务的待发条目若缺昵称（旧数据 / 粘贴尚未解析完），进页时后台补一次；结果落 name 快照
watch(() => active.value?.id ?? '', (id) => {
  if (id) void st.fillNames(id).catch(() => undefined);
}, { immediate: true });

const draftCount = computed(() => st.tasks.filter((t) => t.status === 'draft').length);
const finishedCount = computed(() => st.tasks.filter((t) => t.status === 'finished').length);
const others = computed<GiveawayTask[]>(() => {
  const q = query.value.trim().toLowerCase();
  return st.tasks
    .filter((t) => t.id !== active.value?.id)
    .filter((t) => filter.value === 'all' || t.status === filter.value)
    .filter((t) => !q || t.name.toLowerCase().includes(q))
    .slice()
    .sort((a, b) => (b.updatedAt || b.createdAt) - (a.updatedAt || a.createdAt));
});

function summaryOf(t: GiveawayTask): string {
  const s = taskStats(t);
  const amt = amountSummary(t, s);
  const base = t.form === 'cash'
    ? `${s.total} 人 · 默认 ${fmtMoney(t.defaultMoney)}`
    : `${s.total} 人 · 默认 ${t.defaultItemName || '物品'} × ${t.defaultQty ?? 0}`;
  const msg = t.defaultMessage ? ` · 留言「${t.defaultMessage}」` : '';
  const tail = t.status === 'finished'
    ? (s.pending > 0 ? ` · 已发 ${amt.done}，还有 ${s.pending} 条未发` : ` · 已发 ${amt.done}`)
    : '';
  return `${base}${msg}${tail}`;
}
function dateOf(t: GiveawayTask): string {
  return t.status === 'finished' && t.finishedAt ? fmtClockAuto(t.finishedAt) : `创建 ${fmtClockAuto(t.createdAt)}`;
}

const deleteText = computed(() => (pendingDelete.value
  ? `删除「${pendingDelete.value.name}」及其 ${pendingDelete.value.entries.length} 条目标记录，无法恢复。`
  : ''));
const endText = computed(() => {
  const t = ending.value;
  if (!t) return '';
  const n = taskStats(t).pending;
  return n > 0
    ? `还有 ${n} 条待发。结束后它们保持「未发」，之后可在详情页「重新开始」。`
    : '所有目标都已处理，任务将直接完成。';
});

async function openDetail(id: string): Promise<void> {
  await router.push(`/giveaway/${id}`);
}
async function onCopy(id: string): Promise<void> {
  const nid = await st.copyTask(id);
  if (nid) await router.push(`/giveaway/${nid}`);
}
async function onCreated(id: string): Promise<void> {
  newOpen.value = false;
  await router.push(`/giveaway/${id}`);
}
async function doDelete(): Promise<void> {
  const t = pendingDelete.value;
  pendingDelete.value = null;
  if (t) await st.deleteTask(t.id);
}
async function doEnd(): Promise<void> {
  const t = ending.value;
  ending.value = null;
  if (t) await st.endTask(t.id);
}
</script>
