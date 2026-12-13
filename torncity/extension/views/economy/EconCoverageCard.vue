<template>
  <div class="page-section card econ-cov">
    <div class="cov-head">
      <span class="panel-title">经常性覆盖</span>
      <span class="badge b-blue" title="股票分红最长周期超过 30 天，窗口短了会整笔漏掉">31 天窗口</span>
      <span class="faint cov-hint">什么都不做的收入 ÷ 维持玩法的固定消耗</span>
      <span class="spacer"></span>
      <span class="cov-pct num" :class="levelClass">{{ pctText }}</span>
      <span class="badge" :class="badge.cls">{{ badge.text }}</span>
      <span class="dim num cov-formula">{{ formula }}</span>
    </div>

    <div class="cov-bar">
      <i :style="{ width: barWidth, background: barColor }"></i>
      <span class="cov-mark"></span>
    </div>

    <div class="cov-legend">
      <span>被动收入 <b class="pos num">{{ fmtShort(r.sumIn) }}</b></span>
      <span>维持消耗 <b class="neg num">{{ fmtShort(r.sumOut) }}</b></span>
      <span>净覆盖 <b class="num" :class="r.net >= 0 ? 'pos' : 'neg'">{{ signed(r.net) }}</b></span>
      <span>缺口 <b class="num" :class="r.gap > 0 ? 'neg' : 'dim'">{{ r.gap > 0 ? signed(-r.gap) : '0' }}</b></span>
      <span class="faint" :class="{ warn: r.coverDays < r.days }">
        样本 {{ r.coverDays }}/{{ r.days }} 天<span v-if="r.coverDays < r.days">（按天折算）</span>
      </span>
      <button v-if="r.coverDays < r.days" class="btn cov-backfill" :disabled="syncing"
        title="只补本地缺的那几段日志（抓过的区间不再重抓）" @click="emit('backfill')">
        {{ syncing ? '补抓中…' : '补抓 31 天日志' }}
      </button>
    </div>

    <div class="cov-cols">
      <div class="cov-col">
        <div class="cov-col-hd"><span>被动收入</span><span class="pos num">{{ fmtShort(r.sumIn) }}</span></div>
        <div v-for="it in r.income" :key="it.id" class="cov-row" :class="{ off: !it.on }">
          <div class="cov-row-main">
            <span class="cov-name">
              <button v-if="it.breakdown?.length" class="cov-fold" :title="folded[it.id] ? '展开明细' : '收起明细'"
                @click="toggleFold(it.id)">{{ folded[it.id] ? '▸' : '▾' }}</button>
              {{ it.name }}
            </span>
            <span class="cov-amt num pos" :title="it.amount > 0 ? '' : it.detail">{{ it.amount > 0 ? signed(it.amount) : '—' }}</span>
          </div>
          <div v-if="it.breakdown?.length && !folded[it.id]" class="cov-break">
            <div v-for="b in it.breakdown" :key="b.name" class="cov-break-row">
              <span class="cov-break-name">
                <img v-if="b.stockId != null && stockLogo(b.stockId)" class="cov-stock-logo" :src="stockLogo(b.stockId)"
                  :alt="b.name" loading="lazy" :title="`${b.name} · 官方股票 logo`">
                {{ b.name }}
              </span>
              <span class="cov-break-detail" :title="b.detail">{{ b.detail }}</span>
              <span class="num pos">{{ signed(b.amount) }}</span>
            </div>
          </div>
          <div class="cov-meta">
            <span class="cov-src">{{ it.source }}</span>
            <span class="cov-detail" :title="it.detail">{{ it.detail }}</span>
            <span class="cov-sw" :class="{ on: it.on }" :title="it.on ? '点击从覆盖率里剔除' : '点击计入覆盖率'"
              @click="toggle(it.id)"></span>
          </div>
        </div>
        <div v-if="!r.income.length" class="dim cov-empty">这 31 天没有被动收入入账</div>
      </div>

      <div class="cov-col">
        <div class="cov-col-hd"><span>维持消耗</span><span class="neg num">{{ fmtShort(r.sumOut) }}</span></div>
        <div v-for="it in r.cost" :key="it.id" class="cov-row" :class="{ off: !it.on }">
          <div class="cov-row-main">
            <span class="cov-name">
              <button v-if="it.breakdown?.length" class="cov-fold" :title="folded[it.id] ? '展开明细' : '收起明细'"
                @click="toggleFold(it.id)">{{ folded[it.id] ? '▸' : '▾' }}</button>
              {{ it.name }}<span v-if="it.manual" class="badge b-yellow cov-manual">手动</span>
            </span>
            <span class="cov-amt num neg">{{ it.amount > 0 ? signed(-it.amount) : '—' }}</span>
          </div>
          <div v-if="it.breakdown?.length && !folded[it.id]" class="cov-break">
            <div v-for="b in it.breakdown" :key="b.name" class="cov-break-row">
              <span class="cov-break-name">
                <img v-if="b.stockId != null && stockLogo(b.stockId)" class="cov-stock-logo" :src="stockLogo(b.stockId)"
                  :alt="b.name" loading="lazy" :title="`${b.name} · 官方股票 logo`">
                {{ b.name }}
              </span>
              <span class="cov-break-detail" :title="b.detail">{{ b.detail }}</span>
              <span class="num neg">{{ b.amount > 0 ? signed(-b.amount) : '—' }}</span>
            </div>
          </div>
          <div class="cov-meta">
            <template v-if="it.id === 'xanax'">
              <input class="in num cov-in" type="number" min="0" step="0.5" :value="it.qty"
                title="每天吃几支（默认取近 31 天实测日均）" @change="onQty('xanaxPerDay', $event)">
              <span>支/日 ×</span>
              <input class="in num cov-in cov-in-price" type="number" min="0" step="1000" :value="it.unit"
                title="单价（默认当前市场估值）" @change="onQty('xanaxPrice', $event)">
              <span class="faint">当前估值</span>
            </template>
            <template v-else-if="it.id === 'property_upkeep' && r.cost.some((c) => c.id === 'rent_in')">
              <span class="faint">×</span>
              <span class="num">{{ it.qty }}</span>
              <span class="faint">倍率（在「住房租金」行改）</span>
              <span class="cov-detail" :title="it.detail">{{ it.detail }}</span>
            </template>
            <template v-else-if="it.id === 'energy_refill' || it.id === 'nerve_refill'">
              <span class="num">{{ it.qty }}</span><span>点/日 ×</span>
              <input class="in num cov-in cov-in-price" type="number" min="0" step="100" :value="it.unit"
                title="点数单价（默认点数市场均价；官方 refill 一天一次、每次 30 点）" @change="onQty('refillPrice', $event)">
            </template>
            <template v-else-if="it.id === 'donator_pack'">
              <input class="in num cov-in" type="number" min="0" step="0.5" :value="it.qty"
                title="每 31 天开几个（默认取近 31 天实测；窗口内没开过按 1 个，一个礼包管 31 天）"
                @change="onQty('donatorPerMonth', $event)">
              <span>个/31 天 ×</span>
              <input class="in num cov-in cov-in-price" type="number" min="0" step="100000" :value="it.unit"
                title="单价（默认当前官方估值 Value）" @change="onQty('donatorPrice', $event)">
              <span class="faint">当前估值</span>
            </template>
            <template v-else-if="it.id === 'rent_in'">
              <span>×</span>
              <input class="in num cov-in" type="number" min="0.1" max="1" step="0.05" :value="it.qty"
                title="合租倍率：租金与房产维护共用这一个系数（默认 1 / 同住人数，0.7 就填 0.7）"
                @change="onQty('rentShare', $event)">
              <span class="faint" title="改这一处，住房租金与房产维护同时生效">倍率 · 两行共用</span>
              <span class="cov-detail" :title="it.detail">{{ it.detail }}</span>
            </template>
            <span v-else class="cov-detail" :title="it.detail">{{ it.detail }}</span>
            <span class="cov-sw" :class="{ on: it.on }" :title="it.on ? '点击从覆盖率里剔除' : '点击计入覆盖率'"
              @click="toggle(it.id)"></span>
          </div>
        </div>
        <div v-if="!r.cost.length" class="dim cov-empty">这 31 天没有固定消耗</div>
      </div>
    </div>

    <div v-if="r.suggestions.length" class="cov-sugg">
      <div class="cov-sugg-hd">可以补进来的 —— 差一步就到手的钱，或已经发生但没算的消耗</div>
      <div v-for="s in r.suggestions" :key="s.id" class="cov-sugg-row">
        <span class="badge" :class="s.kind === 'in' ? 'b-green' : 'b-red'">{{ s.kind === 'in' ? '收入' : '消耗' }}</span>
        <span class="cov-name">{{ s.name }}</span>
        <span class="faint">{{ s.why }}</span>
        <span class="spacer"></span>
        <span v-if="s.amount > 0" class="num" :class="s.kind === 'in' ? 'pos' : 'neg'">
          {{ s.kind === 'in' ? '+' : '−' }}{{ fmtShort(s.amount) }}/月
        </span>
      </div>
    </div>

    <div class="cov-note">
      收入只算「不操作也会到账」的：打工 / 公司工资、银行定存利息、离岸利息、股票现金分红、出租中的房产；
      公司利润（要盯经营）、帮派 / OC 奖励（要主动打）、赌场与赛车都不算。
      分红按 <b>现金奖励 ÷ 分红周期 × 31</b> 摊（7 天一次的股摊 4.43 次）；日志项按 <b>窗口合计 × 31 ÷ 覆盖天数</b> 折算；
      捐赠礼包按 <b>每 31 天几个 × 当前估值</b> 算（窗口内没开过礼包就按 1 个，一个管 31 天）；
      房产按 <b>owner 是不是你</b> 分收入 / 支出，合租按分摊比例。口径全文见
      <code>docs/经济收益/经常性覆盖-方案.md</code>。
    </div>
  </div>
</template>

<script setup lang="ts">
// 经常性覆盖卡（方案 v0.4）：独立卡片放经济页底部，不挂在结论带上。
// 数据来自 store.recurring（lib/economy/recurring.ts 的纯函数派生），本组件只管展示与人工覆盖。
import { computed, ref } from 'vue';
import { coverageLevel, RECURRING_DAYS, stockLogo, type Recurring, type RecurringOverrides } from '../../lib/economy';
import { fmtShort } from '../../lib/utils/format';

const props = defineProps<{
  recurring: Recurring | null;
  overrides: RecurringOverrides;
  syncing: boolean;
}>();
const emit = defineEmits<{
  (e: 'override', patch: Partial<RecurringOverrides>): void;
  (e: 'backfill'): void;
}>();

/** 还没算出（首次加载）时给一份空表，模板不用到处判空 */
const r = computed<Recurring>(() => props.recurring ?? {
  days: RECURRING_DAYS, coverDays: 0, income: [], cost: [],
  sumIn: 0, sumOut: 0, pct: null, net: 0, gap: 0, suggestions: [],
});

const signed = (n: number) => (n < 0 ? '−' : '+') + fmtShort(Math.abs(n));

const level = computed(() => coverageLevel(r.value));
const levelClass = computed(() => (level.value === 'rich' ? 'pos' : level.value === 'even' ? 'warn' : level.value === 'short' ? 'neg' : 'dim'));
const pctText = computed(() => (r.value.pct == null ? '—' : `${Math.round(r.value.pct * 100)}%`));
const formula = computed(() => (r.value.sumOut > 0 ? `${fmtShort(r.value.sumIn)} ÷ ${fmtShort(r.value.sumOut)}` : '无维持消耗'));

const barWidth = computed(() => `${Math.min(100, ((r.value.pct ?? 0) / 1.5) * 100)}%`);
const barColor = computed(() => (level.value === 'rich' ? 'var(--c-green)' : level.value === 'even' ? 'var(--c-yellow)' : 'var(--c-red)'));

const badge = computed(() => {
  if (r.value.sumIn <= 0) return { text: '本期无被动收入', cls: 'b-gray' };
  if (r.value.pct == null) return { text: '无维持消耗', cls: 'b-gray' };
  if (r.value.pct >= 1.2) return { text: '覆盖有余', cls: 'b-green' };
  if (r.value.pct >= 0.8) return { text: '基本打平', cls: 'b-yellow' };
  return { text: '入不敷出', cls: 'b-red' };
});

const offList = computed(() => props.overrides.off ?? []);

/** 明细展开态：默认都展开（分红 / 租金 / 维护 各几行，收起来反而要看两遍） */
const folded = ref<Record<string, boolean>>({});
function toggleFold(id: string) {
  folded.value = { ...folded.value, [id]: !folded.value[id] };
}

function toggle(id: string) {
  const next = offList.value.includes(id) ? offList.value.filter((x) => x !== id) : [...offList.value, id];
  emit('override', { off: next });
}

/** 就地改用量 / 单价 / 分摊：0 或非法值直接忽略，不做静默夹取 */
function onQty(key: keyof RecurringOverrides, e: Event) {
  const raw = Number((e.target as HTMLInputElement).value);
  if (!Number.isFinite(raw) || raw <= 0) return;
  if (key === 'rentShare' && raw > 1) return;
  emit('override', { [key]: raw } as Partial<RecurringOverrides>);
}
</script>
