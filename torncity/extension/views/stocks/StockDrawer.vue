<template>
  <Teleport to="body">
    <div class="sk-drawer-mask" :class="{ on: open }" @click="st.closeDrawer()"></div>
    <aside class="sk-drawer" :class="{ on: open }" aria-label="股票详情">
      <template v-if="d">
        <!-- 头部：代码 / 类型 / 名称 / 现价 -->
        <div class="sk-d-head">
          <StockLogo :id="d.stock.id" :sym="d.stock.sym" />
          <div style="min-width:0;flex:1 1 auto">
            <div style="font-size:15px;font-weight:700;color:#fff">
              {{ d.stock.sym }}
              <span class="badge" :class="kindClassOf(d.parsed?.kind ?? 'perk', d.stock.passive)" style="vertical-align:2px">{{ typeLabel }}</span>
            </div>
            <div class="dim" style="font-size:11.5px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap">{{ d.stock.name }}</div>
          </div>
          <div style="text-align:right;flex-shrink:0">
            <div class="dim" style="font-size:10.5px">当前价</div>
            <div class="sk-num" style="font-size:17px;font-weight:700;color:#fff;line-height:1.2">${{ d.stock.price.toFixed(2) }}</div>
          </div>
          <button class="sk-d-close" aria-label="关闭" @click="st.closeDrawer()">×</button>
        </div>

        <!-- 基础信息：TCI 走银行满额加成专项卡；其余股票保持原四格 -->
        <TciCard v-if="d.stock.id === TCI_STOCK_ID" />
        <div v-else class="sk-d-kpis">
          <div class="sk-d-kpi">
            <div class="k">买入生效（第 1 块）</div>
            <div class="v sk-num">{{ num(d.stock.requirement) }} 股</div>
            <div class="d">总价 <b class="sk-num" style="color:#fff">{{ usd(cost1) }}</b>（现价 × 股数）
              <template v-if="d.stock.passive"> · 连续持有 {{ d.stock.frequency }} 天激活加成</template>
              <template v-else> · 之后每 {{ d.stock.frequency }} 天领一次</template>
            </div>
            <div v-if="holdingLine" class="d" style="margin-top:2px">{{ holdingLine }}</div>
          </div>

          <div class="sk-d-kpi">
            <div class="k">每期收益（估值）</div>
            <div class="v sk-num">{{ perText }}</div>
            <div class="d">{{ perKindText }}</div>
          </div>

          <div class="sk-d-kpi">
            <div class="k">年化收益（每期 × 365 / {{ d.stock.frequency }} 天）</div>
            <div class="v sk-num">{{ yieldInfo?.ok ? usd(yieldInfo.annual) : '—' }}</div>
            <div class="d">{{ yieldInfo?.ok ? `按第 1 块门槛股数折算` : (d.stock.passive ? '被动加成没有周期分红' : (yieldInfo?.status === 'unvalued' ? '需先填估值单价' : '—')) }}</div>
          </div>

          <div class="sk-d-kpi">
            <div class="k">第 1 块 ROI</div>
            <div class="v sk-num" :class="roiCls">
              {{ yieldInfo?.ok ? yieldInfo.roi1.toFixed(1) + '%' : '—' }}
              <span v-if="d.row" class="badge" :class="gradeClass(d.row.grade)" style="vertical-align:2px;margin-left:2px" :title="gradeTip">{{ gradeText(d.row.grade) }}</span>
            </div>
            <div class="d">
              <template v-if="yieldInfo?.ok">对照门槛 {{ st.hurdlePct.toFixed(1) }}%（A ≥1.25× · B 1.0–1.25× · C 0.75–1.0× · D &lt;0.75×）</template>
              <template v-else-if="d.stock.passive">功能股不排 ROI 榜：只看自身历史贵不贵 + perk 对你值不值</template>
              <template v-else-if="yieldInfo?.status === 'unvalued'">缺估值单价 → <a @click="emit('open-valuation')">去估值参数</a></template>
              <template v-else>—</template>
            </div>
          </div>
        </div>

        <!-- 效果 -->
        <div class="sk-d-sec">效果</div>
        <div style="font-size:13px;color:#e8edf2;font-weight:600">{{ effectText }}</div>
        <div v-if="effectNote" class="sk-note">{{ effectNote }}</div>
        <div class="sk-note">
          官方 description：<span style="font-family:ui-monospace,Menlo,Consolas,monospace">{{ d.parsed?.raw || '—' }}</span>
          <template v-if="d.stock.passive"> · 被动加成，没有周期分红</template>
          <template v-if="isManual"> · 该奖励不在官方物品目录，需在「估值参数」手填每期估值</template>
        </div>

        <!-- 我的持仓 -->
        <template v-if="d.holding">
          <div class="sk-d-sec">我的持仓</div>
          <div class="sk-note">
            持有 <b class="sk-num">{{ num(d.holding.shares) }}</b> 股 · {{ d.holding.blocks }} 块
            <template v-if="d.holding.avgCost != null"> · 买入均价 ${{ d.holding.avgCost.toFixed(2) }} · 浮盈亏 <b :class="d.holding.pnl >= 0 ? 'sk-c-green' : 'sk-c-red'">{{ pctS(d.holding.pnlPct) }}</b></template>
            <template v-else> · 成本未知（无买入流水）</template>
            <span v-if="d.holding.available && !d.stock.passive" class="badge b-yellow" style="margin-left:4px">可领</span>
            <span v-else-if="d.holding.available && d.stock.passive" class="badge b-green" style="margin-left:4px">加成已激活</span>
            <template v-if="d.holding.idleShares > 0"> · 闲置 {{ num(d.holding.idleShares) }} 股</template>
          </div>
        </template>

        <!-- 块阶梯（TCI 走上方专项卡的全期限对比，不显示块阶梯） -->
        <template v-if="d.stock.id !== TCI_STOCK_ID">
          <div class="sk-d-sec">块阶梯（第 1–3 块 · 每块都领同样的每期收益，成本翻倍、边际 ROI 减半）</div>
          <ShellTable :shell="shell" bare>
            <tr v-for="b in blocks" :key="b.n">
              <td class="sticky-col">
                第 {{ b.n }} 块
                <span v-if="b.held" class="badge b-blue" style="margin-left:3px">持有中</span>
                <span v-if="b.nextOne" class="badge b-blue" style="margin-left:3px">下一块</span>
              </td>
              <td class="num sk-num">{{ num(b.shares) }}</td>
              <td class="num sk-num">{{ num(b.cum) }}</td>
              <td class="num sk-num">{{ usd(b.cost) }}</td>
              <td class="num sk-num">{{ b.perText }}</td>
              <td class="num sk-num">{{ b.annualText }}</td>
              <td class="num sk-num">
                <b v-if="b.roi != null">{{ b.roi.toFixed(1) }}%</b>
                <span v-else class="dim">{{ d.stock.passive ? '—' : '需估值' }}</span>
              </td>
            </tr>
          </ShellTable>
          <div v-if="d.stock.passive" class="sk-note" style="margin-top:6px">被动股只能 1 块；第 2、3 块无收益，上表仅说明递增规则。功能价值因人而异，不参与跨股 ROI 排行。</div>
        </template>

        <!-- 自身历史估值 -->
        <div class="sk-d-sec">自身历史估值（只跟自己的过去比）</div>
        <template v-if="d.row?.self">
          <div class="sk-note">
            近 1 年分位 <b>{{ d.row.self.pctile.toFixed(0) }}%</b> · 较 1 年中位 <b :class="d.row.self.gapPct <= 0 ? 'sk-c-green' : 'sk-c-red'">{{ pctS(d.row.self.gapPct) }}</b>
            · <span class="badge" :class="verdictClass(d.row.self.label)">{{ d.row.self.label }}</span>
            <span class="dim"> 评分 {{ d.row.self.score >= 0 ? '+' : '' }}{{ d.row.self.score }}</span>
          </div>
          <div class="sk-note" style="margin-top:2px">
            RSI14 <b>{{ d.row.self.rsi14 != null ? d.row.self.rsi14.toFixed(0) : '—' }}</b>
            · 7 天偏离 <b :class="(d.row.self.dev7Pct ?? 0) >= 0 ? 'sk-c-red' : 'sk-c-green'">{{ pctS(d.row.self.dev7Pct) }}</b>
            · 距 250 日高点 <b class="sk-c-red">{{ pctS(d.row.self.ddFrom250HighPct) }}</b>
            <template v-if="d.stock.passive"> · 功能股不参与跨股 ROI 排行，只看这个 + perk 对你值不值</template>
          </div>
        </template>
        <div v-else class="sk-note">暂无日线（Tornsy 未取到 / 不足 30 根）。</div>

        <!-- 官方六窗口 -->
        <div class="sk-d-sec">价格位置（官方六窗口）</div>
        <template v-if="d.view.windows">
          <div v-for="w in d.view.windows" :key="w.window" class="sk-pos-row">
            <span class="lab">{{ w.label }}</span>
            <div class="sk-bar"><div class="fill" :style="{ width: w.posPct.toFixed(1) + '%' }"></div><div class="mark" :style="{ left: w.posPct.toFixed(1) + '%' }"></div></div>
            <span class="pos sk-num">{{ w.posPct.toFixed(0) }}%</span>
            <span class="chg sk-num">{{ pctS(w.changePct) }}</span>
          </div>
          <div class="sk-note">条为当前价在区间 [低, 高] 中的位置；右侧为区间涨跌。历史统计，不是预测。</div>
        </template>
        <div v-else class="sk-note">六窗口数据暂缺（打开抽屉时按需拉取 /v2/torn/{id}/stocks）。</div>

        <div class="sk-d-links">
          <button class="btn btn-pri" @click="openGame">游戏内交易 →</button>
          <button class="btn" @click="openExternal(tornsyChartUrl(d.stock.sym))">Tornsy 图表 ↗</button>
          <button class="btn" @click="openExternal(WEAV3R_STOCKS_URL)">weav3r ↗</button>
        </div>
        <div class="sk-foot">本页只读测算，不代你买卖。</div>
      </template>
    </aside>
  </Teleport>
</template>

<script setup lang="ts">
// 股票详情（公共抽屉）：从机会排行 / 全部 35 只 / 研究列表 / 我的持仓 点任意行都打开这一页。
// 内容：当前价 + 类型 → 基础信息四格（买入生效股数与总价 / 每期收益估值 / 年化 / 第 1 块 ROI）
//       → 效果 → 我的持仓 → 块阶梯 → 自身历史估值 → 官方六窗口 → 外链。
// 数据来自 store.drawer（纯函数合成）；估值缺失时给「去估值参数」入口（emit open-valuation）。
import { computed, onBeforeUnmount, watch } from 'vue';
import ShellTable from '../../components/ShellTable.vue';
import { useStocksStore } from '../../lib/stores/stocks';
import { blockShares, cumulativeShares, effectOf, kindLabel, MANUAL_VALUE_STOCK_IDS, TCI_STOCK_ID } from '../../lib/stocks';
import { tableShell, type TableCol } from '../../lib/ui/tableShell';
import {
  STOCKS_GAME_URL, WEAV3R_STOCKS_URL, gradeClass, gradeText, kindClassOf, num, openExternal, pctS, tornsyChartUrl, usd, verdictClass,
} from './format';
import StockLogo from './StockLogo.vue';
import TciCard from './TciCard.vue';

const emit = defineEmits<{ 'open-valuation': [] }>();
const st = useStocksStore();
const open = computed(() => st.drawerId != null);
const d = computed(() => st.drawer);

const typeLabel = computed(() => {
  const dv = d.value;
  if (!dv) return '';
  return dv.stock.passive ? '被动加成' : kindLabel(dv.parsed?.kind ?? 'perk');
});
const cost1 = computed(() => (d.value ? d.value.stock.requirement * d.value.stock.price : 0));

/** 收益相关派生（ok = 主动可估值；passive = 功能股；unvalued = 缺估值） */
const yieldInfo = computed(() => {
  const dv = d.value;
  if (!dv) return null;
  const y = dv.view.yield;
  if (y.status === 'ok') {
    const annual = y.perShareAnnual * dv.stock.requirement;
    const per = (annual * dv.stock.frequency) / 365;
    return { ok: true as const, roi1: y.roi1Pct, annual, per };
  }
  return { ok: false as const, status: y.status };
});

const perText = computed(() => {
  const yi = yieldInfo.value;
  if (!yi) return '—';
  if (yi.ok) return usd(yi.per);
  return yi.status === 'passive' ? '—' : '需估值';
});

const perKindText = computed(() => {
  const dv = d.value;
  if (!dv) return '';
  if (dv.stock.passive) return '被动加成 · 无周期分红';
  const kind = dv.parsed?.kind ?? 'perk';
  const src: Record<string, string> = {
    cash: '现金 · 每期直接进手上现金',
    item: '物品（按官方估值 / 回收价，或手填每期估值）',
    points: '点数 × 点数市场单价',
    energy: '数量 × 自填能量单价',
    nerve: '数量 × 自填神经单价',
    happy: '数量 × 自填快乐单价',
    perk: '加成（不折算金额）',
  };
  const yi = yieldInfo.value;
  if (yi && !yi.ok && yi.status === 'unvalued') return `${src[kind] ?? ''} · 缺估值单价 → 去「估值参数」填`;
  return `每 ${dv.stock.frequency} 天 · ${src[kind] ?? ''}`;
});

const roiCls = computed(() => {
  const yi = yieldInfo.value;
  if (!yi || !yi.ok) return '';
  const g = d.value?.row?.grade;
  if (g === 'A' || g === 'B') return 'sk-c-green';
  if (g === 'C') return 'sk-c-yellow';
  return 'sk-c-red';
});
const gradeTip = computed(() => {
  const g = d.value?.row?.grade;
  if (g === 'A') return '边际 ROI ≥ 1.25 × 门槛';
  if (g === 'B') return '边际 ROI 1.0–1.25 × 门槛';
  if (g === 'C') return '边际 ROI 0.75–1.0 × 门槛（临界）';
  if (g === 'D') return '边际 ROI < 0.75 × 门槛';
  if (g === 'na') return '功能股：不参与跨股 ROI 排行';
  return '需先在「估值参数」填估值';
});

const holdingLine = computed(() => {
  const h = d.value?.holding;
  if (!h) return '';
  if (h.stock.passive) {
    return h.blocks > 0 ? `已持有 ${num(h.shares)} 股 · 加成已激活` : `已持有 ${num(h.shares)} 股 · 还差 ${num(h.next?.needShares ?? 0)} 股激活`;
  }
  if (!h.next) return `已持有 ${h.blocks} 块（${num(h.shares)} 股）`;
  return `已持有 ${h.blocks} 块 · 下一块（第 ${h.blocks + 1} 块）需再买 ${num(h.next.needShares)} 股 / ${usd(h.next.cost)}`;
});

const effectText = computed(() => {
  const dv = d.value;
  if (!dv) return '';
  return effectOf(dv.stock.id)?.cn ?? dv.parsed?.raw ?? '—';
});
const effectNote = computed(() => {
  const dv = d.value;
  return dv ? (effectOf(dv.stock.id)?.note ?? '') : '';
});
const isManual = computed(() => (d.value ? MANUAL_VALUE_STOCK_IDS.includes(d.value.stock.id) : false));

/** 块阶梯表列定义（静态表）：Σ=522 ≈ 迁移前自动布局的自然宽度（数字不压缩），抽屉内横滚、块列冻结 */
const COLS: TableCol[] = [
  { key: 'block', label: '块', w: 102, group: 'basic', sticky: true },
  { key: 'add', label: '增量股数', w: 76, group: 'basic', cls: 'num' },
  { key: 'cum', label: '累计股数', w: 76, group: 'basic', cls: 'num' },
  { key: 'cost', label: '总价（成本）', w: 82, group: 'basic', cls: 'num' },
  { key: 'per', label: '每期收益', w: 64, group: 'basic', cls: 'num' },
  { key: 'annual', label: '年化', w: 62, group: 'basic', cls: 'num' },
  { key: 'roi', label: '边际 ROI', w: 60, group: 'basic', cls: 'num' },
];
const shell = computed(() => tableShell(COLS, { sortable: false }));

const blocks = computed(() => {
  const dv = d.value;
  if (!dv) return [];
  const s = dv.stock;
  const yi = yieldInfo.value;
  const ok = !!(yi && yi.ok);
  const held = dv.holding;
  return [1, 2, 3].map((n) => {
    const shares = blockShares(s.requirement, n);
    const cum = cumulativeShares(s.requirement, n);
    const cost = shares * s.price;
    const roi = ok ? yi.roi1 / Math.pow(2, n - 1) : null;
    return {
      n, shares, cum, cost,
      perText: ok ? usd(yi.per) : (s.passive ? '—' : '需估值'),
      annualText: ok ? usd(yi.annual) : '—',
      roi,
      held: !!held && !s.passive && held.blocks === n,
      nextOne: !!held && !s.passive && held.blocks + 1 === n,
    };
  });
});

function openGame(): void {
  openExternal(STOCKS_GAME_URL);
}

function onKey(e: KeyboardEvent): void {
  if (e.key === 'Escape') st.closeDrawer();
}
watch(open, (v) => {
  if (v) document.addEventListener('keydown', onKey);
  else document.removeEventListener('keydown', onKey);
});
onBeforeUnmount(() => document.removeEventListener('keydown', onKey));
</script>
