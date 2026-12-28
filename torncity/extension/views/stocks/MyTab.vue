<template>
  <div class="sk-tab-body">
    <!-- 未判定完 / 读取中 -->
    <div v-if="st.keyState === 'unknown'" class="sk-card" style="text-align:center;padding:24px 16px">
      <span class="dim">正在读取持仓…</span>
    </div>

    <!-- 无 key -->
    <div v-else-if="st.keyState === 'none'" class="sk-card" style="text-align:center;padding:28px 16px">
      <div style="font-size:14px;font-weight:700;color:#fff;margin-bottom:6px">先配置 API Key</div>
      <div class="sk-note" style="max-width:420px;margin:0 auto 12px">
        查看持仓需要 <b>Limited</b> 及以上权限的 Key（user:stocks）。未配置时可以先去
        <a @click="st.setTab('guide')">指南</a> 或（配置 Public 后）看 <a @click="st.setTab('market')">市场</a>。
      </div>
      <button class="btn btn-pri" @click="goSettings">去设置页填 Key</button>
    </div>

    <!-- 仅 Public -->
    <div v-else-if="st.keyState === 'public'" class="sk-card" style="padding:28px 16px;text-align:center">
      <div style="font-size:14px;font-weight:700;color:#fff;margin-bottom:6px">「我的持仓」需要 Limited Key（user:stocks）</div>
      <div class="sk-note" style="max-width:460px;margin:0 auto 12px">
        当前 Key 读不到个人持仓（权限不足）。你仍然可以使用
        <a @click="st.setTab('market')">市场机会排行</a> 与 <a @click="st.setTab('research')">价格研究</a>；
        要查看持仓，请到设置页换成 Limited Access Key。
        <template v-if="st.holdingsErr && st.holdingsErr !== 'no-access'"><br>（错误：{{ st.holdingsErr }}）</template>
      </div>
      <button class="btn btn-pri" @click="goSettings">去设置页升级 Key</button>
    </div>

    <!-- 其他错误 -->
    <div v-else-if="st.keyState === 'error'" class="sk-card">
      <div class="sk-warn">持仓读取失败：{{ st.holdingsErr }}</div>
      <button class="btn" :disabled="st.holdingsLoading" @click="st.loadHoldings(true)">重试</button>
    </div>

    <template v-else>
      <div v-if="st.walletErr" class="sk-warn" style="margin-bottom:8px">钱包 / 定存读取失败：{{ st.walletErr }}（推荐卡不显示「现金够」）</div>

      <div v-if="st.summary.claimable.length" class="sk-info" style="display:flex;align-items:center;gap:8px;flex-wrap:wrap">
        <b>{{ st.summary.claimable.map((s) => s.sym).join('、') }} 有分红可领</b>
        <span class="sk-grow"></span>
        <button class="btn btn-sm btn-pri" @click="openGame">去游戏领取 →</button>
      </div>

      <div v-if="st.holdingsLoading" class="sk-note" style="margin-bottom:6px">更新中…</div>

      <div class="sk-grid4" style="margin-bottom:10px">
        <div class="sk-kpi"><div class="k">持仓市值</div><div class="v">{{ usd(st.summary.marketValue) }}</div><div class="d">按现价 × 股数</div></div>
        <div class="sk-kpi"><div class="k">买入成本</div><div class="v">{{ st.summary.costUnknown ? '—' : usd(st.summary.cost) }}</div><div class="d">按买入流水（未扣已卖出）</div></div>
        <div class="sk-kpi"><div class="k">浮动盈亏</div>
          <div class="v" :class="st.summary.pnl >= 0 ? 'g' : 'r'">{{ pctS(st.summary.pnlPct) }}</div>
          <div class="d">{{ st.summary.costUnknown ? '成本未知' : pctS(st.summary.pnl, 0).replace('%', '') === '—' ? '—' : (st.summary.pnl >= 0 ? '+' : '-') + usd(Math.abs(st.summary.pnl)) }}</div></div>
        <div class="sk-kpi"><div class="k">年化分红（估）</div><div class="v b">{{ usd(st.summary.annualEst) }}</div>
          <div class="d">组合 ROI {{ st.summary.comboRoiPct.toFixed(1) }}% · 按买入成本{{ st.tciHolding ? ' · 不含 TCI 加成' : '' }}</div></div>
      </div>

      <!-- TCI 银行满额加成专项（单独口径，不并入上方主动分红年化 / 组合 ROI） -->
      <TciCard v-if="st.tciHolding" compact />

      <!-- 下一步买什么 -->
      <div class="sk-card" style="margin-bottom:10px">
        <div class="sk-card-h">
          <span class="sk-card-t">下一步买什么
            <span class="sk-card-s">按你的实际持仓算「下一块」的边际 ROI · 可用现金 {{ st.wallet != null ? usd(st.wallet) : '未知' }} · 门槛 {{ st.hurdlePct.toFixed(1) }}%</span>
          </span>
          <span class="sk-grow"></span>
          <button class="btn btn-sm" @click="st.setTab('market')">看全部机会 →</button>
        </div>
        <div v-if="!st.holdings.length" class="sk-note">你还没有股票。先看机会排行，或到「全部 35 只」看每只股票的自身历史估值。</div>
        <template v-else>
          <div v-if="!topPicks.length" class="sk-note">当前没有可估值的主动股候选（先在「估值参数」里填估值）。</div>
          <template v-else>
            <div v-if="noPickAbove" class="sk-warn" style="margin-bottom:8px">前 5 名全部低于门槛：当前没有跑赢门槛的机会，优先考虑存银行或提高预算。</div>
            <ShellTable :shell="pickShell" bare>
                  <tr v-for="(p, i) in topPicks" :key="p.stock.id" class="sk-row" :class="{ dim: p.roiPct < st.hurdlePct }"
                    @click="st.openDrawer(p.stock.id)">
                    <td class="sk-rank sticky-col">{{ i + 1 }}</td>
                    <td>
                      <div class="sk-name"><StockLogo :id="p.stock.id" :sym="p.stock.sym" />
                        <div class="sk-smeta"><b>{{ p.stock.sym }}</b><span>{{ p.stock.name }}</span></div></div>
                    </td>
                    <td class="sk-wrap">
                      {{ p.from }}
                      <span v-if="p.idleShares > 0" class="dim" style="display:block;font-size:10.5px">含闲置 {{ num(p.idleShares) }} 股，只需补缺口</span>
                    </td>
                    <td class="num sk-num">{{ num(p.needShares) }}</td>
                    <td class="num sk-num">{{ usd(p.cost) }}</td>
                    <td class="num sk-num"><b>{{ p.roiPct.toFixed(1) }}%</b></td>
                    <td>
                      <span class="badge" :class="p.roiPct >= st.hurdlePct ? 'b-green' : 'b-gray'">{{ p.roiPct >= st.hurdlePct ? '≥ 门槛' : '＜ 门槛' }}</span>
                      <span v-if="st.wallet != null" class="badge" :class="p.affordable ? 'b-blue' : 'b-gray'" style="margin-left:3px">{{ p.affordable ? '现金够' : '现金不足' }}</span>
                    </td>
                  </tr>
            </ShellTable>
          </template>
          <div class="sk-note" style="margin-top:6px">
            只列可估值主动股里边际 ROI 最高的 5 个；已持有的按「下一块」的增量股数算（闲置股只需补缺口），未持有的按第 1 块。
            可用现金取自 /user/money 的 wallet；低于门槛的淡显。被动功能股不进这里（去「全部 35 只」看自身历史估值）。
          </div>
        </template>
      </div>

      <!-- 持仓表 -->
      <ShellTable :shell="holdShell">
            <tr v-for="h in st.holdingRows" :key="h.stock.id" class="sk-row" @click="st.openDrawer(h.stock.id)">
              <td class="sticky-col">
                <div class="sk-name"><StockLogo :id="h.stock.id" :sym="h.stock.sym" />
                  <div class="sk-smeta"><b>{{ h.stock.sym }}</b><span>{{ h.stock.frequency }} 天 · {{ h.stock.passive ? '被动加成' : kindLabel(h.parsed?.kind ?? 'perk') }}</span></div></div>
              </td>
              <td class="num sk-num">{{ num(h.shares) }}
                <div v-if="h.idleShares > 0" class="dim" style="font-size:10.5px">闲置 {{ num(h.idleShares) }} 股</div></td>
              <td class="num sk-num">{{ h.blocks }} 块</td>
              <td class="num sk-num">{{ usd(h.marketValue) }}</td>
              <td class="sk-wrap">
                <template v-if="h.next">
                  <template v-if="h.stock.passive">再买 <b class="sk-num">{{ num(h.next.needShares) }}</b> 股（{{ usd(h.next.cost) }}）激活加成</template>
                  <template v-else>再买 <b class="sk-num">{{ num(h.next.needShares) }}</b> 股 · {{ usd(h.next.cost) }} · 边际 ROI
                    <b v-if="h.next.roiPct != null" class="sk-c-green">{{ h.next.roiPct.toFixed(1) }}%</b><span v-else class="dim">需估值</span>
                  </template>
                </template>
                <span v-else class="dim">{{ h.stock.passive ? '已达标' : '已是最大块 / 无下一块' }}</span>
              </td>
              <td>
                <template v-if="h.available && !h.stock.passive"><span class="badge b-yellow">可领</span></template>
                <template v-else-if="h.stock.passive && h.available"><span class="badge b-green">加成已激活</span></template>
                <template v-else-if="!h.stock.passive">
                  <span class="badge b-gray">进度 {{ h.progress }}/{{ h.stock.frequency }} · 还差 {{ Math.max(0, h.stock.frequency - h.progress) }} 天</span>
                </template>
                <template v-else><span class="badge b-gray">待激活 {{ h.progress }}/{{ h.stock.frequency }} 天</span></template>
                <span v-if="nearNext(h)" class="badge b-blue" style="margin-left:3px">接近下一块</span>
              </td>
            </tr>
            <tr v-if="!st.holdingRows.length"><td colspan="6" class="dim" style="padding:16px">暂无持仓</td></tr>
      </ShellTable>
      <div class="sk-note" style="margin-top:6px">
        进度来自 /v2/user/stocks 的 bonus.progress（本轮已过天数）/ frequency；还差 (frequency − progress) 天。
        持仓拉取于 {{ holdingsTime }}（渲染时区）。
      </div>

      <details class="sk-fold" style="margin-top:10px">
        <summary>买入流水 <span class="sub">来自 transactions（只含买入；卖出来自日志，P1）· {{ txRows.length }} 笔</span></summary>
        <div class="bd">
          <div v-if="!txRows.length" class="sk-note">暂无买入流水</div>
          <ShellTable v-else :shell="txShell" bare>
                <tr v-for="t in txRows" :key="t.key">
                  <td><b>{{ t.sym }}</b> <span class="dim" style="font-size:11px">{{ t.name }}</span></td>
                  <td class="sk-num">{{ t.date }}</td>
                  <td class="num sk-num">{{ num(t.shares) }}</td>
                  <td class="num sk-num">{{ t.price.toFixed(2) }}</td>
                  <td class="num sk-num">{{ usd(t.amount) }}</td>
                </tr>
          </ShellTable>
        </div>
      </details>

      <div class="sk-foot">持仓与分红的「可领」状态为只读展示；领取分红、买卖股票请在游戏内自行操作。本页为只读测算，不构成投资建议。</div>
    </template>
  </div>
</template>

<script setup lang="ts">
// 我的页签：可领条 → 汇总 4 卡 → 下一步买什么（前 5）→ 持仓表 → 买入流水（折叠）
// 口径：需求 §4.3 / §5.2 / §5.5；key 降级见 §7。仅读 store，不直接发请求。
import { computed } from 'vue';
import { useRouter } from 'vue-router';
import ShellTable from '../../components/ShellTable.vue';
import { tableShell, type TableCol } from '../../lib/ui/tableShell';
import { useStocksStore } from '../../lib/stores/stocks';
import { kindLabel } from '../../lib/stocks';
import type { HoldingView } from '../../lib/stocks';
import { fmtDateTimeAuto, fmtClock } from '../../lib/utils/format';
import { STOCKS_GAME_URL, num, openExternal, pctS, usd } from './format';
import StockLogo from './StockLogo.vue';
import TciCard from './TciCard.vue';

const st = useStocksStore();
const router = useRouter();

const topPicks = computed(() => st.picks.slice(0, 5));
const noPickAbove = computed(() => topPicks.value.length > 0 && topPicks.value.every((p) => p.roiPct < st.hurdlePct));

// ── 定宽表列契约（docs/common/UI布局规范.md §1）：列宽是常量，Σw = 迁移前的内联 min-width ──
// 下一步买什么：7 列，Σw = 720（= 原 inline min-width:720px）；首列（#）冻结，横滚时保持可见
const PICK_COLS: TableCol[] = [
  { key: 'rank', label: '#', w: 34, group: 'basic', sticky: true },
  { key: 'stock', label: '股票', w: 160, group: 'basic' },
  { key: 'mine', label: '你的情况', w: 180, group: 'basic' },
  { key: 'need', label: '需再买股数', w: 88, group: 'basic', cls: 'num' },
  { key: 'cost', label: '成本', w: 72, group: 'basic', cls: 'num' },
  { key: 'roi', label: '边际 ROI', w: 76, group: 'basic', cls: 'num' },
  { key: 'verdict', label: '结论', w: 110, group: 'basic' },
];
const pickShell = tableShell(PICK_COLS, { sortable: false });

// 持仓表：6 列，Σw = 820（= 原 inline min-width:820px）；首列（股票）冻结
const HOLD_COLS: TableCol[] = [
  { key: 'stock', label: '股票', w: 200, group: 'basic', sticky: true },
  { key: 'shares', label: '股数', w: 92, group: 'basic', cls: 'num' },
  { key: 'blocks', label: '当前块数', w: 72, group: 'basic', cls: 'num' },
  { key: 'value', label: '市值', w: 76, group: 'basic', cls: 'num' },
  { key: 'next', label: '下一块', w: 230, group: 'basic' },
  { key: 'status', label: '状态', w: 150, group: 'basic' },
];
const holdShell = tableShell(HOLD_COLS, { sortable: false });

// 买入流水：5 列，Σw = 560（= 原 inline min-width:560px）
const TX_COLS: TableCol[] = [
  { key: 'stock', label: '股票', w: 200, group: 'basic' },
  { key: 'date', label: '时间', w: 124, group: 'basic' },
  { key: 'shares', label: '股数', w: 76, group: 'basic', cls: 'num' },
  { key: 'price', label: '买入价', w: 70, group: 'basic', cls: 'num' },
  { key: 'amount', label: '金额', w: 90, group: 'basic', cls: 'num' },
];
const txShell = tableShell(TX_COLS, { sortable: false });

const holdingsTime = computed(() => (st.holdingsAt ? fmtClock(st.holdingsAt / 1000, 0) + ' TCT' : '—'));

/** 接近下一块：离下一块还差 < 10% 的该块增量股数（需求 §4.3 状态列） */
function nearNext(h: HoldingView): boolean {
  if (!h.next || h.stock.passive || !(h.stock.requirement > 0)) return false;
  const increment = h.stock.requirement * Math.pow(2, h.blocks);
  return increment > 0 && h.next.needShares <= increment * 0.1;
}

interface TxRow { key: string; sym: string; name: string; date: string; shares: number; price: number; amount: number; ts: number }
const txRows = computed<TxRow[]>(() => {
  const out: TxRow[] = [];
  for (const u of st.holdings) {
    const s = st.market.find((m) => m.id === u.id);
    if (!s) continue;
    for (const t of u.transactions) {
      out.push({ key: `${t.id}-${t.timestamp}`, sym: s.sym, name: s.name, date: fmtDateTimeAuto(t.timestamp), shares: t.shares, price: t.price, amount: t.shares * t.price, ts: t.timestamp });
    }
  }
  return out.sort((a, b) => b.ts - a.ts);
});

function goSettings(): void {
  void router.push('/settings');
}
function openGame(): void {
  openExternal(STOCKS_GAME_URL);
}
</script>
