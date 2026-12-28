<template>
  <div class="sk-tab-body">
    <div class="sk-flow">
      <span class="st"><b>1</b>解锁 Stock Ticker</span><span class="ar">→</span>
      <span class="st"><b>2</b>看银行门槛</span><span class="ar">→</span>
      <span class="st"><b>3</b>选机会（含追加块）</span><span class="ar">→</span>
      <span class="st"><b>4</b>游戏内买入</span><span class="ar">→</span>
      <span class="st"><b>5</b>每天看可领</span><span class="ar">→</span>
      <span class="st"><b>6</b>到期领取</span><span class="ar">→</span>
      <span class="st"><b>7</b>需要时卖</span>
    </div>

    <details class="sk-fold" open>
      <summary>一、先看懂：股票市场有两条收益线 <span class="sub">别把两件事混在一起</span></summary>
      <div class="bd">
        <div class="sk-grid2">
          <div class="sk-subcard">
            <h5>价差（投机）</h5>
            <p>低买高卖赚差价。股价每分钟变，长期年均约 +10% 但不保证，个别可能剧烈波动。</p>
            <p class="dim">没有财报、没有市盈率；只适合拿「亏得起」的钱玩价差。</p>
          </div>
          <div class="sk-subcard">
            <h5>收益块（分红 / 被动加成）</h5>
            <p>持股达到门槛：<b>主动</b> 每 7 / 31 天领一次分红；<b>被动</b> 连续持有 7 天激活一个加成。</p>
            <p class="dim">收益相对确定，但钱被锁在股票里——好处是股票不能被抢、随时能卖（0.1% 手续费）。</p>
          </div>
        </div>
      </div>
    </details>

    <details class="sk-fold" open>
      <summary>二、交易规则速记 <span class="sub">这些数字决定了你什么时候能买、要花多少钱</span></summary>
      <div class="bd">
        <div class="sk-tiles">
          <div class="sk-tile"><div class="tt">解锁成本</div><div class="tv">Stock Ticker · 50 点</div><div class="td">Points Building 购买，一次性</div></div>
          <div class="sk-tile"><div class="tt">买入 / 卖出税</div><div class="tv">买 0 · 卖 0.1%</div><div class="td">卖 $1,000,000 收 $1,000</div></div>
          <div class="sk-tile"><div class="tt">变价频率</div><div class="tv">每分钟一次</div><div class="td">约 :57 起几秒 PRICE UPDATING，可能要求按新价重新确认</div></div>
          <div class="sk-tile"><div class="tt">不能交易的状态</div><div class="tv">医院 / 监狱 / 旅行中</div><div class="td">被攻击时可买；濒死（unconscious）不可</div></div>
          <div class="sk-tile"><div class="tt">卖出扣哪一笔</div><div class="tv">最新一笔买入</div><div class="td">后进先出；持仓可合并为单一仓位（均价）</div></div>
          <div class="sk-tile"><div class="tt">玩家间转让</div><div class="tv">不支持</div><div class="td">全部走市场即时成交</div></div>
          <div class="sk-tile"><div class="tt">分红领取</div><div class="tv">手动 · 24 小时内</div><div class="td">成熟后不领不会丢，但下一轮少推进一天</div></div>
          <div class="sk-tile"><div class="tt">记录在哪</div><div class="tv">个人统计 · investments</div><div class="td">盈亏与手续费可查，别人看不到</div></div>
        </div>
      </div>
    </details>

    <details class="sk-fold" open>
      <summary>三、价格怎么动 <span class="sub">官方口径：挂钩现实同行业股票、每分钟变价</span></summary>
      <div class="bd">
        <ul class="sk-ul">
          <li>官方（Chedburn）：价格每分钟变动一次，<b>基于现实世界同行业股票</b>；不会公开更多细节。</li>
          <li><b>长期年均期望约 +10%，但不保证</b>；个别股票可能一个月翻倍，也可能大幅下跌。</li>
          <li>没有财报、没有市盈率，也没有「内在价值」——所以「现在贵不贵」只能看它<b>相对自己的历史</b>（见「研究」页的自身历史估值）。</li>
        </ul>
      </div>
    </details>

    <details class="sk-fold" open>
      <summary>四、收益块怎么算 <span class="sub">被动 vs 主动 · 递增公式 · 领取规则</span></summary>
      <div class="bd">
        <ShellTable :shell="guideShell" style="margin-bottom:8px">
              <tr><td class="dim">激活方式</td><td class="sk-wrap">持股 ≥ 门槛，<b>连续 7 天</b></td><td class="sk-wrap">持股 ≥ 门槛，每 <b>7 / 31 天</b>领一次</td></tr>
              <tr><td class="dim">能不能多块</td><td class="sk-wrap">只能 1 块，多买无效</td><td class="sk-wrap">可以多块，每加一块成本翻倍</td></tr>
              <tr><td class="dim">失去条件</td><td class="sk-wrap">跌破门槛失效，要重新等 7 天</td><td class="sk-wrap">跌破门槛断当前周期；卖后再买回会重置进度</td></tr>
              <tr><td class="dim">例子</td><td class="sk-wrap">TCI 银行利息 +10% · WSU 课程时间 −10% · SYS 防火墙</td><td class="sk-wrap">TSB $50m/31 天 · MCS 100 能量/7 天（上限 10 块） · SYM Drug Pack/7 天</td></tr>
        </ShellTable>
        <div class="sk-formula">第 n 块增量股数 = requirement × 2^(n−1)　　累计股数 = requirement × (2^n − 1)</div>
        <div class="sk-ladder">
          <span class="lb">第 1 块<b>2,000,000 股</b>累计 2m</span><span class="ar">→</span>
          <span class="lb">第 2 块<b>+4,000,000 股</b>累计 6m</span><span class="ar">→</span>
          <span class="lb">第 3 块<b>+8,000,000 股</b>累计 14m</span>
          <span class="dim" style="font-size:11.5px;margin-left:6px">以 FHG 为例（每块都领 1 张 FHC/周，ROI 逐块减半）</span>
        </div>
        <ul class="sk-ul">
          <li>进度按 <b>每天 00:00 TCT 的 cron</b> 推进；成熟后必须手动领，领完下一轮才重新计时。</li>
          <li>多块一次全领（4 块 MCS = 一次 400 能量）；能量 / 快乐<b>超过上限会浪费</b>。</li>
          <li>已有进度后再加买块<b>不重置</b>当前周期（先按旧块数结算，下一轮按新块数）；但卖掉再买回会重置。</li>
          <li>MCS 是唯一有上限的（10 块 = 1000 能量）；现金分红领出来直接进<b>手上现金</b>（可被抢）。</li>
        </ul>
      </div>
    </details>

    <details class="sk-fold">
      <summary>五、35 只股票的效果总表 <span class="sub">类型 · 周期 · 门槛 · 效果（含中文说明）</span></summary>
      <div class="bd">
        <p class="sk-note">每只股票的收益类型（现金 / 物品 / 点数 / 能量 · 神经 · 快乐 / 被动加成）、门槛股数、周期与中文效果，都在「市场 → 全部 35 只」里；那边同时给出<b>自身历史估值</b>（只跟自己的过去比）。</p>
        <button class="btn" @click="goAllStocks">看全部 35 只总表 →</button>
      </div>
    </details>

    <details class="sk-fold">
      <summary>六、和银行比：银行是你的门槛（hurdle） <span class="sub">收益块年化 ≤ 银行有效 APR 就不值得为收益买</span></summary>
      <div class="bd">
        <ul class="sk-ul">
          <li>银行是<b>无风险</b>的基准：先把银行存满（上限 $2b；Fat Cat / 10★ 石油钻井 $3b），点满 Bank Interest merit。</li>
          <li>有效 APR = 各期限基础 APR × (1 + 5% × merit 等级)（持有 TCI 再 ×1.1，社区口径）。本页顶部会实时算给你。</li>
          <li><b>低于银行有效 APR 的收益块，不建议为收益买</b>；它们可能仍值得为功能（perk）买，那是另一回事。</li>
          <li>私有岛出租（社区估算约 19%）是另一条分界线：银行之下、私岛之上的块，是银行存满后的第二顺位。</li>
        </ul>
      </div>
    </details>

    <details class="sk-fold">
      <summary>七、相关 merit 与个人统计 <span class="sub">以游戏内当前为准（2021 攻略口径）</span></summary>
      <div class="bd">
        <ul class="sk-ul">
          <li>Moneybags（股票投入 $100,000,000）· Stock Analyst（市场成功）</li>
          <li>City Slicker / Tendies / Diamond Hands：单笔卖出盈利 $10m / $100m / $1b</li>
          <li>Bullish（累计盈利 $1b）· Stonks / Bearish（单笔 / 累计亏损口径）</li>
          <li>Dividend（累计领 100 次分红）· Monopoly（同时持有全部股票的收益 / 分红）</li>
          <li>个人统计 → investments：盈亏与手续费（别人看不到）</li>
        </ul>
      </div>
    </details>

    <details class="sk-fold" open>
      <summary>八、买前 6 步 <span class="sub">按顺序算完再下单</span></summary>
      <div class="bd">
        <div class="sk-steps">
          <div class="sk-step"><h5>检查状态</h5><p>已买 Stock Ticker；不在医院 / 监狱 / 旅行；手里现金留足日常周转。</p></div>
          <div class="sk-step"><h5>看银行门槛</h5><p>银行当前最高<b>有效 APR</b> 是你的机会成本；收益块 ROI 低于它就不值得为收益买。</p></div>
          <div class="sk-step"><h5>算块成本</h5><p><span class="sk-code">成本 = requirement × 现价</span>；股价每分钟变，每次回来重算。</p></div>
          <div class="sk-step"><h5>算年化收益</h5><p>现金直读金额；物品按市价；点数按点数价；能量 / 神经 / 快乐按你自填单价。<br><span class="sk-code">年化 = 每期 × 365 / frequency</span></p></div>
          <div class="sk-step"><h5>算边际 ROI 并排行</h5><p><span class="sk-code">ROI = 年化 ÷ 成本</span>；追加块（第 2 / 3 块）也要进同一张榜——高收益股的第 2 块可能赢过别人的第 1 块。</p></div>
          <div class="sk-step"><h5>选方式</h5><p>长期收益块 / 短线投机 / 大额现金暂存（卖完立刻买回，避被抢）——三种目的别混。</p></div>
        </div>
        <div v-if="topExamples.length" class="sk-note" style="margin-top:8px">按当前价与当前估值的前 3 个机会（实时算）：</div>
        <ul v-if="topExamples.length" class="sk-ul">
          <li v-for="o in topExamples" :key="`${o.stock.id}-${o.block}`">
            <b>{{ o.stock.sym }}</b> 第 {{ o.block }} 块：成本 {{ usd(o.cost) }} → 年化 {{ usd(o.annual) }} → ROI <b class="sk-c-green">{{ o.roiPct.toFixed(1) }}%</b>
          </li>
        </ul>
        <div v-else class="sk-note" style="margin-top:6px">打开「市场」后会在这里给出实时示例（当前尚未加载行情或未填估值）。</div>
      </div>
    </details>

    <details class="sk-fold">
      <summary>九、下单 · 持有 · 卖出 <span class="sub">操作层面的要点</span></summary>
      <div class="bd">
        <div class="sk-grid3">
          <div class="sk-subcard">
            <h5>下单时</h5>
            <p>· 避开每分钟刷新瞬间，否则可能被要求按新价二次确认</p>
            <p>· 核对确认框里的价格与总额</p>
            <p>· 只有主动股能多块（递增股数）</p>
            <p>· 买完看游戏内「下一块需再买 X 股」</p>
          </div>
          <div class="sk-subcard">
            <h5>持有与领取</h5>
            <p>· 每天 UTC 00:00 后看一次分红</p>
            <p>· 成熟后 24 小时内领</p>
            <p>· 能量 / 快乐先清空再领（防溢出）</p>
            <p>· 被动块连续 7 天保持门槛股数，中途别卖</p>
          </div>
          <div class="sk-subcard">
            <h5>什么时候卖</h5>
            <p>· 需要用分红物品 / 换更高 ROI / 投机止盈止损</p>
            <p>· 卖前看游戏内红字警告（会不会打断进度）</p>
            <p>· 0.1% 手续费；来回约 0.2%</p>
            <p>· 卖出先扣最新买入</p>
          </div>
        </div>
      </div>
    </details>

    <details class="sk-fold">
      <summary>十、常见坑 <span class="sub">社区里反复出现的 8 条</span></summary>
      <div class="bd">
        <div class="sk-pit">
          <div class="pi">只看「便宜」就买被动块——多数被动对不相关的玩家毫无价值</div>
          <div class="pi">把「长期年均 +10%」当保本承诺去重仓投机</div>
          <div class="pi">第二块起 ROI 已减半，还继续往上加</div>
          <div class="pi">忘了 0.1% 卖出手续费</div>
          <div class="pi">大额卖完后现金站岗被抢</div>
          <div class="pi">过了 24 小时不领分红，下一轮少一天</div>
          <div class="pi">满能量 / 满快乐时领 MCS / EVL</div>
          <div class="pi">为了「凑个整」在分红前一天卖掉</div>
        </div>
      </div>
    </details>

    <details class="sk-fold">
      <summary>十一、FAQ <span class="sub">新手最常问的 10 个问题</span></summary>
      <div class="bd" style="padding-top:2px">
        <details v-for="f in FAQ" :key="f.q" class="sk-faq">
          <summary>{{ f.q }}</summary>
          <p>{{ f.a }}</p>
        </details>
      </div>
    </details>

    <div class="sk-foot">本页为只读测算与历史统计，不构成投资建议，不保证收益；所有买卖请在游戏内自行确认。</div>
  </div>
</template>

<script setup lang="ts">
// 指南页签：静态教学内容（需求 §4.1）；唯一动态是「买前 6 步」里的实时机会示例（来自 store.opportunities）
import { computed } from 'vue';
import ShellTable from '../../components/ShellTable.vue';
import { tableShell, type TableCol } from '../../lib/ui/tableShell';
import { useStocksStore } from '../../lib/stores/stocks';
import { usd } from './format';

const st = useStocksStore();
const topExamples = computed(() => st.opportunities.slice(0, 3));

// ── 定宽表列契约（docs/common/UI布局规范.md §1）：列宽是常量，Σw = 迁移前的内联 min-width ──
// 被动 / 主动规则对照表：3 列，Σw = 560（= 原 inline min-width:560px）
const GUIDE_COLS: TableCol[] = [
  { key: 'item', label: '', w: 84, group: 'basic' },
  { key: 'passive', label: '被动（passive）', w: 240, group: 'basic' },
  { key: 'active', label: '主动（active）', w: 236, group: 'basic' },
];
const guideShell = tableShell(GUIDE_COLS, { sortable: false });

const FAQ: { q: string; a: string }[] = [
  { q: '为什么买了没有立刻分红？', a: '主动分红要等周期走完（7 或 31 天），进度每天 00:00 TCT 才推进；被动加成要连续持有 7 天。' },
  { q: '追加买入会重置我的进度吗？', a: '不会重置当前周期——现有进度按旧块数继续，下一轮才按新块数；但卖掉再买回会重置。' },
  { q: '卖一部分会怎样？', a: '若跌破门槛：主动股断当前周期，被动股失效（重新等 7 天）；游戏会在卖出前给红字警告。' },
  { q: 'TCI 值得买吗？', a: '它是银行利息 +10%，价值取决于你银行里有多少钱——存款少就不值。市场页「TCI · 银行满额加成」专项卡按满额 $2b（或你切换的存款 / 期限）算含 TCI 年化、额外年化与 TCI 单独 ROI。' },
  { q: 'MCS 能买几块？', a: '上限 10 块（1000 能量，即能量上限）；其他主动股没有硬上限，但 ROI 每块减半。' },
  { q: '领的现金去哪了？', a: '直接进手上现金（可被抢）；大额建议立刻买回目标股或存银行。' },
  { q: '价格更新时下单会怎样？', a: '会被要求按新价重新确认（约 10 秒）；不小心可能买到不同价格。' },
  { q: '分红可以先攒着不领吗？', a: '可以攒着不丢，但成熟后不领会挡住下一轮进度——24 小时内领最划算。' },
  { q: '卖出的钱多久到账？', a: '立刻到手上现金，并已扣 0.1% 手续费（$1,000,000 扣 $1,000）。' },
  { q: '股价为什么会涨跌？', a: '官方只说每分钟变动、挂钩现实同行业股票，长期年均约 +10% 但不保证；没有公开公式，也没有基本面可算。' },
];

function goAllStocks(): void {
  st.setTab('market');
  st.setMarketSub('all');
}
</script>
