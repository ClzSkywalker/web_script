<template>
  <div class="sk-tab-body">
    <div v-if="gate === 'key'" class="sk-card" style="text-align:center;padding:28px 16px">
      <div style="font-size:14px;font-weight:700;color:#fff;margin-bottom:6px">需要 API Key 才能查看价格位置与六窗口</div>
      <div class="sk-note" style="max-width:430px;margin:0 auto 12px">
        官方六窗口来自 /v2/torn/{id}/stocks（Public 即可）；Tornsy 日线与指标不依赖你的 key。
      </div>
      <button class="btn btn-pri" @click="goSettings">去设置页填 Key</button>
    </div>
    <div v-else-if="gate === 'loading'" class="sk-card" style="text-align:center;padding:24px 16px"><span class="dim">正在读取行情…</span></div>
    <div v-else-if="gate === 'error'" class="sk-card">
      <div class="sk-warn">行情读取失败：{{ st.marketErr }}</div>
      <button class="btn" :disabled="st.marketLoading" @click="st.refreshMarket(true)">重试</button>
    </div>

    <template v-else>
      <!-- 列表模式：全市场 · 自身历史估值排行（默认） -->
      <template v-if="st.researchMode === 'list'">
        <div class="sk-card" style="padding:10px 12px;display:flex;align-items:center;gap:8px;flex-wrap:wrap;margin-bottom:8px">
          <div style="min-width:240px;flex:1 1 320px">
            <div class="sk-card-t" style="font-size:13.5px">全市场 · 自身历史估值排行
              <span class="sk-card-s">只跟自己的过去比 · 点表头排序 · 点行看个股详情</span></div>
            <div class="sk-note" style="margin-top:2px">35 只统一口径：近 1 年分位 / 较自身中位 / 五信号标签（分位·距 250 日高·RSI·7 天偏离·布林）/ RSI14 / 7 天偏离 / 距 250 日高点。纯自身历史估值，不含门槛与收益档。</div>
          </div>
          <span v-for="f in listFilters" :key="f.key" class="sk-pill" :class="{ on: st.researchFilter === f.key }"
            @click="st.setResearchFilter(f.key)">{{ f.label }}</span>
        </div>

        <div v-if="st.seriesProgress" class="sk-info">正在补齐 Tornsy 日线 {{ st.seriesProgress.done }} / {{ st.seriesProgress.total }}（串行 ≥300ms，每天约 35 次；没补齐的股票指标先显示 —）</div>
        <div v-else-if="st.seriesErr" class="sk-warn">{{ st.seriesErr }}（缺日线的股票指标显示 —）</div>

        <div style="display:flex;flex-wrap:wrap;gap:6px 8px;align-items:center;margin-bottom:8px">
          <span class="badge b-green">低位 {{ counts.低位 }}</span>
          <span class="badge b-green" style="opacity:.85">偏冷 {{ counts.偏冷 }}</span>
          <span class="badge b-gray">中性 {{ counts.中性 }}</span>
          <span class="badge b-red" style="opacity:.85">偏热 {{ counts.偏热 }}</span>
          <span class="badge b-red">高位 {{ counts.高位 }}</span>
          <span class="sk-grow"></span>
          <span class="sk-note">排序：<b>{{ sortLabel }}</b> {{ st.researchSort.dir === 'asc' ? '升序 ↑（便宜/低在前）' : '降序 ↓' }}</span>
        </div>

        <ShellTable :shell="shell" @sort="onSort">
          <tr v-for="(r, i) in st.researchRows" :key="r.stock.id" class="sk-row" @click="st.openResearchDetail(r.stock.id)">
            <td class="dim sk-num">{{ i + 1 }}</td>
            <td class="sticky-col">
              <div class="sk-name"><StockLogo :id="r.stock.id" :sym="r.stock.sym" />
                <div class="sk-smeta"><b>{{ r.stock.sym }}<span v-if="r.stock.passive" class="dim" style="font-weight:400"> · 被动</span></b><span>{{ r.stock.name }}</span></div></div>
            </td>
            <td class="num sk-num">{{ r.stock.price.toFixed(2) }}</td>
            <td>
              <div v-if="r.self" class="sk-mini-bar"><div class="sk-bar"><div class="fill" :style="{ width: r.self.pctile.toFixed(1) + '%' }"></div></div><span class="sk-num">{{ r.self.pctile.toFixed(0) }}%</span></div>
              <span v-else class="dim">—</span>
            </td>
            <td class="num sk-num" :class="r.self ? (r.self.gapPct <= 0 ? 'sk-c-green' : 'sk-c-red') : ''">{{ r.self ? pctS(r.self.gapPct) : '—' }}</td>
            <td>
              <template v-if="r.self"><span class="badge" :class="verdictClass(r.self.label)">{{ r.self.label }}</span>
                <span class="dim sk-num" style="font-size:11px"> {{ r.self.score >= 0 ? '+' : '' }}{{ r.self.score }}</span></template>
              <span v-else class="dim">—</span>
            </td>
            <td class="num sk-num" :class="r.self && r.self.rsi14 != null ? (r.self.rsi14 >= 70 ? 'sk-c-red' : r.self.rsi14 <= 30 ? 'sk-c-green' : '') : ''">
              <template v-if="r.self && r.self.rsi14 != null">{{ r.self.rsi14.toFixed(0) }} <span class="badge" :class="rsiTag(r.self.rsi14).cls">{{ rsiTag(r.self.rsi14).label }}</span></template>
              <span v-else class="dim">—</span>
            </td>
            <td class="num sk-num" :class="r.self && r.self.dev7Pct != null ? (r.self.dev7Pct >= 0 ? 'sk-c-red' : 'sk-c-green') : ''">{{ r.self && r.self.dev7Pct != null ? pctS(r.self.dev7Pct) : '—' }}</td>
            <td class="num sk-num" :class="r.self ? 'sk-c-red' : ''">{{ r.self && r.self.ddFrom250HighPct != null ? pctS(r.self.ddFrom250HighPct) : '—' }}</td>
          </tr>
          <tr v-if="!st.researchRows.length"><td colspan="9" class="dim" style="padding:16px">没有符合筛选条件的股票</td></tr>
        </ShellTable>
        <div class="sk-note" style="margin-top:6px">
          默认按「自身 1 年分位」升序 → 排在最上面的是<b>相对自己历史最便宜</b>的票（不是相对别的股票）。本列表只看「相对自己的历史贵还是便宜」（分位 / 较中位 / 自身估值 / 技术指标），与门槛、收益无关；想看「为收益买值不值」（ROI vs 门槛、收益档 A–D）去 <b>市场 → 机会排行</b>，或点行进入个股详情的「收益视角」。
        </div>
        <div class="sk-foot">统计位置仅为历史描述，不是预测、不构成投资建议；日线来自 Tornsy 本地缓存（每天 UTC 日切后更新一次），现价为官方行情 1 分钟刷新。</div>
      </template>

      <!-- 个股详情模式 -->
      <template v-else>
      <div class="sk-controls">
        <button class="btn btn-sm" title="回到全市场估值排行" @click="st.backResearchList()">← 返回全市场列表</button>
        <span class="sk-ctl-lab">股票</span>
        <select class="in" style="min-width:220px" :value="st.researchId" @change="onSelect">
          <option v-for="x in st.market" :key="x.id" :value="x.id">{{ x.sym }} · {{ x.name }}</option>
        </select>
        <span v-if="row" class="badge" :class="kindClassOf(row.parsed?.kind ?? 'perk', row.stock.passive)">{{ row.typeLabel }}</span>
        <span v-if="stock" class="sk-num" style="font-size:15px;font-weight:700;color:#fff">${{ stock.price.toFixed(2) }}</span>
        <span class="sk-grow"></span>
        <span class="sk-note">六窗口：官方 /v2/torn/{id}/stocks（选中时按需拉，30 秒缓存）· 指标 / K 线 / 回测：Tornsy 日线本地缓存（每天 UTC 日切后更新一次，非临时拉）</span>
      </div>

      <div v-if="st.researchLoading && !ind" class="sk-card" style="text-align:center;padding:20px"><span class="dim">正在读取该股数据…</span></div>
      <div v-if="st.detailErr && !st.detail" class="sk-warn">{{ st.detailErr }}</div>

      <!-- 买入生效 · 股票效果（买够门槛股数后产生什么；与抽屉「效果」同口径） -->
      <div v-if="stock" class="sk-card" style="padding:10px 12px;margin-bottom:10px">
        <div class="sk-card-h" style="margin-bottom:6px">
          <span class="sk-card-t">买入生效 · 股票效果
            <span class="sk-card-s">买够门槛股数后，这只股票给你什么</span>
          </span>
          <span v-if="row" class="badge" :class="kindClassOf(row.parsed?.kind ?? 'perk', stock.passive)">{{ row.typeLabel }}</span>
        </div>
        <div class="sk-grid2" style="gap:10px;align-items:stretch">
          <div class="sk-kpi" style="padding:9px 11px">
            <div class="k">买入生效（第 1 块）</div>
            <div class="v sk-num">{{ num(stock.requirement) }} 股</div>
            <div class="d">总价 <b class="sk-num" style="color:#fff">{{ usd(blockCost1) }}</b>（现价 × 股数）
              <template v-if="stock.passive"> · 连续持有 {{ stock.frequency }} 天激活加成</template>
              <template v-else> · 之后每 {{ stock.frequency }} 天领一次</template>
            </div>
            <div v-if="holdingLine" class="d" style="margin-top:2px">{{ holdingLine }}</div>
          </div>
          <div class="sk-kpi" style="padding:9px 11px">
            <div class="k">产生的效果</div>
            <div class="v sm" style="font-size:14px;color:#e8edf2;font-weight:700">{{ effectText }}</div>
            <div v-if="effectNote" class="d">{{ effectNote }}</div>
            <div class="d">官方 description：<span class="sk-code">{{ stock.description || '—' }}</span></div>
          </div>
        </div>
        <div class="sk-note" style="margin-top:6px">
          <template v-if="stock.passive">这是被动加成，没有周期分红；成本 = 门槛股数 × 现价，价值因人而异（不参与跨股 ROI 排行）。</template>
          <template v-else>主动分红需持股达门槛、周期走完后<b>手动领取</b>（成熟后 24h 窗口）；跌破门槛会断当前周期进度。</template>
        </div>
      </div>

      <!-- 判定两卡（TCI 走银行满额加成专项卡，不在右侧显示「功能股不排 ROI 榜」） -->
      <div :class="stock?.id === TCI_STOCK_ID ? '' : 'sk-grid2'" style="margin-bottom:10px">
        <div class="sk-kpi" style="padding:10px 12px">
          <div class="k">自身历史估值（只跟自己的过去比）</div>
          <template v-if="ind">
            <div class="v" :class="verdictCls">{{ ind.verdict.label }}
              <span class="dim" style="font-size:11px;font-weight:400">评分 {{ ind.verdict.score >= 0 ? '+' : '' }}{{ ind.verdict.score }}</span></div>
            <div class="d">
              较自身 1 年中位 <b :class="(ind.band?.gapPct ?? 0) <= 0 ? 'sk-c-green' : 'sk-c-red'">{{ pctS(ind.band?.gapPct) }}</b>
              <template v-if="ind.band">（中位 ${{ ind.band.median.toFixed(2) }} · P25–P75 ${{ ind.band.p25.toFixed(2) }}–${{ ind.band.p75.toFixed(2) }}）</template>
            </div>
            <div class="d">{{ verdictDesc }}<template v-if="ind.verdict.reasons.length"> · 依据：{{ ind.verdict.reasons.join(' / ') }}</template></div>
            <div class="d" style="margin-top:2px">只回答「现在买它，比它自己的历史贵还是便宜」；不跨股票比，也不是收益承诺。</div>
          </template>
          <template v-else>
            <div class="v" style="font-size:14px">暂无日线</div>
            <div class="d">Tornsy 日线未取到或不足 30 根（{{ st.seriesProgress ? `补齐中 ${st.seriesProgress.done}/${st.seriesProgress.total}` : (st.seriesErr || '稍后重试') }}）——此时只看右侧收益视角与下方官方六窗口。</div>
          </template>
        </div>

        <div v-if="stock?.id !== TCI_STOCK_ID" class="sk-kpi" style="padding:10px 12px">
          <template v-if="y && y.status === 'ok'">
            <div class="k">收益视角 · 仅对「为收益买」的主动股（门槛 {{ st.hurdlePct.toFixed(1) }}%）</div>
            <div class="v" :class="y.cheap ? 'g' : 'r'">{{ y.roi1Pct.toFixed(1) }}%
              <span class="dim" style="font-size:11px;font-weight:400">第 1 块 ROI · {{ y.cheap ? '收益口径便宜' : '收益口径偏贵' }}</span></div>
            <div class="d">
              目标价（按门槛）= 每股年化 {{ usd(y.perShareAnnual) }} ÷ {{ st.hurdlePct.toFixed(1) }}% = <b>${{ y.targetPrice.toFixed(2) }}</b>；
              现价 {{ stock?.price.toFixed(2) }} → 较目标价 <b :class="y.gapToTargetPct <= 0 ? 'sk-c-green' : 'sk-c-red'">{{ pctS(y.gapToTargetPct) }}</b>
            </div>
            <div class="d" style="margin-top:2px">只算静态收益（每期分红 × 365 / 周期 ÷ 成本），不含价差；门槛改了结论会变。</div>
          </template>
          <template v-else-if="y && y.status === 'passive'">
            <div class="k">收益 / 功能视角</div>
            <div class="v" style="font-size:14px">功能股 · 不排 ROI 榜</div>
            <div class="d">
              没有周期分红，拿它的「收益率」去跟分红股比不公平。买它只看两件事：① 左侧「自身历史」现在贵不贵（第 1 块成本 {{ usd(blockCost1) }}）；② 这个 perk 对你值不值（因人而异）。
            </div>
          </template>
          <template v-else-if="y && y.status === 'unvalued'">
            <div class="k">收益视角 · 仅对「为收益买」的主动股</div>
            <div class="v" style="font-size:14px">需估值</div>
            <div class="d">该股的分红物品 / 能量等单价还没有映射或为 0（{{ effectText }}）。到「估值参数」填好单价后才能算 ROI 与目标价。
              <a @click="emit('open-valuation')">填估值 →</a>
            </div>
          </template>
          <template v-else>
            <div class="k">收益视角</div>
            <div class="v" style="font-size:14px">—</div>
            <div class="d">等待行情与估值参数…</div>
          </template>
        </div>
      </div>

      <!-- TCI：银行满额加成专项（被动 +10% 银行利息，单独算 ROI） -->
      <TciCard v-if="stock?.id === TCI_STOCK_ID" />

      <!-- 官方六窗口 -->
      <div class="sk-card-h">
        <span class="sk-card-t">官方六窗口 · 价格位置</span>
        <span class="sk-card-s">当前价在每个区间的高—低之间处于什么位置（不是预测）</span>
      </div>
      <div v-if="windows.length" class="sk-grid3" style="margin-bottom:10px">
        <div v-for="w in windows" :key="w.window" class="sk-kpi">
          <div class="k">{{ w.label }} <span class="dim">· {{ pctS(w.changePct) }}</span></div>
          <div style="display:flex;justify-content:space-between;align-items:baseline;margin-top:2px">
            <span class="sk-num dim" style="font-size:11px">{{ w.low.toFixed(2) }}</span>
            <span class="sk-num" style="font-size:11.5px"><b>{{ w.posPct.toFixed(0) }}%</b> 位置</span>
            <span class="sk-num dim" style="font-size:11px">{{ w.high.toFixed(2) }}</span>
          </div>
          <div class="sk-bar"><div class="fill" :style="{ width: w.posPct.toFixed(1) + '%' }"></div><div class="mark" :style="{ left: w.posPct.toFixed(1) + '%' }"></div></div>
          <div class="d">距高 {{ pctS(w.drawdownPct) }} · 距低 {{ pctS(w.upsidePct) }}</div>
        </div>
      </div>
      <div v-else class="sk-warn">该股六窗口数据暂缺（/v2/torn/{id}/stocks 未返回 chart.performance），下面的日线指标不受影响。</div>

      <!-- Tornsy 指标 -->
      <div class="sk-card-h"><span class="sk-card-t">Tornsy 指标 <span class="sk-card-s">日线口径 · 历史统计，不是预测</span></span></div>
      <div v-if="ind" class="sk-grid4" style="margin-bottom:10px">
        <div class="sk-kpi"><div class="k">7 天平均偏离</div><div class="v" :class="(ind.dev7 ?? 0) >= 0 ? 'r' : 'g'">{{ pctS(ind.dev7) }}</div><div class="d">正 = 高于过去 7 天均价（tornprofitchecker 同口径）</div></div>
        <div class="sk-kpi"><div class="k">14 天平均偏离</div><div class="v" :class="(ind.dev14 ?? 0) >= 0 ? 'r' : 'g'">{{ pctS(ind.dev14) }}</div><div class="d">回测里 14 天窗口的均值回归更强</div></div>
        <div class="sk-kpi"><div class="k">30 天平均偏离</div><div class="v" :class="(ind.dev30 ?? 0) >= 0 ? 'r' : 'g'">{{ pctS(ind.dev30) }}</div><div class="d">长窗口，噪声更少</div></div>
        <div class="sk-kpi"><div class="k">RSI(14)</div>
          <div class="v">{{ ind.rsi14 != null ? ind.rsi14.toFixed(0) : '—' }}
            <span v-if="ind.rsi14 != null" class="badge" :class="rsiTag(ind.rsi14).cls" style="vertical-align:3px">{{ rsiTag(ind.rsi14).label }}</span></div>
          <div class="d">&gt;70 超买 / &lt;30 超卖</div></div>
        <div class="sk-kpi"><div class="k">均线位置</div>
          <div class="v sm">{{ maText('SMA20', ind.sma20) }}<br>{{ maText('SMA50', ind.sma50) }}<br>{{ maText('SMA200', ind.sma200) }}</div>
          <div class="d">现价相对均线</div></div>
        <div class="sk-kpi"><div class="k">布林带位置</div><div class="v">{{ ind.pctB != null ? ind.pctB.toFixed(0) + '%' : '—' }}</div><div class="d">(20, 2σ) 下轨→上轨之间</div></div>
        <div class="sk-kpi"><div class="k">近 1 年分位</div><div class="v">{{ ind.pctile != null ? ind.pctile.toFixed(0) + '%' : '—' }}</div><div class="d">近 250 个交易日里 ≤ 现价的比例</div></div>
        <div class="sk-kpi"><div class="k">区间回撤（近 250 日）</div><div class="v">{{ pctS(ind.mddPct) }}</div><div class="d">年化波动 {{ ind.volPct != null ? ind.volPct.toFixed(1) + '%' : '—' }} · {{ ind.bars }} 根日线</div></div>
      </div>
      <div v-else class="sk-note" style="margin-bottom:10px">暂无日线指标：{{ st.seriesProgress ? `正在补齐（${st.seriesProgress.done}/${st.seriesProgress.total}）` : 'Tornsy 日线未取到或不足 30 根' }}。</div>

      <!-- K 线 -->
      <div v-if="rv && rv.candle" class="sk-card">
        <div class="sk-card-h" style="margin-bottom:4px">
          <span class="sk-card-t">日线 K 线 <span class="sk-card-s">近 {{ rv.candle.bars.length }} 个交易日（Tornsy）</span></span>
          <span class="sk-grow"></span>
          <span class="sk-chart-legend"><span style="color:#facc15">— SMA20</span><span style="color:#38bdf8">— SMA50</span></span>
        </div>
        <CandleChart :bars="rv.candle.bars" :sma20="rv.candle.sma20" :sma50="rv.candle.sma50" />
      </div>

      <!-- 回测 -->
      <div class="sk-card">
        <div class="sk-card-h" style="margin-bottom:0">
          <span class="sk-card-t">轻量回测 <span class="sk-card-s">Tornsy 日线 · 35 只全池 · 2021-07 起</span></span>
          <span class="sk-grow"></span>
          <button class="btn btn-sm" @click="st.toggleBt()">{{ st.btOpen ? '收起' : '展开设置与结果' }}</button>
        </div>
        <template v-if="st.btOpen">
          <div style="border-top:1px solid #262b31;margin-top:8px;padding-top:8px">
            <div class="sk-controls" style="margin-bottom:8px">
              <span class="sk-ctl-lab">信号</span>
              <select class="in" :value="st.btSpec.signal" @change="onSignal">
                <option value="dev7">7 天平均偏离</option><option value="dev14">14 天平均偏离</option>
                <option value="dev30">30 天平均偏离</option><option value="rsi">RSI14 &lt; 30</option>
              </select>
              <span class="sk-ctl-lab">规则</span>
              <select class="in" :value="st.btSpec.rule" @change="onRule">
                <option value="top1">每日最超跌 1 只</option><option value="top3">每日最超跌前 3 只（等权）</option>
              </select>
              <span class="sk-ctl-lab">持有期</span>
              <select class="in" :value="st.btSpec.holdDays" @change="onHold">
                <option v-for="d in [1, 7, 14, 30]" :key="d" :value="d">{{ d }} 天</option>
              </select>
              <span class="sk-ctl-lab">卖出费 0.1%</span>
            </div>

            <template v-if="st.btResult">
              <div class="sk-grid4" style="margin-bottom:8px">
                <div class="sk-kpi"><div class="k">样本</div><div class="v">{{ st.btResult.samples.toLocaleString('en-US') }}</div><div class="d">交易日（每日 1 笔）</div></div>
                <div class="sk-kpi"><div class="k">胜率</div><div class="v g">{{ st.btResult.winRatePct.toFixed(1) }}%</div><div class="d">超额 &gt; 0 的占比</div></div>
                <div class="sk-kpi"><div class="k">平均超额</div><div class="v" :class="st.btResult.avgExcessPct >= 0 ? 'g' : 'r'">{{ pctS(st.btResult.avgExcessPct, 2) }}</div><div class="d">相对当日全市场等权 · {{ st.btSpec.holdDays }} 天</div></div>
                <div class="sk-kpi"><div class="k">扣费后</div><div class="v" :class="st.btResult.netExcessPct >= 0 ? 'g' : 'r'">{{ pctS(st.btResult.netExcessPct, 2) }}</div><div class="d">再扣 0.1% 卖出费</div></div>
              </div>
              <EquityChart :points="st.btResult.equity" />
              <div class="sk-note" style="margin-top:6px">
                逐日等权累计（起点 1，超额复利）；最大回撤 {{ st.btResult.maxDrawdownPct.toFixed(1) }}%。
                回测忽略盘中价格、执行滑点与分红；历史统计不构成预测。
              </div>
            </template>
            <div v-else class="sk-note">
              {{ st.seriesProgress ? `正在补齐日线 ${st.seriesProgress.done} / ${st.seriesProgress.total}（串行 ≥300ms）…` : `数据不足：需要至少 30 个交易日样本且日线已补齐（${st.seriesErr || '稍后重试'}）` }}
            </div>
          </div>
        </template>
      </div>

      <div class="sk-foot">六窗口来自官方 performance（Public key）；Tornsy 指标、K 线与回测为本页自算。所有统计仅作参考，不构成投资建议。</div>
      </template>
    </template>
  </div>
</template>

<script setup lang="ts">
// 研究页签：选股 → 判定两卡（自身历史估值 / 收益视角）→ 官方六窗口 → Tornsy 指标 → K 线 → 轻量回测
// 口径：需求 §4.4 / §5.4 / §5.6 / §5.7；回测在 store.btResult（纯函数 runBacktest）。
import { computed } from 'vue';
import { useRouter } from 'vue-router';
import ShellTable from '../../components/ShellTable.vue';
import { useStocksStore } from '../../lib/stores/stocks';
import type { BacktestRule, BacktestSignal, ResearchFilter, ResearchSortKey } from '../../lib/stocks';
import { effectOf, TCI_STOCK_ID } from '../../lib/stocks';
import { tableShell, type TableCol } from '../../lib/ui/tableShell';
import { kindClassOf, num, pctS, usd, verdictClass } from './format';
import CandleChart from './CandleChart.vue';
import EquityChart from './EquityChart.vue';
import StockLogo from './StockLogo.vue';
import TciCard from './TciCard.vue';

const emit = defineEmits<{ 'open-valuation': [] }>();
const st = useStocksStore();
const router = useRouter();

const gate = computed<'key' | 'loading' | 'error' | 'ok'>(() => {
  if (st.market.length > 0) return 'ok';
  if (st.marketErr === 'no-key' || st.marketErr === 'bad-key') return 'key';
  if (st.marketLoading || st.marketErr == null) return 'loading';
  return 'error';
});

// ── 列表模式：排序 / 筛选 / 分布计数（口径在 lib/stocks/view.ts 纯函数）──
const LIST_COLS: { key: ResearchSortKey; label: string }[] = [
  { key: 'price', label: '现价' },
  { key: 'pctile', label: '自身 1 年分位' },
  { key: 'gap', label: '较自身中位' },
  { key: 'score', label: '自身估值' },
  { key: 'rsi', label: 'RSI14' },
  { key: 'dev7', label: '7 天偏离' },
  { key: 'dd', label: '距 250 日高点' },
];
/** 列表表列宽（px）：Σ=840 ≈ 迁移前手写表的 min-width:840px，列宽恒定（定宽契约见 docs/common/UI布局规范.md §1.1） */
const LIST_W: Record<ResearchSortKey, number> = {
  price: 66, pctile: 168, gap: 86, score: 76, rsi: 70, dev7: 74, dd: 98,
};
/** 列定义：# 与 股票 不参与排序；股票列冻结（横滚时仍认得出是哪只票，比较型表的移动档决策） */
const COLS: TableCol[] = [
  { key: 'idx', label: '#', w: 34, group: 'basic', sortable: false },
  { key: 'stock', label: '股票', w: 168, group: 'basic', sortable: false, sticky: true },
  ...LIST_COLS.map((c): TableCol => ({ key: c.key, label: c.label, w: LIST_W[c.key], group: 'basic', cls: 'num' })),
];
/** 排序态来自 store（排序口径与比较器在 lib/stocks/view.ts，store 负责列循环） */
const shell = computed(() => tableShell(COLS, {
  sortKey: st.researchSort.key,
  sortDir: st.researchSort.dir === 'asc' ? 1 : 2,
}));
/** 点表头排序：同列升↔降、换列升——循环口径与迁移前一致，仍由 store.setResearchSort 负责 */
function onSort(key: string): void {
  st.setResearchSort(key as ResearchSortKey);
}
const SORT_LABELS: Record<ResearchSortKey, string> = {
  price: '现价', pctile: '自身 1 年分位', gap: '较自身中位', score: '自身估值',
  rsi: 'RSI14', dev7: '7 天偏离', dd: '距 250 日高点',
};
const counts = computed(() => st.researchCounts);
const sortLabel = computed(() => SORT_LABELS[st.researchSort.key]);
const listFilters = computed<{ key: ResearchFilter; label: string }[]>(() => {
  const c = counts.value;
  return [
    { key: 'all', label: `全部 ${st.allRows.length}` },
    { key: 'cheap', label: `便宜区（低位+偏冷 ${c.低位 + c.偏冷}）` },
    { key: 'active', label: '主动' },
    { key: 'passive', label: '被动' },
  ];
});
const rv = computed(() => st.researchView);
const stock = computed(() => st.researchStock);
const row = computed(() => {
  const id = stock.value?.id;
  if (id == null) return null;
  return st.allRows.find((r) => r.stock.id === id) ?? null;
});
const ind = computed(() => rv.value?.indicators ?? null);
const y = computed(() => rv.value?.yield ?? null);
const windows = computed(() => rv.value?.windows ?? []);
const blockCost1 = computed(() => (stock.value ? stock.value.requirement * stock.value.price : 0));
const effectText = computed(() => (stock.value ? (effectOf(stock.value.id)?.cn ?? stock.value.description ?? '—') : ''));
const effectNote = computed(() => (stock.value ? (effectOf(stock.value.id)?.note ?? '') : ''));
const holdingLine = computed(() => {
  const s = stock.value;
  if (!s) return '';
  const h = st.holdingRows.find((x) => x.stock.id === s.id);
  if (!h) return '';
  if (h.stock.passive) {
    return h.blocks > 0
      ? `已持有 ${num(h.shares)} 股 · 加成已激活`
      : `已持有 ${num(h.shares)} 股 · 还差 ${num(h.next?.needShares ?? 0)} 股激活`;
  }
  if (!h.next) return `已持有 ${h.blocks} 块（${num(h.shares)} 股）`;
  return `已持有 ${h.blocks} 块 · 下一块需再买 ${num(h.next.needShares)} 股 / ${usd(h.next.cost)}`;
});

const verdictCls = computed(() => {
  const v = ind.value?.verdict;
  if (!v) return '';
  if (v.label === '高位' || v.label === '偏热') return 'r';
  if (v.label === '低位' || v.label === '偏冷') return 'g';
  return '';
});
const verdictDesc = computed(() => {
  const v = ind.value?.verdict;
  if (!v) return '';
  if (v.insufficient) return '指标不足';
  if (v.label === '高位') return '多项指标指向区间上沿，追高风险偏大';
  if (v.label === '偏热') return '短中期偏强，位置偏高';
  if (v.label === '低位') return '多项指标指向区间下沿';
  if (v.label === '偏冷') return '短中期偏弱，位置偏低';
  return '高低信号互相抵消';
});

function rsiTag(v: number): { label: string; cls: string } {
  if (v >= 70) return { label: '超买', cls: 'b-red' };
  if (v <= 30) return { label: '超卖', cls: 'b-green' };
  return { label: '中性', cls: 'b-gray' };
}
function maText(name: string, v: number | null): string {
  const p = stock.value?.price ?? 0;
  if (v == null || !(v > 0) || !(p > 0)) return `${name} —`;
  const d = (p / v - 1) * 100;
  return `${name} ${d >= 0 ? '+' : ''}${d.toFixed(1)}%`;
}
function onSelect(e: Event): void {
  const id = Number((e.target as HTMLSelectElement).value);
  if (Number.isFinite(id) && id > 0) st.setResearchId(id);
}
function onSignal(e: Event): void { st.setBtSpec({ signal: (e.target as HTMLSelectElement).value as BacktestSignal }); }
function onRule(e: Event): void { st.setBtSpec({ rule: (e.target as HTMLSelectElement).value as BacktestRule }); }
function onHold(e: Event): void { st.setBtSpec({ holdDays: Number((e.target as HTMLSelectElement).value) || 7 }); }
function goSettings(): void {
  void router.push('/settings');
}
</script>
