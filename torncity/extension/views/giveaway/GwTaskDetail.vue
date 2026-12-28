<template>
  <div v-if="!task" class="gw-missing">
    <button class="gw-back" @click="void goList()">← 返回普照助手</button>
    <p v-if="!st.loaded" class="dim">读取中…</p>
    <div v-else class="gw-empty-list">
      <h3>任务不存在</h3>
      <p>它可能已被删除。</p>
    </div>
  </div>
  <div v-else>
    <button class="gw-back" @click="void goList()">← 返回普照助手</button>

    <div class="gw-head">
      <div>
        <div class="gw-title">
          <h1>{{ task.name }}</h1>
          <span class="badge" :class="statusInfo.cls">{{ statusInfo.text }}</span>
          <span class="badge gw-b-outline">{{ task.form === 'cash' ? '现金' : '物品' }}</span>
        </div>
        <p class="gw-sub">{{ subline }}</p>
      </div>
      <div class="gw-head-acts">
        <template v-if="task.status === 'draft'">
          <button class="btn btn-pri" :disabled="!canStart" :title="startTitle" @click="void onStart()">开始发放</button>
          <button class="btn" :disabled="st.saving" @click="void onCopy()">复制任务</button>
          <button class="btn btn-danger" @click="askDeleteTask">删除任务</button>
        </template>
        <template v-else-if="task.status === 'active'">
          <button class="btn btn-danger" @click="endConfirm = true">结束任务</button>
          <button class="btn" :disabled="st.saving" @click="void onCopy()">复制任务</button>
        </template>
        <template v-else>
          <button v-if="stats.pending > 0" class="btn btn-pri" :disabled="!EXEC_READY" :title="EXEC_READY ? '' : execTitle" @click="onRestart()">重新开始</button>
          <button class="btn" :disabled="st.saving" @click="void onCopy()">复制任务</button>
          <button class="btn btn-danger" @click="askDeleteTask">删除任务</button>
        </template>
      </div>
    </div>

    <section class="gw-summary">
      <div class="gw-sum-row">
        <div class="gw-sum-stats">
          <div><span>已发</span><b class="c-green">{{ stats.sent }}</b></div>
          <div>
            <span>待发</span>
            <b class="c-blue">{{ stats.pending }}<small v-if="stats.confirm" class="dim"> 含待确认 {{ stats.confirm }}</small></b>
          </div>
          <div><span>跳过</span><b class="dim">{{ stats.skipped }}</b></div>
          <div><span>失败</span><b :class="stats.failed ? 'c-red' : 'dim'">{{ stats.failed }}</b></div>
        </div>
        <div class="gw-sum-right">已发 <b>{{ amount.done }}</b> <span class="dim">/</span> 计划 {{ amount.plan }}</div>
      </div>
      <div class="gw-progress" title="进度 = 已处理（已发 + 跳过 + 失败）/ 总数"><i :style="{ width: pct + '%' }"></i></div>
      <div class="gw-sum-foot">
        <span>进度 {{ stats.processed }} / {{ stats.total }}（{{ pct }}%）· 已处理 = 已发 + 跳过 + 失败</span>
        <span v-if="stats.confirm" class="c-yellow">{{ stats.confirm }} 条待确认：先到 Torn 日志核对</span>
      </div>
    </section>

    <template v-if="task.status === 'draft'">
      <div v-if="blockers.length" class="banner error gw-banner">
        <div class="gw-banner-body">
          <b>还不能开始</b>
          <ul class="gw-issues">
            <li v-for="(b, i) in blockers" :key="i">{{ b.text }}</li>
          </ul>
          <div class="gw-banner-sub">{{ execNote }}</div>
        </div>
      </div>
      <div v-else class="banner gw-banner gw-good">
        <div class="gw-banner-body">
          <b>可以开始</b>
          <span>{{ precheckSummary }}</span>
          <div class="gw-banner-sub">{{ execNote }}</div>
        </div>
      </div>
      <div v-if="!blockers.length && (resourceHints.length > 0 || resourceNoKey)" class="banner gw-banner gw-warn">
        <div class="gw-banner-body">
          <b>预检提示（不阻断）</b>
          <ul v-if="resourceHints.length" class="gw-issues">
            <li v-for="(h, i) in resourceHints" :key="i">{{ h.text }}</li>
          </ul>
          <div v-if="resourceNoKey" class="gw-banner-sub">未配置 API key：余额 / 库存预检暂不可用（不影响开始发放）。</div>
        </div>
      </div>
    </template>
    <div v-else-if="task.status === 'active'" class="banner info gw-banner">
      <div class="gw-banner-body">
        <b>发放进行中</b>
        <span>{{ task.form === 'cash' ? '到目标档案页点 Send Money，右上角浮窗会接着填；确认键由你点。' : '到物品页点该物品的 Send，右上角浮窗会接着填；确认键由你点。' }}</span>
        <div class="gw-banner-sub">{{ activeTargetText }}</div>
      </div>
      <button class="btn" :disabled="!EXEC_READY" :title="EXEC_READY ? '' : execTitle" @click="void openTargetPage(task)">打开目标页</button>
    </div>
    <div v-else-if="stats.pending > 0" class="banner gw-banner gw-warn">
      <div class="gw-banner-body">
        <b>已结束</b>
        <span>还有 {{ stats.pending }} 条未发；可点「重新开始」继续（需没有其它进行中任务），或在条目里把单条「重置为待发」。</span>
      </div>
    </div>
    <div v-else class="banner gw-banner gw-good">
      <div class="gw-banner-body">
        <b>已完成</b>
        <span>全部 {{ stats.total }} 条已处理：已发 {{ stats.sent }} · 跳过 {{ stats.skipped }} · 失败 {{ stats.failed }}。</span>
      </div>
    </div>

    <section class="card gw-settings">
      <div class="gw-card-head">
        <h2>任务设置</h2>
        <span class="dim gw-card-hint">{{ readonly ? '已结束，只读；要再用请「复制任务」' : '默认值只用于新增目标；改完点「保存」' }}</span>
      </div>
      <div class="gw-grid2">
        <label class="gw-field"><span>名称</span><input v-model="form.name" class="in" :disabled="readonly" maxlength="40" aria-label="任务名称"></label>
        <label class="gw-field"><span>备注</span><input v-model="form.note" class="in" :disabled="readonly" maxlength="100" placeholder="可选" aria-label="备注"></label>
        <label v-if="task.form === 'cash'" class="gw-field">
          <span>默认奖励（每人金额）</span>
          <div class="gw-money"><i>$</i><input v-model="form.money" class="in" :disabled="readonly" inputmode="numeric" autocomplete="off" aria-label="默认金额"></div>
        </label>
        <div v-else class="gw-field">
          <span>默认奖励（每人物品）</span>
          <div class="gw-row2 gw-row2-top">
            <GwItemPicker v-model="form.itemId" :disabled="readonly" />
            <input v-model="form.qty" class="in gw-num" :disabled="readonly" inputmode="numeric" autocomplete="off" placeholder="数量" title="默认数量" aria-label="默认数量">
          </div>
        </div>
        <label class="gw-field"><span>默认留言</span><input v-model="form.message" class="in" :disabled="readonly" placeholder="可空" aria-label="默认留言"></label>
      </div>
      <div class="gw-toggle-row">
        <div class="gw-toggle-info">
          <b>自动预填发送弹窗{{ form.autoFill ? '' : '（已关闭：只引导 + 复制）' }}</b>
          <span class="gw-hint">开启：你点开 Torn 发送弹窗后自动填入金额 / 数量、UID、留言，确认键仍由你点。关闭：只显示内容与点击复制，由你自己填。</span>
          <span class="gw-risk">属辅助填写游戏内交互，自担风险（安全基线 SD-4）；预填失败会自动降级为复制引导。</span>
        </div>
        <button
          type="button" class="gw-switch" :class="{ on: form.autoFill }" :disabled="readonly"
          role="switch" :aria-checked="form.autoFill" aria-label="自动预填发送弹窗" @click="form.autoFill = !form.autoFill"
        ><i></i></button>
      </div>
      <div v-if="formError" class="gw-form-err">{{ formError }}</div>
      <div v-if="!readonly" class="gw-settings-foot">
        <span class="gw-note">形式（{{ task.form === 'cash' ? '现金' : '物品' }}）创建后不可改</span>
        <button class="btn" :disabled="!canApplyDefault || st.saving" :title="canApplyDefault ? '' : '没有待发目标'" @click="applyConfirm = true">应用到全部待发</button>
        <button class="btn btn-pri" :disabled="!dirty || st.saving" @click="void saveSettings()">{{ st.saving ? '保存中…' : '保存' }}</button>
      </div>
    </section>

    <section class="gw-targets">
      <div class="gw-targets-head">
        <h2>目标（{{ stats.total }}）</h2>
        <button v-if="!readonly" class="btn" @click="addOpen = true">+ 添加目标</button>
      </div>
      <div v-if="!task.entries.length" class="gw-empty-targets">
        <h3>还没有目标</h3>
        <p>
          四种添加方式：<b>批量粘贴</b> · <b>单个 ID</b> · <b>公司成员</b> · <b>帮派成员</b>。<br>
          奖励 / 留言省略用任务默认值；{{ task.form === 'cash' ? '现金示例：2345678, 1000000, 12 月工资' : '物品示例：2345678, 2, 活动奖品' }}
        </p>
        <button v-if="!readonly" class="btn btn-pri" @click="addOpen = true">+ 添加目标</button>
      </div>
      <template v-else>
        <GwTargetsTable :task="task" :entries="pagedEntries" class="gw-desk-only" @open="openEntry" />
        <div class="gw-cards">
          <div v-for="e in pagedEntries" :key="e.id" class="gw-tcard">
            <div class="gw-tcard-top">
              <span class="badge" :class="entryStatusInfo(e).cls">{{ entryStatusInfo(e).text }}</span>
              <button :class="entryActionInfo(task, e).cls" @click="openEntry(e.id)">{{ entryActionInfo(task, e).label }}</button>
            </div>
            <div class="gw-tcard-mid">
              <span class="gw-tcard-who">
                <span v-if="e.name" class="gw-tcard-name">{{ e.name }}</span>
                <button type="button" class="gw-uid" title="点击复制 UID" @click.stop="void copyUid(e.uid)">#{{ e.uid }}</button>
              </span>
              <span class="gw-tcard-reward">
                <span v-if="entryChangedFromDefault(task, e)" class="gw-tag-changed">改</span>{{ entryRewardText(task, e) }}
              </span>
            </div>
            <div v-if="e.message" class="gw-tcard-msg" :data-tip="e.message" :title="e.message">{{ e.message }}</div>
            <div v-if="e.settledAt" class="gw-tcard-foot">{{ fmtClockAuto(e.settledAt) }}</div>
          </div>
        </div>
        <div class="gw-table-foot">
          <span>共 {{ stats.total }} 条 · 按名单顺序{{ pages > 1 ? ` · 每页 ${PAGE_SIZE} 条` : '' }}</span>
          <Pager v-if="pages > 1" v-model:page="page" :pages="pages" :total="stats.total" unit="条" />
        </div>
      </template>
    </section>

    <GwAddTargetModal :open="addOpen" :task-id="task.id" @close="addOpen = false" />
    <GwEntryModal :open="!!entryId" :task-id="task.id" :entry-id="entryId" @close="entryId = ''" />

    <GwConfirm
      :open="applyConfirm" title="应用到全部待发" :text="applyDefaultText" :ok-text="applyDefaultOk"
      @ok="void doApplyDefault()" @cancel="applyConfirm = false"
    />
    <GwConfirm
      :open="endConfirm" title="结束任务" :text="endConfirmText" ok-text="结束任务" danger
      @ok="void doEndTask()" @cancel="endConfirm = false"
    />
    <GwConfirm
      :open="!!deleteConfirm" title="删除任务" :text="deleteConfirmText" ok-text="删除" danger
      @ok="void doDeleteTask()" @cancel="deleteConfirm = null"
    />
    <GwConfirm
      :open="restartConfirm" title="重新开始" :text="restartConfirmText" ok-text="重新开始"
      @ok="void doRestart()" @cancel="restartConfirm = false"
    />
    <GwConfirm
      :open="!!blocked" :title="blocked?.title ?? ''" :text="blocked?.text ?? ''" ok-text="去查看"
      @ok="onBlockedOk" @cancel="blocked = null"
    />
  </div>
</template>

<script setup lang="ts">
// 普照助手 · 任务详情页（需求 §4.4）：摘要带 → 预检/进行中提示 → 任务设置卡 → 目标表（桌面表 + 手机卡片）→ 四个弹窗
import { computed, onMounted, reactive, ref, watch } from 'vue';
import { useRouter } from 'vue-router';
import GwAddTargetModal from './GwAddTargetModal.vue';
import GwConfirm from './GwConfirm.vue';
import GwEntryModal from './GwEntryModal.vue';
import GwItemPicker from './GwItemPicker.vue';
import GwTargetsTable from './GwTargetsTable.vue';
import Pager from '../../components/Pager.vue';
import { useGiveawayStore } from '../../lib/stores/giveaway';
import { copyToClipboard } from '../../lib/ui/clipboard';
import { toast } from '../../components/toast';
import { catalogItem } from '../../lib/catalog/store';
import { fmtClockAuto, fmtMoney } from '../../lib/utils/format';
import {
  GIVEAWAY_EXEC_READY, amountSummary, entryActionInfo, entryChangedFromDefault, entryRewardText, entryStatusInfo,
  parsePosIntInput, precheck, resourcePrecheckHints, taskStats, taskStatusInfo,
  type GiveawayEntryRow, type GiveawayTask, type TaskSettingsPatch, type TaskStats,
} from '../../lib/giveaway';
import { openTargetPage } from './giveawayActions';

const props = defineProps<{ taskId: string }>();
const st = useGiveawayStore();
const router = useRouter();
const IS_PWA = import.meta.env.MODE === 'pwa';
const EXEC_READY = GIVEAWAY_EXEC_READY && !IS_PWA;
const execTitle = IS_PWA
  ? '发放需在浏览器扩展里执行（PWA 没有内容脚本）'
  : '执行端（Torn 页面浮窗 / 预填）暂未开放';

const EMPTY_STATS: TaskStats = {
  total: 0, sent: 0, pending: 0, skipped: 0, failed: 0, confirm: 0, processed: 0, plan: 0, sentSum: 0,
  firstPending: null, firstActionable: null,
};

const task = computed<GiveawayTask | null>(() => st.getTask(props.taskId) ?? null);
watch(() => task.value?.id ?? '', (id) => {
  if (id) void st.fillNames(id).catch(() => undefined);
}, { immediate: true });
const readonly = computed(() => task.value?.status === 'finished');
const stats = computed<TaskStats>(() => (task.value ? taskStats(task.value) : EMPTY_STATS));
const amount = computed(() => (task.value ? amountSummary(task.value, stats.value) : { done: '—', plan: '—' }));
const pct = computed(() => (stats.value.total ? Math.round((stats.value.processed / stats.value.total) * 100) : 0));
const statusInfo = computed(() => (task.value ? taskStatusInfo(task.value) : { cls: 'b-gray', text: '' }));
const pre = computed(() => (task.value ? precheck(task.value, st.selfUid) : { blockers: [], notes: [] }));
const blockers = computed(() => pre.value.blockers);

/* ---------- 目标表分页（需求 §4.4：每页 50 条，超过用 Pager；桌面表与移动卡片共用同一页） ---------- */
const PAGE_SIZE = 50;
const page = ref(1);
const pages = computed(() => Math.max(1, Math.ceil((task.value?.entries.length ?? 0) / PAGE_SIZE)));
const pagedEntries = computed<GiveawayEntryRow[]>(() => {
  const t = task.value;
  if (!t) return [];
  const p = Math.min(Math.max(1, page.value), pages.value);
  return t.entries.slice((p - 1) * PAGE_SIZE, p * PAGE_SIZE);
});
watch(() => task.value?.id ?? '', () => { page.value = 1; });
watch(pages, (n) => { if (page.value > n) page.value = n; });

/* ---------- 预检资源提示（草稿态读取钱包现金 / 可发送库存；失败 / 无 key 不阻断） ---------- */
const resource = computed(() => (task.value ? st.resourceState(task.value.id) : null));
const resourceHints = computed(() => (task.value
  ? resourcePrecheckHints(task.value, { cash: resource.value?.cash ?? null, inventory: resource.value?.inventory ?? null })
  : []));
const resourceNoKey = computed(() => !!resource.value?.noKey);
watch(
  () => (task.value && task.value.status === 'draft' && task.value.entries.length > 0 ? task.value.id : ''),
  (id) => { if (id) void st.loadResources(id); },
  { immediate: true },
);

const subline = computed(() => {
  const t = task.value;
  if (!t) return '';
  const parts = [`创建于 ${fmtClockAuto(t.createdAt)}`];
  if (t.startedAt) parts.push(`开始于 ${fmtClockAuto(t.startedAt)}`);
  if (t.finishedAt) parts.push(`结束于 ${fmtClockAuto(t.finishedAt)}`);
  if (t.note) parts.push(`备注：${t.note}`);
  return parts.join(' · ');
});
const execNote = computed(() => (EXEC_READY
  ? '点「开始发放」会新标签打开首个目标页；页面右上角浮窗逐条引导并预填发送弹窗，确认键由你点。'
  : execTitle + '；现在可先配好目标名单。'));
const precheckSummary = computed(() => {
  const t = task.value;
  const s = stats.value;
  if (!t) return '';
  const planTxt = t.form === 'cash' ? `预计支出 ${fmtMoney(s.plan)}` : `预计发出 ${s.plan} 件`;
  return `${s.total} 条目标已通过校验 · ${planTxt} · 点「开始发放」会新标签打开${t.form === 'cash' ? '首位目标档案页' : '物品页'}。`;
});
const startTitle = computed(() => {
  if (!EXEC_READY) return execTitle;
  if (blockers.value.length) return blockers.value[0]?.text ?? '预检未通过';
  return '';
});
const canStart = computed(() => !!task.value && task.value.status === 'draft' && blockers.value.length === 0 && EXEC_READY && !st.saving);

const activeCur = computed(() => {
  const t = task.value;
  if (!t) return null;
  return t.entries.find((e) => e.status === 'pending' && !e.confirmAt) ?? t.entries.find((e) => e.status === 'pending') ?? null;
});
const activeTargetText = computed(() => {
  const t = task.value;
  if (!t) return '';
  if (activeCur.value) return `当前目标：${activeCur.value.name || '#' + activeCur.value.uid} #${activeCur.value.uid} · ${entryRewardText(t, activeCur.value)}`;
  if (stats.value.confirm > 0) return `还有 ${stats.value.confirm} 条待确认，先到 Torn 日志核对后在条目里处理`;
  return '已没有待发目标，可结束任务';
});

/* ---------- 任务设置表单 ---------- */

interface SettingsForm {
  name: string; note: string; money: string; itemId: string; qty: string; message: string; autoFill: boolean;
}
const form = reactive<SettingsForm>({ name: '', note: '', money: '', itemId: '', qty: '', message: '', autoFill: true });
const base = ref<SettingsForm>({ name: '', note: '', money: '', itemId: '', qty: '', message: '', autoFill: true });
const formError = ref('');

function snapshot(t: GiveawayTask): SettingsForm {
  return {
    name: t.name,
    note: t.note ?? '',
    money: t.form === 'cash' ? String(t.defaultMoney ?? '') : '',
    itemId: t.form === 'item' ? (t.defaultItemId ?? '') : '',
    qty: t.form === 'item' ? String(t.defaultQty ?? '') : '',
    message: t.defaultMessage ?? '',
    autoFill: !!t.autoFill,
  };
}
function syncForm(t: GiveawayTask | null): void {
  if (!t) return;
  const s = snapshot(t);
  Object.assign(form, s);
  base.value = { ...s };
  formError.value = '';
}
watch(() => (task.value ? `${task.value.id}:${task.value.updatedAt}` : ''), () => {
  syncForm(task.value);
  formError.value = '';
}, { immediate: true });

const dirty = computed(() => JSON.stringify(form) !== JSON.stringify(base.value));
const canApplyDefault = computed(() => !!task.value && !readonly.value
  && task.value.entries.some((e) => e.status === 'pending' && !e.confirmAt));
const pendingDefaultCount = computed(() => (task.value ? task.value.entries.filter((e) => e.status === 'pending' && !e.confirmAt).length : 0));
const applyDefaultText = computed(() => `把当前默认奖励与默认留言覆盖到 ${pendingDefaultCount.value} 条待发目标（已发 / 跳过 / 失败 / 待确认不受影响）。`);
const applyDefaultOk = computed(() => `覆盖 ${pendingDefaultCount.value} 条`);

async function saveSettings(): Promise<void> {
  const t = task.value;
  if (!t || readonly.value) return;
  formError.value = '';
  const name = form.name.trim();
  if (!name) { formError.value = '任务名称不能为空'; return; }
  const patch: TaskSettingsPatch = { name, note: form.note, defaultMessage: form.message, autoFill: form.autoFill };
  if (t.form === 'cash') {
    const money = parsePosIntInput(form.money);
    if (money == null) { formError.value = '默认金额需为正整数'; return; }
    patch.defaultMoney = money;
  } else {
    if (!form.itemId) { formError.value = '请选择默认物品'; return; }
    const qty = parsePosIntInput(form.qty);
    if (qty == null) { formError.value = '默认数量需为正整数'; return; }
    patch.defaultItemId = form.itemId;
    patch.defaultItemName = catalogItem(form.itemId)?.name ?? t.defaultItemName ?? '';
    patch.defaultQty = qty;
  }
  const r = await st.updateSettings(t.id, patch);
  if (!r.ok) { formError.value = r.reason ?? '保存失败'; return; }
  toast('已保存任务设置', 'success');
}

/* ---------- 弹窗状态 ---------- */

const addOpen = ref(false);
const entryId = ref('');
const applyConfirm = ref(false);
const endConfirm = ref(false);
const deleteConfirm = ref<GiveawayTask | null>(null);
const restartConfirm = ref(false);
const blocked = ref<{ title: string; text: string; goId?: string } | null>(null);

const endConfirmText = computed(() => {
  const n = stats.value.pending;
  return n > 0
    ? `还有 ${n} 条待发。结束后它们保持「未发」，之后可在详情页「重新开始」。`
    : '所有目标都已处理，任务将直接完成。';
});
const deleteConfirmText = computed(() => (deleteConfirm.value
  ? `删除「${deleteConfirm.value.name}」及其 ${deleteConfirm.value.entries.length} 条目标记录，无法恢复。`
  : ''));
const restartConfirmText = computed(() => `任务重新打开为「进行中」，还剩 ${stats.value.pending} 条待发。`);

function openEntry(id: string): void {
  entryId.value = id;
}
async function copyUid(uid: string): Promise<void> {
  if (!uid) return;
  const ok = await copyToClipboard(uid);
  toast(ok ? `已复制 UID ${uid}` : '复制失败，请手动选择 UID', ok ? 'success' : 'error');
}
async function goList(): Promise<void> {
  await router.push('/giveaway');
}
async function onCopy(): Promise<void> {
  const t = task.value;
  if (!t) return;
  const nid = await st.copyTask(t.id);
  if (nid) await router.push(`/giveaway/${nid}`);
}
function askDeleteTask(): void {
  if (task.value) deleteConfirm.value = task.value;
}

async function onStart(): Promise<void> {
  const t = task.value;
  if (!t) return;
  const r = await st.startTask(t.id);
  if (!r.ok) {
    if (r.blockedBy) {
      blocked.value = {
        title: '无法开始',
        text: `已有进行中任务「${r.blockedBy.name}」，同一时间只能进行一个。先去把它结束或完成。`,
        goId: r.blockedBy.id,
      };
    } else {
      toast(r.reason ?? '开始失败', 'warning');
    }
    return;
  }
  const after = st.getTask(t.id);
  if (after) await openTargetPage(after);
}
function onRestart(): void {
  const t = task.value;
  if (!t) return;
  if (!EXEC_READY) { toast(execTitle, 'warning'); return; }  const other = st.tasks.find((x) => x.status === 'active' && x.id !== t.id) ?? null;
  if (other) {
    blocked.value = {
      title: '无法重新开始',
      text: `已有进行中任务「${other.name}」，同一时间只能进行一个。先把那个结束或完成。`,
      goId: other.id,
    };
    return;
  }
  restartConfirm.value = true;
}
async function doRestart(): Promise<void> {
  restartConfirm.value = false;
  const t = task.value;
  if (!t) return;
  const r = await st.restartTask(t.id);
  if (!r.ok) {
    if (r.blockedBy) {
      blocked.value = {
        title: '无法重新开始',
        text: `已有进行中任务「${r.blockedBy.name}」，同一时间只能进行一个。`,
        goId: r.blockedBy.id,
      };
    } else {
      toast(r.reason ?? '操作失败', 'warning');
    }
  }
}
async function doEndTask(): Promise<void> {
  endConfirm.value = false;
  const t = task.value;
  if (t) await st.endTask(t.id);
}
async function doDeleteTask(): Promise<void> {
  const t = deleteConfirm.value;
  deleteConfirm.value = null;
  if (!t) return;
  const r = await st.deleteTask(t.id);
  if (r.ok) await router.push('/giveaway');
}
async function doApplyDefault(): Promise<void> {
  applyConfirm.value = false;
  const t = task.value;
  if (t) await st.applyDefaults(t.id);
}
function onBlockedOk(): void {
  const b = blocked.value;
  blocked.value = null;
  if (b?.goId) void router.push(`/giveaway/${b.goId}`);
}

onMounted(() => {
  void st.ensureSelf();
});
</script>
