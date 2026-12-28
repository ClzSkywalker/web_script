<template>
  <AppModal :open="open" width="600px" @close="close">
    <div class="panel-title gw-add-title">
      添加目标
      <span class="badge gw-b-outline">{{ task?.form === 'item' ? '物品' : '现金' }}</span>
      <span class="dim gw-add-task">{{ task?.name }}</span>
    </div>
    <div class="gw-seg gw-seg-full" role="tablist" aria-label="添加方式">
      <button
        v-for="t in TABS" :key="t.id" type="button" role="tab" :aria-selected="tab === t.id"
        :class="{ on: tab === t.id }" @click="switchTab(t.id)"
      >{{ t.label }}</button>
    </div>

    <!-- 批量粘贴 -->
    <template v-if="tab === 'paste'">
      <div class="gw-hint-box">
        每行一个：<code>UID[，奖励][，留言]</code>，奖励 / 留言省略就用默认值（默认：<b>{{ pasteDefaultText }}</b>，留言「{{ task?.defaultMessage || '空' }}」）。<br>
        {{ task?.form === 'item' ? '物品示例：2345678, 2, 活动奖品' : '现金示例：2345678, 1000000, 12 月工资' }}　金额 / 数量写纯数字；UID 重复只保留一条。
      </div>
      <textarea v-model="pasteText" class="in gw-paste" spellcheck="false" aria-label="粘贴目标名单" placeholder="每行一个目标…"></textarea>
      <div class="gw-pv" aria-live="polite">
        <div class="gw-pv-line">
          <span class="gw-chip ok">可添加 {{ pastePlan.add }} 条</span>
          <span class="gw-chip upd">将更新待发 {{ pastePlan.upd }} 条</span>
          <span class="gw-chip">忽略（已结算）{{ pastePlan.ign }} 条</span>
          <span class="gw-chip">重复 {{ paste.dup }} 条</span>
          <span v-if="paste.errors.length" class="gw-chip err">格式错误 {{ paste.errors.length }} 条</span>
          <span v-else class="gw-chip">格式错误 0 条</span>
        </div>
        <ul v-if="pasteRows.length" class="gw-paste-list" aria-label="解析结果预览">
          <li v-for="row in pasteRows.slice(0, 100)" :key="row.uid" class="gw-paste-row" :class="row.mode">
            <span class="gw-paste-who">
              <b v-if="row.name" class="gw-paste-name">{{ row.name }}</b>
              <span v-else-if="row.loading" class="gw-paste-name dim">解析昵称中…</span>
              <span v-else class="gw-paste-name warn" :title="row.error">未查到昵称</span>
              <span class="gw-paste-uid">#{{ row.uid }}</span>
              <span class="gw-paste-mode" :class="row.mode">{{ row.mode === 'add' ? '新增' : row.mode === 'update' ? '更新' : '忽略' }}</span>
            </span>
            <span class="gw-paste-info" :title="row.info">{{ row.info }}</span>
          </li>
          <li v-if="pasteRows.length > 100" class="gw-paste-more">…还有 {{ pasteRows.length - 100 }} 条</li>
        </ul>
        <ul v-if="paste.errors.length" class="gw-pv-errs">
          <li v-for="(er, i) in paste.errors.slice(0, 5)" :key="i">第 {{ er.line }} 行：{{ er.reason }}</li>
          <li v-if="paste.errors.length > 5" class="gw-pv-more">…还有 {{ paste.errors.length - 5 }} 行</li>
        </ul>
      </div>
    </template>

    <!-- 单个 ID -->
    <template v-else-if="tab === 'single'">
      <div class="gw-hint-box">
        填一个 UID 直接加一条。奖励 / 留言留空就用任务默认值（{{ singleDefaultText }}）；{{ task?.form === 'item' ? '要换物品可在添加后进条目改。' : '' }}
      </div>
      <label class="gw-field">
        <span>UID</span>
        <input ref="uidInput" v-model="sUid" class="in" inputmode="numeric" autocomplete="off" placeholder="如 2345678" aria-label="UID">
      </label>
      <div class="gw-grid2">
        <label class="gw-field">
          <span>{{ task?.form === 'item' ? '数量（可选）' : '金额（可选）' }}</span>
          <input
            v-if="task?.form === 'item'" v-model="sReward" class="in" inputmode="numeric" autocomplete="off"
            aria-label="数量（可选）" :placeholder="`默认 ${task?.defaultQty ?? ''} · ${task?.defaultItemName ?? ''}`"
          >
          <div v-else class="gw-money">
            <i>$</i>
            <input v-model="sReward" class="in" inputmode="numeric" autocomplete="off" aria-label="金额（可选）" :placeholder="`默认 ${fmtInt(task?.defaultMoney)}`">
          </div>
        </label>
        <label class="gw-field">
          <span>留言（可选）</span>
          <input v-model="sMsg" class="in" autocomplete="off" aria-label="留言（可选）" :placeholder="`默认「${task?.defaultMessage || '空'}」`">
        </label>
      </div>
      <div class="gw-single-preview" aria-live="polite">
        <span v-if="singleState === 'empty'" class="dim">{{ singleMsg }}</span>
        <div v-else-if="singleState === 'error'" class="gw-form-err">{{ singleMsg }}</div>
        <template v-else>
          <div class="gw-pv-line"><span class="gw-chip" :class="singleChipClass">{{ singleChipText }}</span></div>
          <div class="gw-sg-detail">{{ singleDetail }}</div>
          <div v-if="singleLoading" class="gw-name-note">正在核对 UID 昵称…</div>
          <div v-else-if="singleNameErr" class="gw-name-note warn">
            未查到该 UID 的昵称（{{ singleNameErr }}）；确认 UID 无误仍可添加，列表只显示 #UID。
          </div>
        </template>
      </div>
    </template>

    <!-- 公司成员 / 帮派成员 -->
    <template v-else>
      <div class="gw-hint-box">{{ memberHint }}</div>
      <div class="gw-field">
        <span>{{ isCompany ? '公司 ID（留空 = 我的公司）' : '帮派 ID（留空 = 我的帮派）' }}</span>
        <div class="gw-row2">
          <input
            v-model="mui.idInput" class="in" inputmode="numeric" autocomplete="off"
            :placeholder="isCompany ? '默认我的公司' : '默认我的帮派'"
            :aria-label="isCompany ? '公司 ID' : '帮派 ID'"
          >
          <button type="button" class="btn" :disabled="mui.loading" @click="loadMembers(true)">{{ mui.loaded ? '重新读取' : '读取成员' }}</button>
        </div>
      </div>
      <div class="gw-mem-origin">{{ ownOriginText }}</div>

      <div v-if="mui.loading" class="gw-mem-state">读取成员中…</div>
      <div v-else-if="mui.error" class="gw-mem-state err">
        <b>{{ mui.error }}</b>
        <span class="gw-mem-sub">换个 ID 再试；或清空 ID 读取我的{{ isCompany ? '公司' : '帮派' }}。</span>
      </div>
      <div v-else-if="!mui.loaded" class="gw-mem-state">点「读取成员」拉取{{ isCompany ? '公司' : '帮派' }}成员名单</div>
      <template v-else>
        <div class="gw-mem-meta">
          <b>{{ mui.loaded.name }}</b>
          <span v-if="mui.loaded.tag" class="gw-mem-tag">[{{ mui.loaded.tag }}]</span>
          <span>#{{ mui.loaded.id }}</span>
          <span>· {{ mui.loaded.members.length }} 人{{ selfInMembers ? '（已自动排除自己 1 人）' : '' }}</span>
        </div>
        <div class="gw-mem-tools">
          <input v-model="mui.search" class="in" type="search" placeholder="搜索名字 / UID" aria-label="搜索成员">
          <button type="button" class="btn" @click="selectAllVisible">全选</button>
          <button type="button" class="btn" @click="clearSelection">清空</button>
          <span class="gw-mem-sel">已选 {{ selectedCount }} / {{ selectableCount }}</span>
        </div>
        <div class="gw-mem-list">
          <div v-if="!visibleMembers.length" class="gw-mem-empty">没有匹配「{{ mui.search }}」的成员</div>
          <label v-for="m in visibleMembers" :key="m.uid" class="gw-m-row" :class="{ self: isSelf(m.uid) }">
            <input type="checkbox" :checked="!isSelf(m.uid) && mui.sel.has(m.uid)" :disabled="isSelf(m.uid)" @change="toggleMember(m.uid, $event)">
            <span class="gw-m-main">
              <span class="gw-m-name">{{ m.name || ('#' + m.uid) }}</span>
              <span class="gw-m-uid">#{{ m.uid }}</span>
              <span v-if="isSelf(m.uid)" class="gw-m-tag self">自己 · 不可选</span>
              <span v-else-if="memberTag(m.uid)" class="gw-m-tag" :class="memberTag(m.uid)?.kind">{{ memberTag(m.uid)?.text }}</span>
            </span>
            <span class="gw-m-extra">{{ m.extra }}</span>
          </label>
        </div>
        <div class="gw-mem-preview">
          <template v-if="selectedCount">
            <div class="gw-pv-line">
              <span class="gw-chip ok">将添加 {{ memberPlan.add }} 人</span>
              <span v-if="memberPlan.upd" class="gw-chip upd">将更新待发 {{ memberPlan.upd }} 人</span>
              <span v-if="memberPlan.ign" class="gw-chip">已结算忽略 {{ memberPlan.ign }} 人</span>
            </div>
            <div>奖励 / 留言使用任务默认值（{{ memberDefaultText }}）；添加后可逐条编辑。</div>
          </template>
          <span v-else>还没有勾选成员。</span>
        </div>
      </template>
    </template>

    <div class="gw-modal-acts">
      <template v-if="tab === 'paste'">
        <span class="gw-foot-note">{{ task?.form === 'item' ? '物品默认取任务设置，可在条目里逐人改' : '逐人奖励 / 留言可在条目里改' }}</span>
        <button class="btn" @click="close">取消</button>
        <button class="btn btn-pri" :disabled="!pasteCanAdd || busy" @click="void submitPaste()">{{ pasteBtnLabel }}</button>
      </template>
      <template v-else-if="tab === 'single'">
        <span class="gw-foot-note">
          <span v-if="sAdded" class="gw-single-done">本次已添加 {{ sAdded }} 条</span>
          <span v-else class="dim">添加后弹窗保持打开，可连续添加</span>
        </span>
        <button class="btn" @click="close">关闭</button>
        <button class="btn btn-pri" :disabled="singleState !== 'ok' || busy || singleLoading" @click="void submitSingle()">添加目标</button>
      </template>
      <template v-else>
        <span class="gw-foot-note"></span>
        <button class="btn" @click="close">取消</button>
        <button class="btn btn-pri" :disabled="!selectedCount || busy" @click="void submitMembers()">添加所选 {{ selectedCount }} 人</button>
      </template>
    </div>
  </AppModal>
</template>

<script setup lang="ts">
// 普照助手 · 添加目标弹窗（需求 §3.2 / §4.4）：批量粘贴 / 单个 ID / 公司成员 / 帮派成员 四来源
// 合并规则统一走 lib/giveaway（planIncoming 预览 = applyIncoming 实际）；成员缓存与自身身份经 store → members 服务。
import { computed, nextTick, reactive, ref, watch } from 'vue';
import AppModal from '../../components/AppModal.vue';
import { toast } from '../../components/toast';
import { fmtInt, fmtMoney } from '../../lib/utils/format';
import { useGiveawayStore } from '../../lib/stores/giveaway';
import {
  defaultPatchFor, evalSingle, memberIncoming, parsePaste, planIncoming,
  type GiveawayTask, type Incoming, type MemberKind, type MemberList, type MemberRow,
} from '../../lib/giveaway';

type Tab = 'paste' | 'single' | 'company' | 'faction';
const TABS: { id: Tab; label: string }[] = [
  { id: 'paste', label: '批量粘贴' },
  { id: 'single', label: '单个 ID' },
  { id: 'company', label: '公司成员' },
  { id: 'faction', label: '帮派成员' },
];

const props = defineProps<{ open: boolean; taskId: string }>();
const emit = defineEmits<{ close: [] }>();
const st = useGiveawayStore();
const task = computed<GiveawayTask | null>(() => st.getTask(props.taskId) ?? null);
const busy = ref(false);
const tab = ref<Tab>('paste');

/* ---------- 批量粘贴 ---------- */
const pasteText = ref('');
const pasteDefaults = computed(() => ({
  form: task.value?.form ?? 'cash',
  defaultMoney: task.value?.defaultMoney,
  defaultItemId: task.value?.defaultItemId,
  defaultItemName: task.value?.defaultItemName,
  defaultQty: task.value?.defaultQty,
  defaultMessage: task.value?.defaultMessage ?? '',
  selfUid: st.selfUid,
}));
const paste = computed(() => parsePaste(pasteText.value, pasteDefaults.value));
const pastePlan = computed(() => (task.value ? planIncoming(task.value, paste.value.incoming) : { add: 0, upd: 0, ign: 0 }));
const pasteCanAdd = computed(() => pastePlan.value.add + pastePlan.value.upd > 0);
const pasteBtnLabel = computed(() => (pastePlan.value.add > 0
  ? `添加 ${pastePlan.value.add} 条`
  : pastePlan.value.upd > 0 ? `更新 ${pastePlan.value.upd} 条` : '没有可加的'));
const pasteDefaultText = computed(() => {
  const t = task.value;
  if (!t) return '';
  return t.form === 'cash' ? fmtMoney(t.defaultMoney) : `${t.defaultItemName || '物品'} × ${t.defaultQty ?? 0}`;
});

/* 批量粘贴：昵称解析（每个 UID 一次只读请求，缓存 30 分钟；输入停顿 450ms 后才查，避免逐字打请求） */
interface PasteNameState { loading: boolean; name: string | null; error: string }
const pasteNames = reactive<Record<string, PasteNameState>>({});
interface PasteRow {
  uid: string;
  name: string;
  loading: boolean;
  error: string;
  mode: 'add' | 'update' | 'ignore';
  info: string;
}
const pasteRows = computed<PasteRow[]>(() => {
  const t = task.value;
  if (!t) return [];
  return paste.value.incoming.map((inc) => {
    const ex = t.entries.find((e) => e.uid === inc.uid);
    const mode: PasteRow['mode'] = !ex ? 'add' : (ex.status === 'pending' && !ex.confirmAt ? 'update' : 'ignore');
    const known = ex?.name || '';
    const nm = pasteNames[inc.uid];
    const name = known || nm?.name || '';
    const loading = !name && (!nm || nm.loading);
    const error = !name && nm && !nm.loading ? (nm.error || '未查到昵称') : '';
    const p = inc.patch;
    const rewardTxt = 'money' in p ? fmtMoney(p.money) : `${p.itemName || '物品'} × ${p.qty}`;
    return {
      uid: inc.uid,
      name,
      loading,
      error,
      mode,
      info: `${rewardTxt} · ${p.message ? `留言「${p.message}」` : '无留言'}`,
    };
  });
});
let pasteTimer: ReturnType<typeof setTimeout> | null = null;
function resolvePasteNames(): void {
  const t = task.value;
  if (!t) return;
  for (const inc of paste.value.incoming) {
    const ex = t.entries.find((e) => e.uid === inc.uid);
    if (ex?.name) continue;
    const cur = pasteNames[inc.uid];
    if (cur && (cur.loading || cur.name || cur.error)) continue;
    const uid = inc.uid;
    pasteNames[uid] = { loading: true, name: null, error: '' };
    void st.lookupName(uid).then((r) => {
      pasteNames[uid] = { loading: false, name: r.name, error: r.name ? '' : (r.error || '未查到昵称') };
    });
  }
}
watch(pasteText, () => {
  if (pasteTimer) clearTimeout(pasteTimer);
  pasteTimer = setTimeout(() => {
    pasteTimer = null;
    if (props.open && tab.value === 'paste') resolvePasteNames();
  }, 450);
});

/* ---------- 单个 ID ---------- */
const sUid = ref('');
const sReward = ref('');
const sMsg = ref('');
const sAdded = ref(0);
const uidInput = ref<HTMLInputElement | null>(null);
const singleUidNorm = computed(() => {
  const s = String(sUid.value).trim();
  return /^\d+$/.test(s) && Number.isSafeInteger(Number(s)) && Number(s) > 0 ? String(Number(s)) : '';
});

/* 单个 ID 的昵称解析：合法 UID 停顿 350ms 后查 /v2/user/{id}/basic；查不到给警示但不挡添加 */
const singleName = reactive<{ forUid: string; loading: boolean; name: string | null; error: string }>({
  forUid: '', loading: false, name: null, error: '',
});
let singleTimer: ReturnType<typeof setTimeout> | null = null;
let singleSeq = 0;
function resetSingleName(forUid = ''): void {
  singleName.forUid = forUid;
  singleName.loading = false;
  singleName.name = null;
  singleName.error = '';
}
watch(singleUidNorm, (uid) => {
  if (singleTimer) { clearTimeout(singleTimer); singleTimer = null; }
  const seq = ++singleSeq;
  resetSingleName(uid);
  if (!uid) return;
  if (st.selfUid && uid === st.selfUid) return;          // 自己：预览直接红字拦截，无需解析
  const ex = task.value?.entries.find((e) => e.uid === uid);
  if (ex?.name) { singleName.name = ex.name; return; }    // 已在任务且有昵称：直接沿用
  singleName.loading = true;
  singleTimer = setTimeout(() => {
    singleTimer = null;
    if (!props.open) return;
    void st.lookupName(uid).then((r) => {
      if (seq !== singleSeq) return;
      singleName.loading = false;
      singleName.name = r.name;
      singleName.error = r.name ? '' : (r.error || '未查到昵称');
      if (r.name) singleName.forUid = uid;
    });
  }, 350);
});
const singleLoading = computed(() => singleName.forUid === singleUidNorm.value && singleName.loading);
const singleNameErr = computed(() => (singleName.forUid === singleUidNorm.value && !singleName.loading ? singleName.error : ''));
const singleEval = computed(() => (task.value
  ? evalSingle(task.value, {
      uid: sUid.value,
      reward: sReward.value,
      message: sMsg.value,
      name: singleName.forUid === singleUidNorm.value ? (singleName.name ?? '') : '',
    }, st.selfUid)
  : null));
const singleState = computed<'empty' | 'error' | 'ok'>(() => singleEval.value?.state ?? 'empty');
const singleMsg = computed(() => {
  const ev = singleEval.value;
  return ev && ev.state !== 'ok' ? ev.msg : '';
});
const singleChipClass = computed(() => {
  const ev = singleEval.value;
  return ev && ev.state === 'ok' && ev.mode === 'update' ? 'upd' : 'ok';
});
const singleChipText = computed(() => {
  const ev = singleEval.value;
  if (!ev || ev.state !== 'ok') return '';
  const i = ev.incoming;
  return `${ev.mode === 'add' ? '将添加' : '将更新待发'} ${i.name ? i.name + ' ' : ''}#${i.uid}`;
});
const singleDetail = computed(() => {
  const ev = singleEval.value;
  if (!ev || ev.state !== 'ok') return '';
  const p = ev.incoming.patch;
  const rewardTxt = 'money' in p ? fmtMoney(p.money) : `${p.itemName || '物品'} × ${p.qty}`;
  return `${rewardTxt} · ${p.message ? `留言「${p.message}」` : '无留言'}${ev.mode === 'update' ? '（覆盖为本次值）' : ''}`;
});
const singleDefaultText = computed(() => {
  const t = task.value;
  if (!t) return '';
  const reward = t.form === 'cash' ? fmtMoney(t.defaultMoney) : `${t.defaultItemName || '物品'} × ${t.defaultQty ?? 0}`;
  return `${reward}，留言「${t.defaultMessage || '空'}」`;
});

/* ---------- 公司 / 帮派成员 ---------- */
interface MemberUi {
  idInput: string;
  loading: boolean;
  loaded: MemberList | null;
  error: string;
  sel: Set<string>;
  search: string;
  seq: number;
}
function newMemberUi(): MemberUi {
  return { idInput: '', loading: false, loaded: null, error: '', sel: new Set<string>(), search: '', seq: 0 };
}
const memberUi = reactive<Record<MemberKind, MemberUi>>({ company: newMemberUi(), faction: newMemberUi() });
const isCompany = computed(() => tab.value === 'company');
const kind = computed<MemberKind>(() => (tab.value === 'faction' ? 'faction' : 'company'));
const mui = computed<MemberUi>(() => memberUi[kind.value]);

const ownOriginText = computed(() => {
  const info = st.selfInfo;
  if (isCompany.value) {
    if (info?.companyId) return `我的公司：${info.companyName || '（未命名）'} #${info.companyId}`;
    return '我的公司：未获取到（请手动填写公司 ID）';
  }
  if (info?.factionId) {
    const tag = info.factionTag ? ` [${info.factionTag}]` : '';
    return `我的帮派：${info.factionName || '（未命名）'}${tag} #${info.factionId}`;
  }
  return '我的帮派：未获取到（请手动填写帮派 ID）';
});
const memberHint = computed(() => (isCompany.value
  ? '从公司成员名单里勾选目标。默认读「我的公司」（ID 留空），也可以填其它公司 ID 后点「读取成员」。读取走官方只读接口（公司资料 + 员工名单，共 2 次请求）；成员自带名字，不再额外解析昵称。'
  : '从帮派成员名单里勾选目标。默认读「我的帮派」（ID 留空），也可以填其它帮派 ID 后点「读取成员」。读取走官方只读接口（帮派资料 + 成员名单，共 2 次请求）；成员自带名字，不再额外解析昵称。'));
const memberDefaultText = computed(() => {
  const t = task.value;
  if (!t) return '';
  const reward = t.form === 'cash' ? fmtMoney(t.defaultMoney) : `${t.defaultItemName || '物品'} × ${t.defaultQty ?? 0}`;
  return `${reward}，留言「${t.defaultMessage || '空'}」`;
});
function isSelf(uid: string): boolean {
  return !!st.selfUid && uid === st.selfUid;
}
const selfInMembers = computed(() => !!mui.value.loaded?.members.some((m) => isSelf(m.uid)));
const visibleMembers = computed<MemberRow[]>(() => {
  const ui = mui.value;
  if (!ui.loaded) return [];
  const q = ui.search.trim().toLowerCase();
  return ui.loaded.members.filter((m) => !q || m.name.toLowerCase().includes(q) || m.uid.includes(q));
});
const selectableCount = computed(() => (mui.value.loaded?.members.filter((m) => !isSelf(m.uid)).length ?? 0));
const memberIncomingList = computed<Incoming[]>(() => {
  const t = task.value;
  const ui = mui.value;
  if (!t || !ui.loaded) return [];
  return memberIncoming(ui.loaded.members, ui.sel, defaultPatchFor(t)).filter((i) => !isSelf(i.uid));
});
const selectedCount = computed(() => memberIncomingList.value.length);
const memberPlan = computed(() => (task.value ? planIncoming(task.value, memberIncomingList.value) : { add: 0, upd: 0, ign: 0 }));

function memberTag(uid: string): { kind: 'upd' | 'settled'; text: string } | null {
  const t = task.value;
  if (!t) return null;
  const ex = t.entries.find((e) => e.uid === uid);
  if (!ex) return null;
  return ex.status === 'pending' && !ex.confirmAt
    ? { kind: 'upd', text: '已在任务 · 将更新' }
    : { kind: 'settled', text: '已结算 · 忽略' };
}

function loadMembers(force: boolean): void {
  const k = kind.value;
  const ui = memberUi[k];
  const seq = ++ui.seq;
  ui.loading = true;
  ui.loaded = null;
  ui.error = '';
  ui.sel = new Set<string>();
  ui.search = '';
  void st.fetchMembers(k, ui.idInput, force).then((res) => {
    if (ui.seq !== seq) return;
    ui.loading = false;
    if (!res.ok) { ui.error = res.error; return; }
    ui.loaded = res.data;
    const self = st.selfUid;
    ui.sel = new Set(res.data.members.filter((m) => m.uid !== self).map((m) => m.uid));
  });
}
function switchTab(next: Tab): void {
  if (tab.value === next) return;
  tab.value = next;
  if (next === 'company' || next === 'faction') {
    const ui = memberUi[next];
    if (!ui.loaded && !ui.loading) loadMembers(false);
  }
}
function toggleMember(uid: string, e: Event): void {
  const el = e.target;
  if (!(el instanceof HTMLInputElement)) return;
  const sel = mui.value.sel;
  if (el.checked) sel.add(uid);
  else sel.delete(uid);
}
function selectAllVisible(): void {
  const sel = mui.value.sel;
  for (const m of visibleMembers.value) if (!isSelf(m.uid)) sel.add(m.uid);
}
function clearSelection(): void {
  mui.value.sel.clear();
}
// 自身身份晚到：把已误选的自己从勾选集合里去掉
watch(() => st.selfUid, (uid) => {
  if (!uid) return;
  for (const k of ['company', 'faction'] as const) {
    const sel = memberUi[k].sel;
    if (sel.has(uid)) sel.delete(uid);
  }
});

/* ---------- 打开 / 关闭 ---------- */
function resetAll(): void {
  tab.value = 'paste';
  pasteText.value = '';
  if (pasteTimer) { clearTimeout(pasteTimer); pasteTimer = null; }
  for (const k of Object.keys(pasteNames)) delete pasteNames[k];
  sUid.value = '';
  sReward.value = '';
  sMsg.value = '';
  sAdded.value = 0;
  if (singleTimer) { clearTimeout(singleTimer); singleTimer = null; }
  singleSeq++;
  resetSingleName();
  busy.value = false;
  memberUi.company = newMemberUi();
  memberUi.faction = newMemberUi();
}
watch(() => props.open, (open) => {
  if (!open) return;
  resetAll();
  void st.ensureSelf();
});
function close(): void {
  emit('close');
}

/* ---------- 提交 ---------- */
async function submitPaste(): Promise<void> {
  const t = task.value;
  if (!t || !pasteCanAdd.value || busy.value) return;
  busy.value = true;
  try {
    // 已解析到昵称的随本次写入；还没解析完的留给 store 后台补名（不阻塞添加）
    const list = paste.value.incoming.map((inc) => {
      const ex = t.entries.find((e) => e.uid === inc.uid);
      const name = ex?.name || pasteNames[inc.uid]?.name || '';
      return name ? { ...inc, name } : inc;
    });
    const r = await st.addIncoming(t.id, list);
    if (!r.ok) { toast(r.reason ?? '添加失败', 'error'); return; }
    if (r.added + r.updated === 0) {
      toast(r.ignored > 0 ? `没有写入：${r.ignored} 条目标已被其它页面更新（待确认 / 已结算），请刷新后重试` : '没有可写入的目标', 'warning', 4000);
      return;
    }
    toast(`已添加 ${r.added} 条目标${r.updated ? `（更新待发 ${r.updated} 条）` : ''}`, 'success');
    close();
  } finally {
    busy.value = false;
  }
}
async function submitSingle(): Promise<void> {
  const t = task.value;
  if (!t || singleState.value !== 'ok' || busy.value || singleLoading.value) return;
  busy.value = true;
  try {
    const name = singleName.forUid === singleUidNorm.value ? (singleName.name ?? '') : '';
    const r = await st.addSingle(t.id, { uid: sUid.value, reward: sReward.value, message: sMsg.value, name });
    if (!r.ok) { toast(r.reason ?? '添加失败', 'error'); return; }
    if ((r.added ?? 0) + (r.updated ?? 0) === 0) {
      toast((r.ignored ?? 0) > 0 ? '没有写入：该 UID 条目已被其它页面更新（待确认 / 已结算），请刷新后重试' : '没有写入', 'warning', 4000);
      return;
    }
    const who = `${r.name ? r.name + ' ' : ''}#${r.uid ?? ''}`;
    toast(`${r.mode === 'update' ? '已更新待发' : '已添加'} ${who}`, 'success');
    sUid.value = '';
    sReward.value = '';
    sMsg.value = '';
    sAdded.value += 1;
    if (singleTimer) { clearTimeout(singleTimer); singleTimer = null; }
    singleSeq++;
    resetSingleName();
    await nextTick();
    uidInput.value?.focus();
  } finally {
    busy.value = false;
  }
}
async function submitMembers(): Promise<void> {
  const t = task.value;
  if (!t || !memberIncomingList.value.length || busy.value) return;
  busy.value = true;
  try {
    const r = await st.addIncoming(t.id, memberIncomingList.value);
    if (!r.ok) { toast(r.reason ?? '添加失败', 'error'); return; }
    if (r.added + r.updated === 0) {
      toast(r.ignored > 0 ? `没有写入：${r.ignored} 人已被其它页面更新（待确认 / 已结算），请刷新后重试` : '没有写入', 'warning', 4000);
      return;
    }
    const extra = `${r.updated ? `（更新待发 ${r.updated} 人）` : ''}${r.ignored ? `（忽略已结算 ${r.ignored} 人）` : ''}`;
    toast(`已添加 ${r.added} 人${extra}`, 'success');
    close();
  } finally {
    busy.value = false;
  }
}
</script>
