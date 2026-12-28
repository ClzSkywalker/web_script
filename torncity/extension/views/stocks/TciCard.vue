<template>
  <div class="sk-card sk-tci-card">
    <div class="sk-card-h">
      <span class="sk-card-t">
        <StockLogo :id="TCI_STOCK_ID" sym="TCI" />
        TCI · Torn City Investments
        <span class="badge b-purple" style="vertical-align:1px">被动 · 银行利息 +10%</span>
      </span>
      <span class="sk-card-s">{{ num(sc.requiredShares) }} 股 · 连续持有 7 天激活</span>
      <span class="sk-grow"></span>
      <span v-if="holdState.cls" class="badge" :class="holdState.cls">{{ holdState.label }}</span>
    </div>

    <div v-if="!sc.ok && reasonText" class="sk-warn" style="margin-bottom:8px">{{ reasonText }}</div>

    <!-- 参数条：完整模式可调；紧凑模式只读摘要 -->
    <div v-if="!compact" class="sk-tci-params">
      <span class="sk-ctl-lab">存款基数</span>
      <select class="in sk-tci-sel" :value="st.config.tci.depositMode" @change="onDepositMode">
        <option value="max">满额 $2b</option>
        <option value="oilRig">Oil Rig $3b</option>
        <option value="actual">我的当前定存{{ st.cityBank ? `（${usd(st.cityBank.principal)}）` : '' }}</option>
        <option value="manual">手填</option>
      </select>
      <input v-if="st.config.tci.depositMode === 'manual'" class="in sk-ctl-in wide sk-num" v-model="manualText"
        placeholder="如 2000000000 / 2b" @change="onManualDeposit">
      <span class="sk-ctl-lab" style="margin-left:4px">期限</span>
      <select class="in sk-tci-sel" :value="termValue" @change="onTerm">
        <option v-for="t in termOptions" :key="t.value" :value="t.value">{{ t.label }}</option>
        <option value="auto">自动（有效 APR 最高）</option>
      </select>
      <span class="sk-pill" title="在「估值参数」里改 Bank Interest merit 等级">Merit {{ st.effectiveMerits }}/10{{ st.meritAuto ? ' · 自动' : ' · 手填' }}</span>
      <span class="sk-pill" title="TCI 银行利息加成（Wiki / 社区口径 10%，未实测；可手填覆盖）">
        加成
        <input class="in sk-num sk-tci-bonus" type="number" min="0" max="100" step="0.5"
          :value="st.config.tci.bonusPct" @change="onBonus"> %
      </span>
    </div>
    <div v-else class="sk-tci-params">
      <span v-for="c in compactChips" :key="c" class="sk-pill" style="cursor:default">{{ c }}</span>
    </div>

    <div v-if="st.tciDepositFallback" class="sk-note" style="margin-bottom:6px">
      未取到「我的当前定存」（需 Limited key 的 user:money），已回落满额 $2b。
    </div>

    <template v-if="sc.ok && selected">
      <div class="sk-tci-grid">
        <div class="sk-kpi">
          <div class="k">满额银行年化（含 TCI）</div>
          <div class="v">{{ usd(selected.annualWithTci) }}</div>
          <div class="d">不含 TCI {{ usd(selected.annualBase) }} · 有效 APR {{ selected.aprBasePct.toFixed(2) }}% → {{ selected.aprWithTciPct.toFixed(2) }}%</div>
        </div>
        <div class="sk-kpi">
          <div class="k">TCI 带来的额外年化</div>
          <div class="v sk-c-green">+{{ usd(selected.extraAnnual) }}</div>
          <div class="d">{{ selected.days }} 天每期约 +{{ usd(selected.periodExtra) }}（基础每期 {{ usd(selected.periodBase) }}）</div>
        </div>
        <div class="sk-kpi">
          <div class="k">TCI 买入成本</div>
          <div class="v">{{ usd(sc.cost) }}</div>
          <div class="d">{{ num(sc.requiredShares) }} 股 × 现价 ${{ sc.price.toFixed(2) }}{{ holdingNote }}</div>
        </div>
        <div class="sk-kpi">
          <div class="k">TCI 单独 ROI（额外年化 ÷ 成本）</div>
          <div class="v">{{ sc.roiPct != null ? sc.roiPct.toFixed(2) + '%' : '—' }}<span v-if="sc.roiPct != null" class="dim" style="font-size:11px;font-weight:400"> / 年</span></div>
          <div class="d">
            {{ sc.paybackYears != null ? `静态回收期约 ${sc.paybackYears.toFixed(1)} 年` : '额外年化为 0，无法回收' }}
            · 仅算额外利息现金流
          </div>
        </div>
      </div>

      <div v-if="holdNote" class="sk-note" style="margin-top:6px">{{ holdNote }}</div>
      <div v-if="tciManualMismatch" class="sk-note" style="margin-top:2px;color:#fbbf24">{{ tciManualMismatch }}</div>

      <details v-if="!compact" class="sk-fold" style="margin-top:8px" open>
        <summary>各期限对比（{{ sc.terms.length }} 档）<span class="sub">当前 {{ sc.termDays }} 天{{ sc.termIsBest ? ' · 已是有效 APR 最高' : '' }}</span></summary>
        <div class="bd">
          <div class="sk-tci-tbl">
            <ShellTable :shell="shell" bare>
              <tr v-for="t in sc.terms" :key="t.days" :class="{ 'sk-tci-cur': t.days === selected.days }">
                <td>
                  <b>{{ t.days }} 天</b>
                  <span v-if="t.days === selected.days" class="badge b-blue" style="margin-left:3px">当前</span>
                  <span v-if="bestDay === t.days" class="badge b-green" style="margin-left:3px">最佳</span>
                  <div class="dim" style="font-size:10.5px">基础 APR {{ t.baseRatePct.toFixed(2) }}%</div>
                </td>
                <td class="num sk-num">{{ t.aprBasePct.toFixed(2) }}% → <b>{{ t.aprWithTciPct.toFixed(2) }}%</b></td>
                <td class="num sk-num">{{ usd(t.annualBase) }} → <b>{{ usd(t.annualWithTci) }}</b></td>
                <td class="num sk-num sk-c-green">+{{ usd(t.extraAnnual) }}</td>
              </tr>
            </ShellTable>
          </div>
        </div>
      </details>

      <div class="sk-note" style="margin-top:6px">
        口径：有效 APR = 基础 APR × (1 + 5% × Bank Interest merit) × (1 + TCI 加成 %)；利息按单利 = 本金 × 有效 APR × 天数 ÷ 365。
        满额上限 $2b（Oil Rig $3b）；TCI +10% 为 Wiki / 社区口径（未实测，可手填覆盖），被动加成需连续持有 7 天激活。
        ROI 只算额外利息现金流 ÷ TCI 成本，不含 TCI 股价波动、0.1% 买卖手续费与激活等待；已持有仍按现价市值口径列示。
      </div>
    </template>
  </div>
</template>

<script setup lang="ts">
// TCI 银行满额加成专项卡（纯展示 + 配置动作；计算全在 lib/stocks/tci.ts，经 store.tciScenario 派生）
// 口径：docs/股票/需求文档.md §5.1 TCI 专项 / §5.3 银行门槛；默认满额 $2b、90 天。
import { computed, ref, watch } from 'vue';
import ShellTable from '../../components/ShellTable.vue';
import { useStocksStore } from '../../lib/stores/stocks';
import { TCI_STOCK_ID, bestTciTerm } from '../../lib/stocks';
import { tableShell, type TableCol } from '../../lib/ui/tableShell';
import { num, usd } from './format';
import StockLogo from './StockLogo.vue';

defineProps<{ compact?: boolean }>();

const st = useStocksStore();
const sc = computed(() => st.tciScenario);
const selected = computed(() => sc.value.selected);
const bestDay = computed(() => {
  const t = sc.value.terms.length ? bestTciTerm(sc.value.terms) : null;
  return t ? t.days : null;
});

/** 期限对比表列定义（静态表）：Σ=472 ≈ 迁移前自动布局的自然宽度（金额不被截断） */
const COLS: TableCol[] = [
  { key: 'term', label: '期限', w: 84, group: 'basic' },
  { key: 'apr', label: '有效 APR（不含 → 含 TCI）', w: 156, group: 'basic', cls: 'num' },
  { key: 'annual', label: '满额年化（不含 → 含 TCI）', w: 152, group: 'basic', cls: 'num' },
  { key: 'extra', label: 'TCI 额外年化', w: 80, group: 'basic', cls: 'num' },
];
const shell = computed(() => tableShell(COLS, { sortable: false }));

const reasonText = computed(() => {
  switch (sc.value.reason) {
    case 'no-tci': return '行情里未取到 TCI 股票（需先加载 /v2/torn/stocks 行情）。';
    case 'no-bank': return '银行利率未取到（/v2/torn/bank），暂时无法计算满额年化；可稍后刷新重试。';
    case 'no-deposit': return '存款本金为 0，请填写有效的存款额。';
    default: return '';
  }
});

const holdState = computed<{ label: string; cls: string }>(() => {
  const h = st.tciHolding;
  if (h) {
    if (h.available && h.blocks > 0) return { label: '已持有 · 加成已激活', cls: 'b-green' };
    if (h.blocks > 0) return { label: `已持有 · 待激活 ${h.progress}/${h.stock.frequency} 天`, cls: 'b-gray' };
    return { label: `已持有 ${num(h.shares)} 股 · 未达门槛`, cls: 'b-gray' };
  }
  if (st.keyState === 'limited') return { label: '未持有 · 按现价测算', cls: 'b-gray' };
  return { label: '未读取持仓 · 按现价测算', cls: 'b-gray' };
});

const holdingNote = computed(() => {
  const h = st.tciHolding;
  if (!h) return '';
  if (h.available && h.blocks > 0) return ` · 已持有 ${num(h.shares)} 股（市值口径）`;
  return ` · 已持有 ${num(h.shares)} 股（尚未激活）`;
});

const holdNote = computed(() => {
  const h = st.tciHolding;
  if (!h) {
    return st.keyState === 'limited'
      ? '未持有 TCI：成本按「1,500,000 股 × 现价」测算；买入后需连续持有 7 天激活加成。'
      : '未读取持仓（需 Limited key 的 user:stocks）：成本按「1,500,000 股 × 现价」测算；实际持仓以游戏内为准。';
  }
  if (h.available && h.blocks > 0) return `已持有 ${num(h.shares)} 股，TCI 加成已激活；持仓成本/浮盈见「我的」持仓表。`;
  if (h.blocks > 0) return `已持有 ${num(h.shares)} 股，加成待激活（进度 ${h.progress}/${h.stock.frequency} 天）；激活前不享受 +${sc.value.bonusPct}%。`;
  return `已持有 ${num(h.shares)} 股，还差 ${num(Math.max(0, sc.value.requiredShares - h.shares))} 股达到激活门槛。`;
});

/** 实际持仓与手动勾选不一致时提醒（自动识别优先） */
const tciManualMismatch = computed(() => {
  if (st.hasTciActual == null || st.hasTciActual === st.config.hasTci) return '';
  return st.hasTciActual
    ? '实际持仓已激活 TCI：门槛计算已按「含 TCI」自动生效。'
    : '实际持仓未持有或未激活 TCI：门槛计算已按「不含 TCI」自动生效。';
});

const compactChips = computed(() => {
  const mode = st.config.tci.depositMode;
  const dep = mode === 'max' ? '满额 $2b'
    : mode === 'oilRig' ? 'Oil Rig $3b'
      : mode === 'actual' ? `当前定存 ${usd(sc.value.deposit)}`
        : `手填 ${usd(sc.value.deposit)}`;
  return [
    `存款 ${dep}`,
    `期限 ${sc.value.termDays || '—'} 天${sc.value.termIsBest ? ' · 最佳' : ''}`,
    `Merit ${st.effectiveMerits}/10`,
    `TCI 加成 ${sc.value.bonusPct}%`,
  ];
});

const termOptions = computed(() => sc.value.terms.map((t) => ({
  value: String(t.days),
  label: `${t.days} 天${t.days === bestDay.value ? ' · 最佳' : ''}`,
})));
const termValue = computed(() => {
  const want = st.config.tci.termDays;
  if (want != null && sc.value.terms.some((t) => t.days === want)) return String(want);
  return 'auto';
});

const manualText = ref(st.config.tci.depositManual != null ? String(st.config.tci.depositManual) : '');
watch(() => st.config.tci.depositManual, (v) => {
  manualText.value = v != null ? String(v) : '';
});

function onDepositMode(e: Event): void {
  const v = (e.target as HTMLSelectElement).value;
  st.setTciDepositMode(v === 'oilRig' || v === 'actual' || v === 'manual' ? v : 'max');
}

function onManualDeposit(e: Event): void {
  const raw = (e.target as HTMLInputElement).value.trim().toLowerCase().replace(/[$,]/g, '');
  const m = /^([0-9]*\.?[0-9]+)\s*([kmb]?)$/.exec(raw);
  if (!m) {
    manualText.value = st.config.tci.depositManual != null ? String(st.config.tci.depositManual) : '';
    return;
  }
  const mult = ({ k: 1e3, m: 1e6, b: 1e9 } as Record<string, number>)[m[2]] ?? 1;
  const v = parseFloat(m[1]) * mult;
  if (Number.isFinite(v) && v > 0) st.setTciDepositManual(Math.round(v));
}

function onTerm(e: Event): void {
  const v = (e.target as HTMLSelectElement).value;
  st.setTciTermDays(v === 'auto' ? null : Number(v));
}

function onBonus(e: Event): void {
  const input = e.target as HTMLInputElement;
  const v = Number(input.value);
  if (!Number.isFinite(v)) {
    input.value = String(st.config.tci.bonusPct);
    return;
  }
  st.setTciBonusPct(v);
  input.value = String(st.tciScenario.bonusPct);
}
</script>

<style scoped>
.sk-tci-card { container-type: inline-size; }
.sk-tci-params { display: flex; flex-wrap: wrap; align-items: center; gap: 6px 8px; margin-bottom: 8px; }
.sk-tci-sel { min-width: 0; padding: 2px 6px !important; height: 26px; }
.sk-tci-bonus { width: 52px; height: 20px; padding: 0 4px !important; }
.sk-tci-grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(150px, 1fr)); gap: 8px; }
.sk-tci-cur td { background: #1c2733; }
/* 表格走公共表格层（ShellTable）后表体在子组件里：样式类挂本组件的外壳 div，字号/内距用 :deep() 打到 table.emp */
.sk-tci-tbl { font-size: 11.5px; }
.sk-tci-tbl :deep(table.emp) { font-size: 11.5px; }
.sk-tci-tbl :deep(th), .sk-tci-tbl :deep(td) { padding: 4px 6px; }
.sk-tci-tbl :deep(td) { overflow-wrap: anywhere; }
.sk-tci-card .sk-card-t { display: inline-flex; align-items: center; gap: 6px; flex-wrap: wrap; }
/* 窄容器（抽屉 / 手机档）隐藏「满额年化」列。定宽表有 <colgroup>：display:none 会让后面的单元格串进前一个
   <col>（列宽错位，实测 Chrome），改用「<col> 宽 0 + 单元格 visibility:hidden」——列宽归零、内容不可见、
   列映射不变；表格 min-width 一并放开，免得留出一条空白列宽 */
@container (max-width: 520px) {
  .sk-tci-tbl :deep(col:nth-child(3)) { width: 0 !important; }
  .sk-tci-tbl :deep(table.emp) { min-width: 0 !important; }
  .sk-tci-tbl :deep(th:nth-child(3)), .sk-tci-tbl :deep(td:nth-child(3)) { visibility: hidden; }
}
</style>
