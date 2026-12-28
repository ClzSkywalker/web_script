<template>
  <div class="sk-tab-body">
    <!-- 无 key / 错误 / 加载 -->
    <div v-if="gate === 'key'" class="sk-card" style="text-align:center;padding:28px 16px">
      <div style="font-size:14px;font-weight:700;color:#fff;margin-bottom:6px">
        {{ st.marketErr === 'bad-key' ? 'API Key 无效' : '需要 API Key 才能查看实时行情' }}
      </div>
      <div class="sk-note" style="max-width:440px;margin:0 auto 12px">
        行情、银行利率与机会排行都来自官方只读 API。请先在「设置」里填入 API Key（Public 即可看市场；Limited 可看「我的」持仓）。
      </div>
      <button class="btn btn-pri" @click="goSettings">去设置页填 Key</button>
    </div>

    <div v-else-if="gate === 'loading'" class="sk-card" style="text-align:center;padding:24px 16px">
      <span class="dim">正在读取行情…</span>
    </div>

    <div v-else-if="gate === 'error'" class="sk-card">
      <div class="sk-warn">行情读取失败：{{ st.marketErr }}</div>
      <button class="btn" :disabled="st.marketLoading" @click="st.refreshMarket(true)">重试</button>
    </div>

    <template v-else>
      <div class="sk-controls">
        <span class="sk-ctl-lab">视图</span>
        <span class="sk-pill" :class="{ on: st.marketSub === 'rank' }" @click="st.setMarketSub('rank')">机会排行</span>
        <span class="sk-pill" :class="{ on: st.marketSub === 'all' }" @click="st.setMarketSub('all')">全部 35 只</span>

        <template v-if="st.marketSub === 'rank'">
          <span class="sk-ctl-lab" style="margin-left:6px">门槛</span>
          <span class="sk-pill" :class="{ on: st.config.thresholdMode === 'manual' }" @click="st.setThresholdMode('manual')">
            手填
            <input class="in sk-ctl-in sk-num" type="number" min="0" max="200" step="0.1"
              :value="st.config.manualThresholdPct" @click.stop @change="onManualThreshold"> %
          </span>
          <span class="sk-pill" :class="{ on: st.config.thresholdMode === 'bank' }" @click="st.setThresholdMode('bank')"
            :title="bankPillTitle">银行 {{ bankPillText }}</span>
          <span class="sk-ctl-lab" style="margin-left:6px">预算</span>
          <input class="in sk-ctl-in wide sk-num" placeholder="如 500m / 2b" :value="budgetText" @change="onBudget">
          <span class="sk-pill" :class="{ on: st.onlyAffordable }" @click="st.toggleAffordable()">只看买得起</span>
        </template>

        <template v-else>
          <span class="sk-ctl-lab" style="margin-left:6px">筛选</span>
          <span v-for="f in FILTERS" :key="f.key" class="sk-pill" :class="{ on: st.stockFilter === f.key }"
            @click="st.setStockFilter(f.key)">{{ f.label }}</span>
        </template>
      </div>

      <div v-if="st.config.thresholdMode === 'bank' && !st.bankHurdle" class="sk-warn">
        银行利率未取到，已回退手填门槛 {{ st.hurdlePct.toFixed(1) }}%。
      </div>

      <!-- 机会排行 -->
      <template v-if="st.marketSub === 'rank'">
        <div style="display:flex;flex-wrap:wrap;gap:8px;align-items:center;margin-bottom:8px">
          <div class="sk-card" style="margin:0;padding:8px 12px;display:flex;gap:18px;flex-wrap:wrap">
            <div><div class="sk-note">可估值机会</div><div class="sk-num" style="font-size:16px;font-weight:700;color:#fff">{{ rankList.length }}</div></div>
            <div><div class="sk-note">达标机会（ROI ≥ 门槛）</div>
              <div class="sk-num" style="font-size:16px;font-weight:700" :class="aboveCount ? 'sk-c-green' : 'dim'">{{ aboveCount }}</div></div>
            <div><div class="sk-note">榜首</div>
              <div class="sk-num sk-c-yellow" style="font-size:16px;font-weight:700">{{ rankList[0] ? `${rankList[0].stock.sym} · ${rankList[0].roiPct.toFixed(1)}%` : '—' }}</div></div>
            <div><div class="sk-note">预算过滤</div>
              <div class="sk-num" style="font-size:16px;font-weight:700;color:#fff">{{ st.onlyAffordable && st.config.budget != null ? usd(st.config.budget) : '不限' }}</div></div>
          </div>
          <div v-if="unvalued.length" class="sk-note" style="flex:1;min-width:200px">
            未计入排行（需估值）：{{ unvalued.map((u) => u.stock.sym).join('、') }} →
            <a @click="emit('open-valuation')">填估值</a>
          </div>
        </div>

        <ShellTable :shell="rankShell">
              <!-- TCI 专项：置顶特殊行（不占主动股排名，年化 / 单独 ROI 同表展示，点击可调参） -->
              <tr v-if="st.tciRow" class="sk-row sk-tci-row" title="点击调整 TCI 存款基数 / 期限 / 加成，并查看期限对比与单独 ROI"
                @click="st.openDrawer(TCI_STOCK_ID)">
                <td class="sk-rank sticky-col"><span class="badge b-purple" title="被动股 · 银行满额加成（不参与主动股排名）">加成</span></td>
                <td>
                  <div class="sk-name">
                    <StockLogo :id="TCI_STOCK_ID" sym="TCI" />
                    <div class="sk-smeta">
                      <b>TCI <span class="badge b-purple" style="margin-left:3px;font-weight:600">被动</span></b>
                      <span>Torn City Investments</span>
                    </div>
                  </div>
                </td>
                <td class="dim sk-wrap" style="max-width:190px">
                  银行利息 +10%
                  <span style="display:block;font-size:10.5px">{{ tciSummaryLine }}</span>
                </td>
                <td><span class="badge b-gray">被动 · 1 块</span></td>
                <td class="num sk-num">{{ num(tci.requiredShares) }}</td>
                <td class="num sk-num">
                  <template v-if="tciOk">
                    {{ usd(tci.cost) }}
                    <span v-if="st.tciHolding" style="display:block;font-size:10.5px" class="dim">已持有</span>
                  </template>
                  <span v-else class="dim">—</span>
                </td>
                <td class="num sk-num">
                  <template v-if="tciOk && tci.selected">
                    +{{ usd(tci.selected.periodExtra) }}<span class="dim" style="font-size:11px"> / {{ tci.termDays }} 天</span>
                    <span style="display:block;font-size:10.5px" class="dim">额外利息（每期）</span>
                  </template>
                  <span v-else class="dim">—</span>
                </td>
                <td class="num sk-num">
                  <template v-if="tciOk && tci.selected">
                    <b class="sk-c-green">+{{ usd(tci.extraAnnual) }}</b><span class="dim" style="font-size:11px"> 额外 / 年</span>
                    <span style="display:block;font-size:10.5px" class="dim">含 TCI 银行年化 {{ usd(tci.selected.annualWithTci) }}</span>
                  </template>
                  <span v-else class="dim">—</span>
                </td>
                <td class="num sk-num">
                  <template v-if="tciOk">
                    <b>{{ tci.roiPct != null ? tci.roiPct.toFixed(1) + '%' : '—' }}</b>
                    <span style="display:block;font-size:10.5px" class="dim">单独 ROI</span>
                  </template>
                  <span v-else class="dim">—</span>
                </td>
                <td>
                  <span class="badge b-purple" title="TCI 为被动银行加成，单独算 ROI；不与主动股边际 ROI 比较门槛">单独口径</span>
                </td>
              </tr>
              <tr v-for="(o, i) in shown" :key="`${o.stock.id}-${o.block}`" class="sk-row" :class="{ dim: o.roiPct < st.hurdlePct }"
                @click="st.openDrawer(o.stock.id)">
                <td class="sk-rank sticky-col">{{ i + 1 }}</td>
                <td>
                  <div class="sk-name">
                    <StockLogo :id="o.stock.id" :sym="o.stock.sym" />
                    <div class="sk-smeta"><b>{{ o.stock.sym }}</b><span>{{ o.stock.name }}</span></div>
                  </div>
                </td>
                <td class="dim sk-wrap" style="max-width:180px">{{ effectOf(o.stock.id)?.cn ?? '—' }}</td>
                <td>
                  <span v-if="o.block === 1" class="badge b-gray">第 1 块</span>
                  <span v-else class="badge b-blue">第 {{ o.block }} 块 · 追加</span>
                </td>
                <td class="num sk-num">{{ num(o.shares) }}</td>
                <td class="num sk-num">{{ usd(o.cost) }}</td>
                <td class="num sk-num">{{ usd(o.perPeriod) }}<span class="dim" style="font-size:11px"> / {{ o.stock.frequency }} 天</span></td>
                <td class="num sk-num">{{ usd(o.annual) }}</td>
                <td class="num sk-num"><b>{{ o.roiPct.toFixed(1) }}%</b></td>
                <td>
                  <span v-if="o.roiPct >= st.hurdlePct" class="badge b-green" title="边际 ROI ≥ 门槛">≥ 门槛</span>
                  <span v-else class="badge b-gray" title="边际 ROI < 门槛">＜ 门槛</span>
                </td>
              </tr>
              <tr v-if="!shown.length && !st.tciRow"><td colspan="10" class="dim" style="padding:16px">
                {{ st.pricingLoading ? '正在读取估值参数…' : '没有符合条件的机会（可能预算过小，或估值参数全为 0）' }}
              </td></tr>
        </ShellTable>
        <div style="display:flex;align-items:center;gap:8px;margin-top:8px;flex-wrap:wrap">
          <button v-if="rankList.length > 12" class="btn" @click="st.setShowAllOpp(!st.showAllOpp)">
            {{ st.showAllOpp ? '收起，只看前 12' : `显示全部 ${rankList.length} 个机会` }}
          </button>
          <span class="sk-note">「边际 ROI」按这一块的增量股数计算；第 2 块起每块成本翻倍、ROI 减半。点击任意行看个股详情与块阶梯。
            TCI 置顶行是被动银行满额加成（不占主动股排名）：额外年化 = 含 TCI 银行年化 − 基础年化，单独 ROI = 额外年化 ÷ TCI 成本；点击该行可调存款 / 期限 / 加成。</span>
        </div>
      </template>

      <!-- 全部 35 只 -->
      <template v-else>
        <div v-if="st.seriesProgress" class="sk-info">
          正在补齐 Tornsy 日线 {{ st.seriesProgress.done }} / {{ st.seriesProgress.total }}（串行 ≥300ms，每天约 35 次；完成后本页指标才全）
        </div>
        <div v-else-if="st.seriesErr" class="sk-warn">{{ st.seriesErr }}（自身分位列先显示 —）</div>

        <ShellTable :shell="allShell">
              <tr v-for="r in allList" :key="r.stock.id" class="sk-row" @click="st.openDrawer(r.stock.id)">
                <td class="sticky-col">
                  <div class="sk-name">
                    <StockLogo :id="r.stock.id" :sym="r.stock.sym" />
                    <div class="sk-smeta">
                      <b>{{ r.stock.sym }}<span v-if="isHeld(r.stock.id)" class="badge b-blue" style="margin-left:4px;font-weight:600">持仓</span></b>
                      <span>{{ r.stock.name }}</span>
                    </div>
                  </div>
                </td>
                <td><span class="badge" :class="kindClassOf(r.parsed?.kind ?? 'perk', r.stock.passive)">{{ r.typeLabel }}</span></td>
                <td class="num sk-num">{{ r.stock.price.toFixed(2) }}</td>
                <td>
                  <div v-if="r.self" class="sk-mini-bar">
                    <div class="sk-bar"><div class="fill" :style="{ width: r.self.pctile.toFixed(0) + '%' }"></div></div>
                    <span class="sk-num">{{ r.self.pctile.toFixed(0) }}%</span>
                  </div>
                  <span v-else class="dim">—</span>
                </td>
                <td class="num sk-num" :class="r.self ? (r.self.gapPct <= 0 ? 'sk-c-green' : 'sk-c-red') : ''">
                  {{ r.self ? pctS(r.self.gapPct) : '—' }}
                </td>
                <td>
                  <span v-if="r.self" class="badge" :class="verdictClass(r.self.label)">{{ r.self.label }}</span>
                  <span v-else class="dim">—</span>
                </td>
                <td class="dim sk-wrap" style="max-width:170px">{{ effectOf(r.stock.id)?.cn ?? '—' }}</td>
              </tr>
              <tr v-if="!allList.length"><td colspan="7" class="dim" style="padding:16px">没有符合筛选条件的股票</td></tr>
        </ShellTable>
        <div class="sk-note" style="margin-top:6px">
          {{ allList.length }} / {{ st.allRows.length }} 只 · 默认按「自身 1 年分位」从低到高（相对自己的历史越便宜越靠前）。
          <b>估值只跟自己比</b>：近 1 年分位 / 较自身中位 / 自身估值来自该股自己的日线；本表只看「相对自己的历史贵还是便宜」，收益档 / ROI 见「机会排行」与「研究」个股详情。
        </div>
      </template>

      <div class="sk-foot">ROI 为按当前价与当前估值的静态测算，不是收益承诺；「≥ 门槛」表示这一块的边际 ROI 不低于你设定的机会成本。行情数据来自官方 /v2/torn/stocks{{ st.marketFresh ? '' : '（当前为缓存旧值，见顶部时间）' }}。</div>
    </template>
  </div>
</template>

<script setup lang="ts">
// 市场页签：机会排行（主动可估值股 × 第 1–3 块）+ 全部 35 只（自身历史估值视图）
// 口径：需求 §4.2 / §5.1 / §5.2 / §5.7；组件只读 store 的派生结果，不直接计算业务口径。
import { computed, ref, watch } from 'vue';
import { useRouter } from 'vue-router';
import ShellTable from '../../components/ShellTable.vue';
import { tableShell, type TableCol } from '../../lib/ui/tableShell';
import { useStocksStore, type StockFilter } from '../../lib/stores/stocks';
import { effectOf, TCI_STOCK_ID } from '../../lib/stocks';
import { kindClassOf, num, pctS, usd, verdictClass } from './format';
import StockLogo from './StockLogo.vue';

const emit = defineEmits<{ 'open-valuation': [] }>();
const st = useStocksStore();
const router = useRouter();

const FILTERS: { key: StockFilter; label: string }[] = [
  { key: 'all', label: '全部' },
  { key: 'active', label: '主动' },
  { key: 'passive', label: '被动' },
  { key: 'low', label: '自身低位 ≤20%' },
  { key: 'priced', label: '可估值' },
];

// ── 定宽表列契约（docs/common/UI布局规范.md §1）：列宽是常量，Σw = 迁移前的内联 min-width ──
// 机会排行表：10 列，Σw = 920（= 原 inline min-width:920px）；首列（#）冻结，横滚时保持可见
const RANK_COLS: TableCol[] = [
  { key: 'rank', label: '#', w: 54, group: 'basic', sticky: true },
  { key: 'stock', label: '股票', w: 150, group: 'basic' },
  { key: 'effect', label: '效果', w: 160, group: 'basic' },
  { key: 'block', label: '块', w: 92, group: 'basic' },
  { key: 'shares', label: '需买股数', w: 78, group: 'basic', cls: 'num' },
  { key: 'cost', label: '成本', w: 70, group: 'basic', cls: 'num' },
  { key: 'period', label: '每期收益（估值）', w: 102, group: 'basic', cls: 'num' },
  { key: 'annual', label: '年化', w: 70, group: 'basic', cls: 'num' },
  { key: 'roi', label: '边际 ROI', w: 74, group: 'basic', cls: 'num' },
  { key: 'hurdle', label: 'vs 门槛', w: 70, group: 'basic' },
];
const RANK_TIPS: Record<string, string> = {
  hurdle: '门槛 = 你设定的机会成本（手填或银行有效 APR）；ROI ≥ 门槛 表示这一块跑赢机会成本',
};
const rankShell = tableShell(RANK_COLS, { sortable: false, tips: RANK_TIPS });

// 全部 35 只表：7 列，Σw = 820（= 原 inline min-width:820px）；首列（股票）冻结
const ALL_COLS: TableCol[] = [
  { key: 'stock', label: '股票', w: 190, group: 'basic', sticky: true },
  { key: 'type', label: '类型', w: 90, group: 'basic' },
  { key: 'price', label: '现价', w: 72, group: 'basic', cls: 'num' },
  { key: 'pctile', label: '自身 1 年分位', w: 140, group: 'basic' },
  { key: 'gap', label: '较自身中位', w: 82, group: 'basic', cls: 'num' },
  { key: 'verdict', label: '自身估值', w: 76, group: 'basic' },
  { key: 'effect', label: '效果', w: 170, group: 'basic' },
];
const ALL_TIPS: Record<string, string> = {
  pctile: '当前价在自身近 250 个收盘价里的分位：越低 = 相对自己的历史越便宜',
  gap: '(现价 ÷ 自身近 250 日中位) − 1：负 = 比自己的中位便宜',
};
const allShell = tableShell(ALL_COLS, { sortable: false, tips: ALL_TIPS });

const gate = computed<'key' | 'loading' | 'error' | 'ok'>(() => {
  if (st.market.length > 0) return 'ok';
  if (st.marketErr === 'no-key' || st.marketErr === 'bad-key') return 'key';
  if (st.marketLoading || st.marketErr == null) return 'loading';
  return 'error';
});

const bankPillText = computed(() => (st.bankHurdle ? `${st.bankHurdle.effectiveAprPct.toFixed(2)}%` : '—'));
const bankPillTitle = computed(() => (st.bankHurdle
  ? `银行 ${st.bankHurdle.days} 天：基础 ${st.bankHurdle.baseRatePct}% ×（merit ${st.effectiveMerits}${st.effectiveHasTci ? ' · TCI' : ''}）= ${st.bankHurdle.effectiveAprPct.toFixed(2)}%`
  : '银行利率未取到（将回退手填门槛）'));

const budgetText = ref(st.config.budget != null ? usd(st.config.budget) : '');
watch(() => st.config.budget, (b) => { budgetText.value = b != null ? usd(b) : ''; });

function onManualThreshold(e: Event): void {
  const v = Number((e.target as HTMLInputElement).value);
  st.setThresholdMode('manual');
  if (Number.isFinite(v)) st.setManualThreshold(v);
}
function onBudget(e: Event): void {
  const raw = (e.target as HTMLInputElement).value.trim().toLowerCase().replace(/[$,]/g, '');
  const m = /^([0-9]*\.?[0-9]+)\s*([kmtb]?)$/.exec(raw);
  if (!m) {
    budgetText.value = st.config.budget != null ? usd(st.config.budget) : '';
    return;
  }
  const mult = ({ k: 1e3, m: 1e6, b: 1e9, t: 1e12 } as Record<string, number>)[m[2]] ?? 1;
  const v = parseFloat(m[1]) * mult;
  st.setBudget(Number.isFinite(v) && v > 0 ? v : null);
  budgetText.value = st.config.budget != null ? usd(st.config.budget) : '';
}

const rankList = computed(() => {
  const l = st.opportunities;
  const budget = st.config.budget;
  if (st.onlyAffordable && budget != null) return l.filter((o) => o.cost <= budget);
  return l;
});

/** TCI 银行满额加成行（置顶特殊行；口径在 store.tciScenario） */
const tci = computed(() => st.tciScenario);
const tciOk = computed(() => tci.value.ok && tci.value.selected != null);
const tciSummaryLine = computed(() => (tciOk.value
  ? `存款 ${usd(tci.value.deposit)} · ${tci.value.termDays} 天 · 加成 ${tci.value.bonusPct}%`
  : '银行利率或 TCI 行情未取到'));
const shown = computed(() => (st.showAllOpp ? rankList.value : rankList.value.slice(0, 12)));
const aboveCount = computed(() => rankList.value.filter((o) => o.roiPct >= st.hurdlePct).length);
const unvalued = computed(() => st.allRows.filter((r) => !r.stock.passive && r.grade === 'unvalued'));

const allList = computed(() => {
  let rows = st.allRows.slice();
  if (st.stockFilter === 'active') rows = rows.filter((r) => !r.stock.passive);
  else if (st.stockFilter === 'passive') rows = rows.filter((r) => r.stock.passive);
  else if (st.stockFilter === 'low') rows = rows.filter((r) => r.self != null && r.self.pctile <= 20);
  else if (st.stockFilter === 'priced') rows = rows.filter((r) => r.grade !== 'na' && r.grade !== 'unvalued');
  rows.sort((a, b) => {
    const pa = a.self ? a.self.pctile : 999;
    const pb = b.self ? b.self.pctile : 999;
    return pa - pb || a.stock.id - b.stock.id;
  });
  return rows;
});

function isHeld(id: number): boolean {
  return st.keyState === 'limited' && st.holdings.some((h) => h.id === id);
}
function goSettings(): void {
  void router.push('/settings');
}
</script>
