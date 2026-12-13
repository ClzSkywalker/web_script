<template>
  <div class="page econ-page">
    <!-- 空态：没配日志 key（需求 §10.3） -->
    <div v-if="!hasMainKey && !e.loading" class="page-section card">
      <div class="panel-title">经济收益</div>
      <div class="dim" style="margin:4px 0 10px">
        记账依赖官方事件日志（<b>user → log 需 Full Access</b>）。先在设置页配置一把 Full Access 的 API key。
      </div>
      <button class="btn btn-pri" @click="router.push('/settings')">去设置页配置 API key</button>
    </div>

    <template v-else>
      <!-- ① 工具条：区间 / 抓取状态 / 口径（折叠）/ 手动项 -->
      <div class="page-section">
        <div class="card econ-bar">
          <div class="toolbar econ-toolbar">
            <button v-for="opt in RANGES" :key="opt.key" class="btn" :class="{ 'btn-pri': e.range === opt.key }"
              :title="opt.tip" @click="e.range = opt.key">{{ opt.label }}</button>
            <template v-if="e.range === 'custom'">
              <input v-model="e.customFrom" class="in num" type="date" style="padding:2px 6px">
              <span class="dim">→</span>
              <input v-model="e.customTo" class="in num" type="date" style="padding:2px 6px">
            </template>
            <button v-if="e.backfillStopped && !e.syncing" class="btn btn-pri" :disabled="e.loading"
              title="上一轮补抓到了页数上限，继续补剩下的缺口" @click="e.ensure(false)">继续补抓</button>
            <button class="btn" :disabled="e.syncing || e.loading" :title="'忽略缓存，按当前区间整段重抓一次'"
              @click="e.ensure(true)">{{ e.syncing ? '抓取中…' : '⟳ 重抓区间' }}</button>
            <span v-if="e.syncing" class="dim num">
              {{ e.syncInfo ? `已拉 ${e.syncInfo.fetched} 条 / ${e.syncInfo.pages} 页` : '连接中…' }}
            </span>
            <span v-else-if="e.priceInfo" class="dim num">估值中 {{ e.priceInfo.done }}/{{ e.priceInfo.total }}</span>
            <span v-else class="dim num" :class="{ warn: e.covered < 1 }"
              :title="`本地日志覆盖 ${Math.round(e.covered * 100)}%${e.backfillStopped ? '（还有缺口未抓）' : ''}`">
              缓存 {{ Math.round(e.covered * 100) }}%
            </span>
            <div class="spacer"></div>
            <span class="dim num">{{ rangeLine }}</span>
            <button class="btn econ-kail-btn" :class="{ 'btn-pri': kailOpen }"
              title="公司身份、分成比例、委托人、赌场口径——改一次用很久，收到这里" @click="kailOpen = !kailOpen">
              口径 · {{ kailSummary }} {{ kailOpen ? '▴' : '▾' }}
            </button>
            <button class="btn" @click="manualOpen = true">手动项{{ e.manual.length ? ` (${e.manual.length})` : '' }}</button>
          </div>

          <div v-if="kailOpen" class="econ-kail">
            <div class="econ-kail-grid">
              <label class="econ-cfg" title="勾上：赌场下注算支出、赌场赢的钱算收入（两边都进账）；去掉：赌场整块不进账——下注和赢回一起排除，只看非赌场收支">
                <span class="dim">赌场计入收支</span>
                <input type="checkbox" :checked="e.config.includeCasino" @change="toggleCasino">
              </label>
              <div class="econ-cfg">
                <span class="dim">公司身份</span>
                <select class="in" :value="e.config.companyMode" @change="onCompanyMode">
                  <option value="director">老板（公司钱是我的）</option>
                  <option value="proxy">代持（只拿分成）</option>
                  <option value="none">与公司无关</option>
                </select>
              </div>
              <div class="econ-cfg" v-if="e.config.companyMode === 'proxy'">
                <span class="dim">分成比例 %</span>
                <input class="in" type="number" :value="Math.round((e.config.proxySharePct ?? 0) * 100)"
                  @change="onSharePct">
              </div>
              <div class="econ-cfg">
                <span class="dim">老板 / 委托人 XID</span>
                <input class="in" :value="(e.config.principalXids||[]).join(',')" placeholder="逗号分隔"
                  @change="onPrincipals">
              </div>
            </div>
            <div class="dim ecc-note">
              帮派与公司资金往来算内部转移，不计收支；转给老板的钱算分成结算。<br>
              赌场：勾上则下注记支出、赢回记收入；去掉则赌场整块不计（下注与赢回一起排除）。<br>
              帮派物资不是我的资产：用掉不记支出，只在「资产账户」的备忘里记数量与折算市值。来源靠物品行展开逐笔点「我的 / 帮派」（日志里没有来源字段，默认算自己的）。
            </div>
          </div>
        </div>

        <div v-if="e.error" class="banner error" style="margin-top:8px">{{ e.error }}</div>
        <div v-if="r && r.unknownCount" class="banner warn" style="margin-top:8px">
          有 <b>{{ r.unknownCount }}</b> 条日志没匹配到规则（未归类），它们不计入账本 —— 见页面底部「未归类日志」。
        </div>
      </div>

      <div v-if="e.loading || (e.syncing && (!r || !r.entryCount))" class="page-section card">
        <div class="dim">
          ⏳ {{ e.loading ? '读取本地日志与估值…' : '正在拉取日志…' }}
          <span v-if="e.syncInfo" class="num">已 {{ e.syncInfo.fetched }} 条 / {{ e.syncInfo.pages }} 页</span>
          <span v-else-if="e.priceInfo" class="num">估值中 {{ e.priceInfo.done }}/{{ e.priceInfo.total }}</span>
        </div>
      </div>

      <template v-else-if="r">
        <!-- ② 结论带 -->
        <div class="page-section"><EconKpi :report="r" :recurring="e.recurring" /></div>

        <!-- ③ 主体：账本（定宽列） + 侧栏，等高 -->
        <div class="page-primary econ-work">
          <div class="card econ-ledger">
            <div class="econ-tabs">
              <button class="tab" :class="{ on: tab === 'items' }" @click="tab = 'items'">物品账</button>
              <button class="tab" :class="{ on: tab === 'cash' }" @click="tab = 'cash'">现金账</button>
              <button class="tab" :class="{ on: tab === 'comp' }" @click="tab = 'comp'"
                title="四个环图：现金/物品 × 收入/支出，合计与上面的结论带严格相等">收支构成</button>
              <span class="econ-tab-sep"></span>
              <button class="tab" :class="{ on: tab === 'iflow' }" @click="tab = 'iflow'">物品明细</button>
              <button class="tab" :class="{ on: tab === 'cflow' }" @click="tab = 'cflow'">现金明细</button>
              <span class="dim" style="margin-left:auto;font-size:11px">
                {{ tabMeta }}
              </span>
            </div>
            <div class="econ-table-wrap">
              <EconItemsTable v-if="tab === 'items'" :rows="r.itemRows" :memo="r.memoRows" :entries="e.lastEntries"
                :points-price="e.pointsPriceUsed" :memo-overrides="e.config.memoOverrides || {}"
                :quotes="e.quotes"
                @verdict="setVerdict" />
              <EconCashTable v-else-if="tab === 'cash'" :rows="r.cashRows" :entries="e.lastEntries" :points-price="e.pointsPriceUsed" />
              <EconComposition v-else-if="tab === 'comp'" :report="r" />
              <EconItemFlow v-else-if="tab === 'iflow'" :rows="e.flows?.item ?? []" />
              <EconCashFlow v-else :rows="e.flows?.cash ?? []" />
            </div>
          </div>

          <div class="econ-side">
            <!-- 账本体检：先看这账能不能信 -->
            <div class="card">
              <div class="panel-title">账本体检</div>
              <div class="econ-kv"><span class="dim">日志条目</span><span class="num">{{ r.entryCount }}</span></div>
              <div class="econ-kv">
                <span class="dim">已入账 / 忽略</span>
                <span class="num">{{ r.entryCount - r.unknownCount - r.ignoredCount }} / {{ r.ignoredCount }}</span>
              </div>
              <div class="econ-kv"><span class="dim">未归类</span><span class="num" :class="r.unknownCount ? 'neg' : ''">{{ r.unknownCount }}</span></div>
              <div class="econ-kv"><span class="dim">无价物品</span><span class="num" :class="r.unpricedItems ? 'warn' : ''">{{ r.unpricedItems }}</span></div>
            </div>

            <!-- 资产账户：官方快照里的全部账户余额（networth 四项 + 公司/帮派外部账户）+ 帮派物资备忘 -->
            <div class="card econ-side-last">
              <div class="econ-acct-title">
                <span class="panel-title" style="margin:0">资产账户</span>
                <span v-if="accounts?.date" class="dim num" title="每日快照的日期：余额是那一天的，不是实时的">
                  {{ accounts.date.slice(5) }} 快照
                </span>
              </div>
              <template v-if="accounts">
                <div v-if="accounts.total != null" class="econ-kv econ-acct-total">
                  <span class="dim">净资产（官方口径）<span class="th-q" :title="TOTAL_TIP">?</span></span>
                  <span class="num" :title="TOTAL_TIP">{{ fmtShort(accounts.total) }}</span>
                </div>
                <div v-for="g in accounts.groups" :key="g.key" class="econ-acct-group">
                  <div class="econ-acct-head">{{ g.label }}</div>
                  <div class="econ-kv2">
                    <div v-for="row in g.rows" :key="row.key" class="econ-kv" :class="{ zero: !row.value }">
                      <span class="dim">{{ row.label }}<span v-if="row.hint" class="th-q" :title="row.hint">?</span></span>
                      <span class="num" :class="{ neg: row.value < 0 }" :title="row.hint">
                        {{ row.value ? fmtShort(row.value) : '0' }}
                      </span>
                    </div>
                  </div>
                </div>
                <div class="econ-acct-group">
                  <div class="econ-acct-head">备忘 · 不计入净资产</div>
                  <div class="econ-kv2">
                    <div class="econ-kv">
                      <span class="dim">帮派物资折算<span class="th-q" :title="MEMO_TIP.faction">?</span></span>
                      <span class="num" :title="MEMO_TIP.faction">{{ fmtShort(r.memoValue) }}</span>
                    </div>
                    <div class="econ-kv">
                      <span class="dim">公司本期利润<span class="th-q" :title="MEMO_TIP.company">?</span></span>
                      <span class="num" :title="MEMO_TIP.company">{{ fmtShort(r.companyIncome) }}</span>
                    </div>
                  </div>
                </div>
              </template>
              <div class="econ-kv" v-else>
                <span class="dim">资产账户</span><span class="dim">还没有 /user/money 快照</span>
              </div>

              <details v-if="r.memoRows.length" class="econ-memo">
                <summary class="dim">帮派物资明细（{{ r.memoRows.length }} 种 · 表外备忘）</summary>
                <div v-for="m in r.memoRows" :key="m.itemId" class="econ-kv">
                  <span class="dim">{{ m.name }}</span>
                  <span class="num">
                    <span v-if="m.qtyIn" class="dim">借入 {{ m.qtyIn }} · </span>用掉 {{ m.qtyOut }}
                  </span>
                </div>
              </details>

              <div class="econ-note ecc-foot">
                余额取自最新一条每日快照（/user/networth + /user/money），游戏里没有独立「账户」接口的
                （公司资金、帮派资金、帮派物资）单独放在「外部账户 / 备忘」里，不计入净资产。
                资金池之间搬来搬去算内部往来，不进收支。
                <template v-if="companyHint">（{{ companyHint }}）</template>
              </div>
            </div>
          </div>
        </div>

        <!-- ④ 未归类队列：默认收起，不撑高页面 -->
        <details v-if="r.unknownGroups.length" class="page-section card econ-unk">
          <summary class="econ-unk-sum">
            <span class="arw">▶</span>
            <span class="panel-title" style="margin:0">未归类日志</span>
            <span class="badge b-red">{{ r.unknownCount }} 条</span>
            <span class="dim" style="font-size:11px">聚合成 {{ r.unknownGroups.length }} 类 · 点开看样本</span>
            <span class="spacer"></span>
            <button class="btn" @click.prevent.stop="copyUnknown">复制样本</button>
          </summary>
          <div class="econ-unk-body">
            <div class="econ-unk-cols">
              <span>类别</span><span>标题</span><span class="num" style="text-align:right">次数</span><span>最近</span>
            </div>
            <div v-for="g in r.unknownGroups.slice(0, 40)" :key="`${g.category}|${g.title}`" class="econ-unk-row2">
              <span class="dim">{{ g.category }}</span>
              <span class="econ-unk-title">{{ g.title }}</span>
              <span class="num" style="text-align:right">{{ g.count }}</span>
              <span class="dim num">{{ shortDate(g.latest) }}</span>
            </div>
            <div v-if="r.unknownGroups.length > 40" class="econ-note">
              仅显示前 40 类（共 {{ r.unknownGroups.length }} 类）；「复制样本」含全部。
            </div>
          </div>
        </details>

        <!-- ⑨ 经常性覆盖：夹在页面底部，独立于结论带（方案 docs/经济收益/经常性覆盖-方案.md） -->
        <EconCoverageCard :recurring="e.recurring" :overrides="e.config.recurring || {}" :syncing="e.syncing"
          @override="onRecurringOverride" @backfill="e.ensureRecurringDays()" />
      </template>

      <EconManualModal v-model:open="manualOpen" :items="e.manual" @save="onSaveManual" />
    </template>
  </div>
</template>

<script setup lang="ts">
// 经济收益页（#/economy，需求 docs/经济收益/需求文档.md §10）
// 结论带 → 账本（定宽表格）+ 侧栏（体检 / 资产账户）→ 未归类队列；
// 所有数字由 lib/economy/aggregate 纯函数派生。布局契约见 docs/common/UI布局规范.md §2.3。
import { computed, onMounted, onUnmounted, ref, watch } from 'vue';
import { useRouter } from 'vue-router';
import EconKpi from './economy/EconKpi.vue';
import EconItemsTable from './economy/EconItemsTable.vue';
import EconCashTable from './economy/EconCashTable.vue';
import EconComposition from './economy/EconComposition.vue';
import EconCashFlow from './economy/EconCashFlow.vue';
import EconItemFlow from './economy/EconItemFlow.vue';
import EconManualModal from './economy/EconManualModal.vue';
import EconCoverageCard from './economy/EconCoverageCard.vue';
import { useEconomyStore } from '../lib/stores/economy';
import { API } from '../lib/core/api';
import { fmtShort, fmtClockAuto } from '../lib/utils/format';
import { toast } from '../components/toast';
import { buildAccounts, type ManualEntry } from '../lib/economy';

const e = useEconomyStore();

/** 公司利润为 0 的原因要说清：老板/代持却没落到经营数据，是最常见的「收益偏少」 */
const companyHint = computed(() => {
  const info = e.companyInfo;
  if (!info || info.mode === 'none') return '';
  if (!info.days) return '经营数据模块没有这个区间的记录，先到经营数据同步一次';
  if (!info.profit) return '这个区间公司是亏的，利润按 0 计';
  if (info.mode === 'proxy') return `经营数据毛利 ${fmtShort(info.gross ?? 0)} × 分成比例 ${Math.round((e.config.proxySharePct ?? 0) * 100)}%`;
  return `来自经营数据 ${info.days} 天毛利`;
});
const router = useRouter();

const tab = ref<'items' | 'cash' | 'comp' | 'iflow' | 'cflow'>('items');
const manualOpen = ref(false);
const kailOpen = ref(false);
const hasMainKey = ref(true);

const RANGES = [
  { key: '7d' as const, label: '近 7 天', tip: '默认区间：数据量小、结果出得快' },
  { key: '30d' as const, label: '近 30 天', tip: '完整口径：覆盖一个月，请求量最大' },
  { key: 'week' as const, label: '本周', tip: '本周一 00:00（UTC，与 Torn 日对齐）至今' },
  { key: 'this_month' as const, label: '当月', tip: '本月 1 号 00:00（UTC）至今' },
  { key: 'month' as const, label: '上月', tip: '上一个 UTC 自然月' },
  { key: 'custom' as const, label: '自定义', tip: '按自然日区间' },
];

const r = computed(() => e.report);

function onRecurringOverride(patch: Parameters<typeof e.setRecurringOverride>[0]) {
  void e.setRecurringOverride(patch);
}

/** 口径摘要：收起后仍要一眼看出按什么口径算的 */
const kailSummary = computed(() => {
  const c = e.config;
  const mode = c.companyMode === 'director' ? '老板'
    : c.companyMode === 'proxy' ? `代持 ${Math.round((c.proxySharePct ?? 0) * 100)}%`
      : '与公司无关';
  const principals = (c.principalXids || []).join(',');
  return `${c.includeCasino ? '含赌场' : '不含赌场'} · ${mode}${principals ? ` · 委托人 ${principals}` : ''}`;
});

/** 净资产与备忘两行的释义（每行标签后的 ? 按钮显示） */
const TOTAL_TIP = '官方 /user/networth 的 total：把所有账户按当前估值加起来、再减掉贷款与欠费。'
  + '数字以官方为准，这里不自己求和，所以各账户行按官方口径可能差几块钱的对不上';
const MEMO_TIP = {
  faction: '从帮派仓库借来 / 领用的物资按估值折算，只是备忘：不是我的资产，用掉也不计支出',
  company: '本期经营利润里属于我的那部分（经营数据 × 口径比例）：是本期流量，不是余额',
};

/** 最新快照的资产账户清单（/user/networth 四项 + /user/money 的公司/帮派外部账户） */
const accounts = computed(() => {
  const snap = e.snapshots[e.snapshots.length - 1];
  if (!snap) return null;
  return buildAccounts(snap.money, snap.networth, snap.date);
});
const totalItemOut = computed(() => r.value?.itemRows.reduce((s, x) => s + x.valueSale + x.valueConsume, 0) ?? 0);

/** tab 右侧的一句摘要：每个视图都要能一眼看出「这里有多少东西」 */
const tabMeta = computed(() => {
  if (!r.value) return '';
  switch (tab.value) {
    case 'items': return `${r.value.itemRows.length} 种 · 金额 ${fmtShort(totalItemOut.value)}`;
    case 'cash': return `${r.value.cashRows.length} 个科目`;
    case 'comp': return `4 个环 · 现金 ${fmtShort(r.value.cashIn + r.value.cashOut)} · 物品 ${fmtShort(r.value.itemIn + r.value.itemTransfer + r.value.itemConsume)}`;
    case 'iflow': return `${e.flows?.item.length ?? 0} 笔`;
    default: return `${e.flows?.cash.length ?? 0} 笔`;
  }
});

const rangeLine = computed(() => {
  if (!r.value) return '';
  return `${shortDate(r.value.from)} → ${shortDate(r.value.to)} · 条目 ${r.value.entryCount}`;
});

function shortDate(ts: number): string {
  return fmtClockAuto(ts);   // 统一展示时区（此前手写 getUTC* = UTC，与页面其它时间不一致）
}

/** 未归类样本贴给 AI 补规则用：类别 · 标题 × 次数 */
async function copyUnknown() {
  const lines = (r.value?.unknownGroups ?? []).map((g) => `${g.category} · ${g.title} × ${g.count}`);
  if (!lines.length) return;
  try {
    await navigator.clipboard.writeText(`未归类日志（${r.value?.unknownCount ?? 0} 条 / ${lines.length} 类）\n${lines.join('\n')}`);
    toast('已复制未归类样本', 'success');
  } catch {
    toast('复制失败：剪贴板不可用', 'error');
  }
}

onMounted(async () => {
  hasMainKey.value = !!(await API.getKey());
  if (!hasMainKey.value) return;
  await e.init();          // 先用本地缓存出表
  void e.ensure(false);    // 再后台补缺口（增量，通常 1 页）
});

/**
 * 切区间后只补一次抓取：连点几个区间时，前一个的补抓还没发出去就被顶掉，
 * 不会出现两个区间交替翻页、进度在两个计数之间来回跳。
 */
let ensureTimer: ReturnType<typeof setTimeout> | null = null;
function scheduleEnsure(delay = 250) {
  if (ensureTimer) clearTimeout(ensureTimer);
  ensureTimer = setTimeout(() => { ensureTimer = null; void e.ensure(false); }, delay);
}
onUnmounted(() => { if (ensureTimer) clearTimeout(ensureTimer); });

watch(() => e.range, async () => {
  await e.refresh();        // 缓存命中即毫秒出表
  scheduleEnsure();         // 缺就只补缺的那段
});
watch([() => e.customFrom, () => e.customTo], async () => {
  if (e.range !== 'custom') return;
  await e.refresh();
  scheduleEnsure(400);      // 日期是逐个框改的，等两个框都落定
});

async function onCompanyMode(ev: Event) {
  const v = (ev.target as HTMLSelectElement).value as 'director' | 'proxy' | 'none';
  await e.saveConfig({ companyMode: v });
  await e.refresh();
}

async function onSharePct(ev: Event) {
  const pct = Number((ev.target as HTMLInputElement).value) / 100;
  await e.saveConfig({ proxySharePct: Number.isFinite(pct) ? Math.min(1, Math.max(0, pct)) : 0 });
  await e.refresh();
}

async function onPrincipals(ev: Event) {
  const raw = (ev.target as HTMLInputElement).value;
  const ids = raw.split(/[,，\s]+/).map((x) => Number(x.trim())).filter((n) => Number.isFinite(n) && n > 0);
  await e.saveConfig({ principalXids: ids });
  await e.refresh();
}

/** 逐笔改判：同一物品一半是自己的、一半是帮派的，靠这一笔一笔指定；默认算自己的 */
async function setVerdict(logId: string, value: 'faction' | 'own') {
  const next = { ...(e.config.memoOverrides || {}) };
  if (value === 'own') delete next[logId];
  else next[logId] = value;
  await e.saveConfig({ memoOverrides: next });
  await e.refresh();
}

async function toggleCasino(ev: Event) {
  const on = (ev.target as HTMLInputElement).checked;
  await e.saveConfig({ includeCasino: on });
  await e.refresh();
}

async function onSaveManual(list: ManualEntry[]) {
  await e.saveManual(list);
  await e.refresh();
  manualOpen.value = list.length > 0 && manualOpen.value;
}
</script>
