<template>
  <div class="watch">
    <div class="w-head">
      <div>
        <h1>监视</h1>
        <div class="w-sub">{{ subline }}</div>
      </div>
      <div class="w-acts">
        <button class="btn primary" :disabled="store.adding" @click="openAdd">+ 添加目标</button>
        <button class="btn" @click="store.pauseAll(anyEnabled)">{{ anyEnabled ? '全部暂停' : '全部恢复' }}</button>
        <button class="btn" @click="store.readAll">记录 {{ store.unread }}</button>
      </div>
    </div>

    <div v-if="store.settings.enabled && rate.overBudget" class="w-banner">
      <span class="badge b-yellow">预算不足</span>
      <span>
        当前配置需要 {{ Math.round(requestedRate) }} 次/分，超过监视预算 {{ store.settings.cap }} 次/分。
        实际周期已拉长到 {{ actualIntervalText }} —— 不丢目标，也不偷偷超发。
        <template v-if="lanesStretched">（悬赏周期被放宽到 {{ rate.bountyEffective }}s，慢车道最多占 30% 预算）</template>
      </span>
      <button class="btn" @click="raiseCap">把预算提到 {{ store.settings.cap + 15 }} 次/分</button>
    </div>
    <div v-else-if="store.error" class="w-banner"><span class="badge b-red">加载失败</span><span>{{ store.error }}</span></div>

    <div class="w-grid">
      <section class="w-card">
        <div class="w-card-h">
          <span>目标</span>
          <span class="dim">{{ store.enabled.length }} 个监视中 · {{ store.targets.length - store.enabled.length }} 个暂停</span>
          <span class="w-filter">
            <button class="btn" :class="{ on: filter === 'all' }" @click="filter = 'all'">全部 {{ rows.length }}</button>
            <button class="btn" :class="{ on: filter === 'hit' }" @click="filter = 'hit'">命中 {{ hitCount }}</button>
          </span>
          <span class="dim" style="margin-left:auto">{{ store.isLeader ? '本页在刷新' : '后台刷新中（30s）' }}</span>
        </div>
        <div class="w-card-b tight">
          <div v-if="!store.targets.length" class="w-empty">
            <h3>还没有监视目标</h3>
            <div>添加目标后，扩展会在后台按周期只读拉取官方 API，进入你盯的状态时提醒你。</div>
            <ul>
              <li>状态（住院 / 监狱 / OK）与在线：最快 30 秒（页面打开时可 5 秒）</li>
              <li>位置：Torn / 飞机上 / 海外，飞行中没有到达时间（官方不给）</li>
              <li>悬赏：官方缓存 5–10 分钟，记录里会标数据时点</li>
              <li>摆摊：只能判断开门/关门（他人物品明细官方不返回）</li>
            </ul>
          </div>

          <div v-else-if="!visibleRows.length" class="w-empty">
            <h3>现在没有命中的目标</h3>
            <div>命中 = 目标当前就处于你勾选的状态（比如「住院」「有悬赏」）。</div>
          </div>

          <div v-else class="w-list">
            <article v-for="r in visibleRows" :key="r.t.xid" class="w-item" :class="{ paused: !r.t.enabled, hit: r.hits.length > 0 }">
              <div class="w-item-h">
                <i class="w-dot" :class="dotClass(r.t)" :title="dotTitle(r.t)"></i>
                <div class="who">
                  <div class="l1">
                    <b class="nm" @click="openDrawer(r.t.xid)">{{ r.t.name }}</b>
                    <span class="xid">#{{ r.t.xid }}</span>
                    <span v-if="r.hits.length" class="badge b-green" :title="r.hits.map((h) => h.label).join(' · ')">命中</span>
                    <span v-if="!hasAnyRule(r.t.rules)" class="badge b-yellow" style="cursor:pointer" @click="openDrawer(r.t.xid)">未选监视项</span>
                  </div>
                  <div v-if="r.t.note" class="note" :title="r.t.note">{{ r.t.note }}</div>
                </div>
                <span class="meta">{{ fmtAgo(r.t.lastPollAt) }}</span>
              </div>

              <div v-if="hasAnyRule(r.t.rules)" class="w-facts">
                <div v-if="watchesDim(r.t.rules, 'bounty')" class="w-fact" :class="{ hit: r.hits.some((h) => h.dim === 'bounty') }">
                  <span class="k">悬赏</span>
                  <span v-if="r.t.snapshot?.bounty" class="v">
                    <template v-if="r.t.snapshot.bounty.count">
                      <span class="badge b-red">有悬赏</span> {{ r.t.snapshot.bounty.count }} 条 · {{ money(r.t.snapshot.bounty.total) }}
                      <span class="dim small">数据 {{ fmtAgo(r.t.snapshot.bounty.ts * 1000) }}</span>
                    </template>
                    <template v-else>无悬赏</template>
                  </span>
                  <span v-else class="v dim" :title="fetchHint(r.t, 'bounty')">读取中</span>
                </div>

                <div v-if="watchesDim(r.t.rules, 'state')" class="w-fact" :class="{ hit: r.hits.some((h) => h.dim === 'state') }">
                  <span class="k">状态</span>
                  <span class="v">
                    <span class="badge" :class="stateClass(r.t.snapshot?.state)">{{ stateLabel(r.t.snapshot?.state) }}</span>
                    <span v-if="remainSec(r.t.snapshot?.until) !== null" class="cd mono" :class="{ hit: remainSec(r.t.snapshot?.until) === 0 }">
                      {{ remainSec(r.t.snapshot?.until) === 0 ? '已到达' : fmtDur(remainSec(r.t.snapshot?.until)!) }}
                    </span>
                  </span>
                </div>

                <div v-if="watchesDim(r.t.rules, 'loc')" class="w-fact" :class="{ hit: r.hits.some((h) => h.dim === 'loc') }">
                  <span class="k">位置</span>
                  <span class="v">{{ locText(r.t) }}</span>
                </div>

                <div v-if="watchesDim(r.t.rules, 'online')" class="w-fact" :class="{ hit: r.hits.some((h) => h.dim === 'online') }">
                  <span class="k">在线</span>
                  <span class="v">
                    <span class="badge" :class="onlineClass(r.t.snapshot?.online)">{{ r.t.snapshot?.online ?? '—' }}</span>
                    <span v-if="r.t.snapshot?.lastActionTs" class="dim small">最后活动 {{ fmtAgo(r.t.snapshot.lastActionTs * 1000) }}</span>
                  </span>
                </div>

                <div v-if="watchesDim(r.t.rules, 'bazaar')" class="w-fact" :class="{ hit: r.hits.some((h) => h.dim === 'bazaar') }">
                  <span class="k">摆摊</span>
                  <span class="v">
                    <template v-if="r.t.snapshot?.bazaar">
                      <span class="badge" :class="r.t.snapshot.bazaar.exists ? (r.t.snapshot.bazaar.open ? 'b-green' : 'b-gray') : 'b-gray'">
                        {{ r.t.snapshot.bazaar.exists ? (r.t.snapshot.bazaar.open ? '开门' : '关门') : '无摊位' }}
                      </span>
                    </template>
                    <span v-else class="dim" :title="fetchHint(r.t, 'bazaar')">读取中</span>
                  </span>
                </div>
              </div>

              <div v-else class="w-facts">
                <span class="dim small">还没有选监视项 —— 点目标名，勾一项要盯的状态。</span>
              </div>

              <div class="w-item-f">
                <span class="dim small">盯 {{ detailOfRules(r.t.rules) }}</span>
                <a class="user-link lnk" :href="profileUrl(r.t.xid)" target="_blank" rel="noopener" title="在新标签页打开个人主页">资料</a>
                <span class="ops">
                  <button class="btn" title="编辑监视项与通知" @click.stop="openDrawer(r.t.xid)">编辑</button>
                  <button class="btn" :title="r.t.enabled ? '暂停监视' : '恢复监视'" @click.stop="store.toggle(r.t.xid)">{{ r.t.enabled ? '暂停' : '恢复' }}</button>
                  <button class="btn" title="立即刷新（1–2 次请求）" @click.stop="store.refreshNow(r.t.xid)">刷新</button>
                  <button class="btn danger" @click.stop="confirmDelete(r.t)">删除</button>
                </span>
              </div>
            </article>
          </div>
        </div>
      </section>

      <aside class="w-rail" style="display:flex;flex-direction:column;gap:12px">
        <section class="w-card">
          <div class="w-card-h">预算与周期</div>
          <div class="w-card-b">
            <div class="w-kpi"><b>{{ Math.round(rate.totalPerMin) }}</b><span class="dim">次/分（上限 {{ store.settings.cap }}）</span></div>
            <div class="w-bar"><i :class="barClass" :style="{ width: barWidth }"></i></div>
            <div class="w-note">
              快车道 60/{{ store.settings.interval }}s × {{ rate.n }} = {{ rate.fastPerMin.toFixed(1) }} 次/分
              （每次取回状态 + 位置 + 在线 + 摆摊）；悬赏 60/{{ rate.bountyEffective }}s × {{ rate.n }}
              = {{ rate.slowPerMin.toFixed(1) }} 次/分（只对盯悬赏的目标发）。
            </div>
            <div class="w-field" style="margin-top:8px">
              <label>默认周期</label>
              <select class="in" :value="store.settings.interval" @change="onInterval">
                <option v-for="s in INTERVAL_OPTIONS" :key="s" :value="s">{{ s }} 秒</option>
              </select>
            </div>
            <div class="w-field">
              <label>预算上限（次/分）</label>
              <input class="in" type="number" min="10" max="50" step="5" :value="store.settings.cap" @change="onCap" style="width:72px">
            </div>
            <div class="w-field"><label>摆摊</label><span class="dim">并入快车道（0 额外请求）</span></div>
            <div class="w-field"><label>悬赏周期</label><span class="dim">5 分钟（官方缓存 300s）</span></div>
            <div class="w-field"><label>系统通知</label><input type="checkbox" :checked="store.settings.notify" @change="onNotify"></div>
            <div class="w-field">
              <label>免打扰</label>
              <span style="display:flex;gap:4px;align-items:center">
                <input type="checkbox" :checked="store.settings.quiet.on" @change="onQuietOn">
                <input class="in" style="width:62px" :value="store.settings.quiet.from" @change="onQuietFrom">
                <span class="dim">—</span>
                <input class="in" style="width:62px" :value="store.settings.quiet.to" @change="onQuietTo">
              </span>
            </div>
          </div>
        </section>

        <section class="w-card">
          <div class="w-card-h"><span>变化记录</span><span class="dim">最近 {{ store.events.length }} 条</span></div>
          <div class="w-card-b tight">
            <div v-if="!store.events.length" class="w-empty" style="padding:20px">暂无记录。目标进入你盯的状态时会记在这里。</div>
            <div
              v-for="e in store.events.slice(0, 12)"
              :key="e.id ?? `${e.xid}-${e.at}-${e.type}`"
              class="w-ev" :class="{ unread: !e.read, read: e.read }" @click="openDrawer(e.xid)"
            >
              <div class="t">{{ hhmm(e.at) }}</div>
              <div class="x">
                <div class="l1">{{ textOf(e) }}</div>
                <div v-if="noteOf(e)" class="l2">{{ noteOf(e) }}</div>
              </div>
              <i class="u"></i>
            </div>
          </div>
        </section>
      </aside>
    </div>

    <!-- 添加目标 -->
    <div v-if="addOpen" class="w-modal-scrim" @click.self="closeAdd">
      <div class="w-modal">
        <div class="w-modal-h">
          {{ preview ? '选择要盯的状态' : '添加监视目标' }}
          <span class="dim" style="margin-left:8px;font-weight:400">{{ preview ? '只对这一个目标生效' : '1 次请求校验' }}</span>
        </div>
        <div class="w-modal-b">
          <template v-if="!preview">
            <div class="w-in-row">
              <input v-model="addInput" class="in" placeholder="XID 或粘贴资料链接，如 2345678 / profiles.php?XID=2345678" @keydown.enter="doPreview">
              <button class="btn" :disabled="store.previewing" @click="doPreview">{{ store.previewing ? '校验中…' : '校验' }}</button>
            </div>
            <div class="w-note">确认这个 ID 存在、能读到状态后，再决定盯哪几个状态。</div>
          </template>

          <template v-else>
            <div class="w-pv">
              <div class="w-pv1">
                <b>{{ preview.name }}</b>
                <span class="dim">#{{ preview.xid }} · 等级 {{ preview.level }}</span>
                <span class="badge" :class="stateClass(preview.snapshot.state)" style="margin-left:auto">{{ stateLabel(preview.snapshot.state) }}</span>
              </div>
              <div class="w-note">{{ preview.snapshot.description || '—' }}</div>
            </div>

            <div>
              <div class="w-sec-t">要盯的状态（勾上的状态一旦成立就提示）</div>
              <RulePicker :rules="draftRules" />
            </div>

            <div class="w-field" style="border-top:0">
              <label>备注</label>
              <input v-model="draftNote" class="in" style="flex:1;max-width:220px" maxlength="60" placeholder="为什么盯他（如：帮派战目标 / 抓落地）">
            </div>
            <div class="w-field">
              <label>报警通知</label>
              <select v-model="draftNotify" class="in">
                <option value="inherit">跟随全局（{{ store.settings.notify ? '开' : '关' }}）</option>
                <option value="on">这个目标要通知</option>
                <option value="off">只记录不通知</option>
              </select>
            </div>
            <div class="w-note">{{ draftHasAny ? '首拍只作基线，不提示；悬赏在下一拍（≤30 秒）补齐。' : '至少勾一个状态（默认全不勾，只盯你在意的）' }}</div>
          </template>
        </div>
        <div class="w-modal-f">
          <button class="btn" @click="closeAdd">取消</button>
          <button v-if="preview" class="btn" @click="preview = null">上一步</button>
          <button v-if="preview" class="btn primary" :disabled="store.adding || !draftHasAny" @click="doAdd">
            {{ store.adding ? '创建中…' : '开始监视' }}
          </button>
        </div>
      </div>
    </div>

    <!-- 目标详情 -->
    <template v-if="selected">
      <div class="w-scrim" @click="closeDrawer"></div>
      <div class="w-drawer">
        <div class="w-drawer-h">
          <b>{{ selected.name }}</b>
          <span class="badge b-gray">#{{ selected.xid }}</span>
          <a class="user-link lnk" :href="profileUrl(selected.xid)" target="_blank" rel="noopener">资料</a>
          <button class="btn" style="margin-left:auto" @click="store.refreshNow(selected.xid)">立即刷新</button>
          <button class="btn" @click="closeDrawer">关闭</button>
        </div>
        <div class="w-drawer-b">
          <div>
            <div class="w-sec-t">要盯的状态</div>
            <RulePicker :rules="selected.rules" :on-change="(r) => store.setRules(selected!.xid, r)" />
            <div class="w-note" style="margin-top:6px">勾上的状态一旦成立就提示一次；当前值正好在勾选里，卡片上会标「命中」。</div>
          </div>

          <div>
            <div class="w-sec-t">周期与通知</div>
            <div class="w-field" style="border-top:0">
              <label>该目标周期</label>
              <select class="in" :value="selected.intervalOverride ?? 0" @change="onOverride">
                <option :value="0">继承默认（{{ store.settings.interval }} 秒）</option>
                <option v-for="s in INTERVAL_OPTIONS" :key="s" :value="s">{{ s }} 秒</option>
              </select>
            </div>
            <div class="w-field">
              <label>报警通知</label>
              <select class="in" :value="selected.notify" @change="onNotifyMode">
                <option value="inherit">跟随全局（{{ store.settings.notify ? '开' : '关' }}）</option>
                <option value="on">这个目标要通知</option>
                <option value="off">只记录不通知</option>
              </select>
            </div>
            <div class="w-field">
              <label>备注</label>
              <input class="in" style="flex:1;max-width:200px" :value="selected.note" placeholder="为什么盯他" @change="onNote">
            </div>
          </div>

          <div>
            <div class="w-sec-t">最近记录</div>
            <div style="display:flex;flex-direction:column;gap:4px">
              <div v-for="e in eventsOf(selected.xid)" :key="e.id" class="w-note">{{ hhmm(e.at) }} · {{ textOf(e) }}</div>
              <div v-if="!eventsOf(selected.xid).length" class="w-note">暂无记录</div>
            </div>
          </div>
        </div>
      </div>
    </template>
  </div>
</template>

<script setup lang="ts">
// 监视页：规则是「状态条件」，卡片只显示盯的维度；命中 = 当前值在勾选里（v0.7.27）
import { computed, onBeforeUnmount, onMounted, ref } from 'vue';
import { useWatchStore, type PreviewResult } from '../lib/stores/watch';
import {
  DEFAULT_RULES, INTERVAL_OPTIONS, cloneRules, detailOfRules, eventSourceNote, eventText,
  fmtAgo, fmtDur, hasAnyRule, hitsOf, money, statesOf, watchesDim, type WatchRules, type WatchTarget,
} from '../lib/watch';
import type { WatchEvent } from '../lib/watch';
import { toast } from '../components/toast';
import RulePicker from './watch/RulePicker.vue';

const store = useWatchStore();
const addOpen = ref(false);
const addInput = ref('');
const preview = ref<PreviewResult | null>(null);
const draftRules = ref<WatchRules>(cloneRules(DEFAULT_RULES));
const draftNotify = ref<'inherit' | 'on' | 'off'>('inherit');
const draftNote = ref('');
const draftHasAny = computed(() => hasAnyRule(draftRules.value));
const selectedXid = ref<number | null>(null);
const filter = ref<'all' | 'hit'>('all');

const anyEnabled = computed(() => store.targets.some((t) => t.enabled));
const rate = computed(() => store.rate);
const selected = computed(() => store.targets.find((t) => t.xid === selectedXid.value) ?? null);
const STATE_LABEL: Record<string, string> = {
  Okay: 'OK', Hospital: '住院', Jail: '监狱', Federal: '联邦监狱', Traveling: '飞机上', Abroad: '海外',
};

const rows = computed(() =>
  [...store.targets]
    .map((t) => ({ t, hits: hitsOf(t.rules, t.snapshot) }))
    .sort((a, b) => {
      if (!!a.hits.length !== !!b.hits.length) return a.hits.length ? -1 : 1;
      const rank = (x: { t: WatchTarget; hits: unknown[] }) => (x.t.enabled ? 0 : 100) + (x.t.failCount >= 3 ? -5 : x.t.failCount ? -3 : 0);
      return rank(a) - rank(b) || a.t.addedAt - b.t.addedAt;
    }),
);
const hitCount = computed(() => rows.value.filter((r) => r.hits.length > 0).length);
const visibleRows = computed(() => (filter.value === 'hit' ? rows.value.filter((r) => r.hits.length > 0) : rows.value));

const subline = computed(() => {
  const n = store.enabled.length;
  const paused = store.targets.length - n;
  const eff = rate.value.effectiveInterval;
  return `${n} 个目标${paused ? ` · ${paused} 个暂停` : ''} · ${hitCount.value} 个命中 · 配置 ${store.settings.interval}s · 实际 ${Number.isFinite(eff) ? `${eff}s` : '—'}`
    + (rate.value.overBudget ? '（预算不足）' : '');
});
const requestedRate = computed(() =>
  rate.value.n > 0 ? (60 / store.settings.interval + 60 / store.settings.slowInterval) * rate.value.n : 0,
);
const actualIntervalText = computed(() => (Number.isFinite(rate.value.effectiveInterval) ? `${rate.value.effectiveInterval}s` : '—'));
const lanesStretched = computed(() => rate.value.bountyEffective !== store.settings.slowInterval);
const barWidth = computed(() => `${Math.min(100, Math.round((rate.value.totalPerMin / Math.max(1, store.settings.cap)) * 100))}%`);
const barClass = computed(() => {
  const p = rate.value.totalPerMin / Math.max(1, store.settings.cap);
  return p >= 1 ? 'full' : p >= 0.8 ? 'hot' : '';
});

onMounted(() => { void store.init(); });
onBeforeUnmount(() => store.dispose());

/* ── 展示辅助 ── */
function profileUrl(xid: number): string {
  return `https://www.torn.com/profiles.php?XID=${xid}`;
}
function stateLabel(state?: string): string {
  if (!state) return '—';
  return STATE_LABEL[state] ?? state;
}
function stateClass(state?: string): string {
  switch (state) {
    case 'Okay': return 'b-green';
    case 'Hospital': return 'b-orange';
    case 'Jail':
    case 'Federal': return 'b-purple';
    case 'Traveling':
    case 'Abroad': return 'b-blue';
    default: return 'b-gray';
  }
}
function onlineClass(o?: string): string {
  return o === 'Online' ? 'b-green' : o === 'Idle' ? 'b-yellow' : 'b-gray';
}
function locText(t: WatchTarget): string {
  const v = statesOf(t.snapshot);
  if (v.loc === 'torn') return 'Torn';
  if (v.loc === 'flying') return `飞机上${t.snapshot?.detail ? ` · ${t.snapshot.detail}` : ''}`;
  if (v.loc === 'abroad') return `海外${t.snapshot?.detail ? ` · ${t.snapshot.detail}` : ''}`;
  return '未知';
}
function dotClass(t: WatchTarget): string {
  if (!t.enabled) return 'off';
  if (t.failCount >= 3) return 'bad';
  if (t.failCount > 0) return 'warn';
  return 'ok';
}
function dotTitle(t: WatchTarget): string {
  if (!t.enabled) return '已暂停';
  return t.lastError ?? '正常';
}
function remainSec(until?: number): number | null {
  if (!until) return null;
  return Math.max(0, Math.round(until - store.now / 1000));
}
function hhmm(ms: number): string {
  return new Date(ms).toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit', hour12: false });
}
function textOf(e: WatchEvent): string {
  const name = store.targets.find((t) => t.xid === e.xid)?.name ?? `#${e.xid}`;
  return eventText(e, name);
}
function noteOf(e: WatchEvent): string | null {
  return eventSourceNote(e);
}
function eventsOf(xid: number): WatchEvent[] {
  return store.events.filter((e) => e.xid === xid).slice(0, 20);
}
function fetchHint(t: WatchTarget, kind: 'bounty' | 'bazaar'): string {
  if (kind === 'bazaar') return '摆摊随快车道一起取回，下一个刷新周期就有';
  const period = rate.value.bountyEffective;
  const due = t.lastSlowAt ? Math.max(0, period - Math.round((Date.now() - t.lastSlowAt) / 1000)) : 0;
  return due > 0 ? `悬赏每 ${Math.round(period / 60)} 分钟拉一次，约 ${due} 秒后更新` : '下一个刷新周期取回';
}

/* ── 动作 ── */
function openAdd() {
  addInput.value = '';
  preview.value = null;
  draftRules.value = cloneRules(DEFAULT_RULES);
  draftNotify.value = 'inherit';
  draftNote.value = '';
  addOpen.value = true;
}
function closeAdd() { addOpen.value = false; preview.value = null; }
async function doPreview() {
  const m = addInput.value.match(/\d{3,8}/);
  if (!m) { toast('请输入数字 XID，或粘贴含 XID 的资料链接'); return; }
  const r = await store.previewTarget(Number(m[0]));
  if (r) preview.value = r;
}
async function doAdd() {
  if (!preview.value) return;
  const ok = await store.addTarget(preview.value, draftRules.value, draftNotify.value, draftNote.value);
  if (ok) closeAdd();
}
function openDrawer(xid: number) { selectedXid.value = xid; }
function closeDrawer() { selectedXid.value = null; }
async function confirmDelete(t: WatchTarget) {
  if (!confirm(`删除 ${t.name} 的监视？该目标的记录也会删除。`)) return;
  await store.del(t.xid);
  if (selectedXid.value === t.xid) selectedXid.value = null;
}
function onOverride(ev: Event) {
  const t = selected.value;
  if (!t) return;
  const v = Number((ev.target as HTMLSelectElement).value);
  void store.setIntervalOverride(t.xid, v > 0 ? v : null);
}
function onNotifyMode(ev: Event) {
  const t = selected.value;
  if (!t) return;
  void store.setNotify(t.xid, (ev.target as HTMLSelectElement).value as 'inherit' | 'on' | 'off');
}
function onNote(ev: Event) {
  const t = selected.value;
  if (!t) return;
  void store.setNote(t.xid, (ev.target as HTMLInputElement).value.trim());
}
async function onInterval(ev: Event) { await store.updateSettings({ interval: Number((ev.target as HTMLSelectElement).value) }); }
async function onCap(ev: Event) {
  const v = Math.min(50, Math.max(10, Number((ev.target as HTMLInputElement).value) || 30));
  await store.updateSettings({ cap: v });
}
async function onNotify(ev: Event) { await store.updateSettings({ notify: (ev.target as HTMLInputElement).checked }); }
async function onQuietOn(ev: Event) { await store.updateSettings({ quiet: { ...store.settings.quiet, on: (ev.target as HTMLInputElement).checked } }); }
async function onQuietFrom(ev: Event) { await store.updateSettings({ quiet: { ...store.settings.quiet, from: (ev.target as HTMLInputElement).value } }); }
async function onQuietTo(ev: Event) { await store.updateSettings({ quiet: { ...store.settings.quiet, to: (ev.target as HTMLInputElement).value } }); }
async function raiseCap() { await store.updateSettings({ cap: Math.min(50, store.settings.cap + 15) }); }


</script>
