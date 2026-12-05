<template>
  <div class="page travel">
    <!-- 未连接 Torn Oracle（D3：整页只给引导，不显示任何数据） -->
    <div v-if="!st.haveToken" class="page-section">
      <div class="card t-gate">
        <div class="panel-title">飞花</div>
        <p class="t-gate-t">飞花的库存、补货窗口与落地预测都来自 <b>Torn Oracle</b>，需要先连接。</p>
        <p class="dim">不需要邮箱或密码：在设置页粘贴 Discord <code>/token new</code> 给的 <code>orc_…</code> token 即可。</p>
        <div class="t-gate-acts">
          <button class="btn btn-pri" @click="goSettings">去设置连接</button>
          <span class="dim t-gate-note">token 只存在这个浏览器里，不进备份。</span>
        </div>
        <div v-if="gateError" class="banner warn" style="margin-top:10px">{{ gateError }}</div>
      </div>
    </div>

    <template v-else>
      <div v-if="st.error" class="page-section">
        <div class="banner" :class="st.shop ? 'warn' : 'error'">
          {{ st.error }}<template v-if="st.shop">（以下为已缓存数据）</template>
        </div>
      </div>

      <!-- 站位条：我现在在哪 -->
      <div class="page-section">
        <div class="t-where">
          <span class="t-lead">{{ whereLead }}</span>
          <span class="dim">{{ whereText }}</span>
          <span v-if="st.leg?.arrivalAt" class="t-clock">{{ clock(st.leg.arrivalAt) }} 落地</span>
          <span v-if="st.leg?.arrivalAt" class="chip">还有 {{ countdown(st.leg.arrivalAt - st.now) }}</span>
          <span class="chip">{{ st.countryName(st.country) }}</span>
          <span class="t-age" :class="{ warn: st.stale }">{{ ageText }}</span>
          <span class="spacer"></span>
          <button class="btn" title="飞花业务配置：国家、物品类别、容量、卖价、排程节奏、落地与药品" @click="configOpen = true">⚙ 参数</button>
        </div>
      </div>

      <!-- 下一站：这趟值不值 -->
      <div class="page-section">
        <div class="t-next">
          <span class="t-flag">{{ st.countryFlag(st.country) }}</span>
          <div class="t-next-what">
            <div class="t-k">下一站</div>
            <div class="t-v">{{ st.countryName(st.country) }}</div>
            <div class="t-sub">
              <template v-if="best">
                <img class="t-icon" :src="iconOf(best.item.item_id)" :alt="best.item.name" loading="lazy">
                带 {{ best.units }} × {{ best.item.name }}
                <template v-if="st.flightMinutes && st.landAt">
                  · {{ clock(st.landAt - st.flightMinutes * 60000) }} 起飞 · {{ clock(st.landAt) }} 落地
                </template>
              </template>
              <template v-else>这个国家按当前口径没有正利润的货——换个国家，或把卖价改成「玩家」</template>
            </div>
          </div>
          <div v-if="best" class="t-next-m">
            <div class="t-money" :class="signOf(best.total)">{{ signed(best.total) }}</div>
            <div class="t-sub">
              <template v-if="best.landing && best.landing.source !== 'none'">{{ fmtPct(best.landing.hit) }} 把握 · </template>
              {{ signed(best.ppm) }}/分
            </div>
          </div>
          <button class="btn btn-pri" title="在 Torn 打开 Travel 页（只跳转，不代你操作）" @click="st.openTravelPage()">打开 Torn Travel</button>
        </div>
      </div>

      <!-- 单趟推荐（D22/D28）：独立的一次计算，只推荐一趟，不接后续；默认按每分钟收益排 -->
      <section class="page-section">
        <div class="card">
          <div class="t-card-h">
            <h3>单趟推荐 · 现在飞哪</h3>
            <span class="dim">
              {{ st.oneResult ? (st.oneResult.waitMin > 0 ? `最多等 ${st.oneResult.waitMin} 分钟` : '立即出发')
                : `出发窗 ${st.overrides.oneWait ?? 0} 分钟（0 = 立即出发，在「⚙ 参数」里调）` }}
              · 只算一趟、不接后续
            </span>
            <span class="spacer"></span>
            <button class="btn btn-pri t-run" :class="{ busy: st.oneRunning }" :disabled="st.oneRunning || !st.haveToken"
              :aria-busy="st.oneRunning ? 'true' : 'false'"
              title="只算一趟：从计划国家里挑这一趟最划算的地方，药品冷却算进去"
              @click="st.runOneNow()">
              <span v-if="st.oneRunning" class="t-spin" aria-hidden="true"></span>
              {{ st.oneRunning ? `计算中 · ${st.oneElapsed}s` : (st.oneResult ? '重新算' : '算单趟') }}
            </button>
          </div>
          <div v-if="st.oneRunning" class="t-runline" role="status" aria-live="polite">
            <span class="t-spin" aria-hidden="true"></span>
            <span>{{ st.planStage || '准备中…' }}</span>
            <span class="dim">已跑 {{ st.oneElapsed }} 秒，只有这一趟，不会像全日行程那样读满 7 国</span>
          </div>
          <div v-if="!st.oneResult && !st.oneRunning" class="t-empty dim">
            点右上角「算单趟」：只算一趟，从计划国家里挑这一趟最划算的地方，药品冷却也算进去。
          </div>
          <div v-else-if="st.oneResult?.note" class="t-empty dim">{{ st.oneResult.note }}</div>
          <template v-else-if="st.oneResult">
            <template v-if="hero">
              <div class="t-hero">
                <div class="t-hero-l">
                  <img class="t-icon t-icon-lg" :src="iconOf(hero.itemId)" :alt="hero.name" loading="lazy">
                  <div class="t-hero-what">
                    <div class="t-v">
                      <span class="t-flag-s">{{ st.countryFlag(hero.country) }}</span>
                      {{ st.countryName(hero.country) }} · {{ hero.name }}<span class="t-mul">× {{ hero.units }}</span>
                    </div>
                    <div class="t-tl">
                      <span>{{ clock(hero.depart) }} 起飞</span>
                      <span class="t-ar">→</span>
                      <span>{{ clock(hero.land) }} 落地</span>
                      <span class="t-ar">→</span>
                      <span>{{ clock(hero.homeAgain) }} 回城</span>
                      <span class="t-tag">{{ hero.kind === 'in-stock' ? '现在有货' : '等补货' }}</span>
                      <span v-if="hero.idleMs >= 60_000" class="t-tag warn">先等 {{ fmtDuration(Math.round(hero.idleMs / 1000)) }}</span>
                    </div>
                    <div class="t-prices">
                      <span><i>买价</i><b>{{ fmtMoney(hero.buyPrice) }}</b></span>
                      <span><i>官方回收</i><b>{{ hero.cityPrice === null ? '不收' : fmtMoney(hero.cityPrice) }}</b></span>
                      <span><i>市场价</i><b>{{ fmtMoney(hero.marketPrice) }}</b></span>
                    </div>
                  </div>
                </div>
                <div class="t-kvs">
                  <div class="t-kv"><span class="t-k">要带现金</span><span class="t-kv-v">{{ fmtMoney(hero.cost) }}</span></div>
                  <div class="t-kv"><span class="t-k">利润</span><span class="t-kv-v" :class="signOf(hero.profit)">{{ signed(hero.profit) }}</span></div>
                  <div class="t-kv"><span class="t-k">每分钟</span><span class="t-kv-v">{{ signed(hero.ppm) }}</span></div>
                  <div class="t-kv"><span class="t-k">往返</span>
                    <span class="t-kv-v" :title="tripBreak(hero)">{{ tripLen(hero) }}</span>
                  </div>
                  <div class="t-kv"><span class="t-k">把握</span><span class="t-kv-v" :class="hitTone(hero.hit)">{{ fmtPct(hero.hit) }}</span></div>
                </div>
              </div>
              <div v-if="st.oneAlts.length > 1" class="t-alts">
                <div class="t-one-sort dim">
                  <span>排序</span>
                  <select class="in t-one-sort-sel" :value="st.oneSort" title="换排序只重排这批候选，不会重新联网"
                    @change="onOneSort">
                    <option v-for="s in st.oneSorts" :key="s.id" :value="s.id">{{ s.label }}</option>
                  </select>
                  <span>前 {{ st.oneAlts.length }} · 各物品都算，钱不够就往下挑</span>
                </div>
                <div class="t-alts-h dim">
                  <span>#</span><span>按所选口径排序</span>
                  <span class="num">要带</span><span class="num">利润</span><span class="num">起飞 · $/分 · 把握</span>
                </div>
                <div v-for="(c, i) in st.oneAlts" :key="c.country + '|' + c.name + '|' + c.land" class="t-alt">
                  <span class="t-alt-n">{{ i + 1 }}</span>
                  <span class="t-alt-what">
                    <img class="t-icon" :src="iconOf(c.itemId)" :alt="c.name" loading="lazy">
                    <span class="t-flag-s">{{ st.countryFlag(c.country) }}</span>
                    {{ st.countryName(c.country) }} · {{ c.name }}<span class="t-mul">× {{ c.units }}</span>
                    <span v-if="c.idleMs >= 60_000" class="t-tag">等 {{ fmtDuration(Math.round(c.idleMs / 1000)) }}</span>
                    <span class="t-alt-pp">买 {{ fmtMoney(c.buyPrice) }} · 回收 {{ c.cityPrice === null ? '不收' : fmtMoney(c.cityPrice) }} · 市价 {{ fmtMoney(c.marketPrice) }} · {{ tripLen(c) }}</span>
                  </span>
                  <div class="t-nums">
                    <span class="num dim">{{ fmtMoney(c.cost) }}</span>
                    <span class="num" :class="signOf(c.profit)">{{ signed(c.profit) }}</span>
                    <span class="num dim">{{ clock(c.depart) }} · {{ signed(c.ppm) }}/分 · {{ fmtPct(c.hit) }}</span>
                  </div>
                </div>
              </div>
            </template>
            <div v-if="st.oneResult.missing.length" class="dim t-plan-when">
              该口径下一件都没有：{{ st.oneResult.missing.map(st.countryName).join('、') }}
            </div>
            <div v-if="hero" class="dim t-plan-line">
              要带 {{ fmtMoney(hero.cost) }} 现金（= {{ hero.units }} 件 × 商店买价），到那边卖掉才回款。
            </div>
            <div class="dim t-plan-when">
              算于 {{ clock(st.oneResult.at) }}（就按那一刻的行情，不随时钟重算）
              <span v-if="st.oneStale" class="t-plan-stale">参数已改，点「重新算」再排一次</span>
            </div>
          </template>
        </div>
      </section>

      <!-- 行程（B 档）：根据当前状态排出来的今天 -->
      <section class="page-section">
        <div class="card">
          <div class="t-card-h">
            <h3>行程 · 今天接下来</h3>
            <span class="dim">{{ st.countryName(st.country) }} · 排到 {{ clock(endAt) }}</span>
            <span class="spacer"></span>
            <button class="btn btn-pri t-run" :class="{ busy: st.planRunning }" :disabled="st.planRunning || !st.haveToken"
              :aria-busy="st.planRunning ? 'true' : 'false'"
              title="按当前参数跑一次规划，结果留在下面，不随时钟重算"
              @click="st.runPlanNow()">
              <span v-if="st.planRunning" class="t-spin" aria-hidden="true"></span>
              {{ st.planRunning
                ? `计算中 · ${st.planElapsed}s`
                : (st.planResult ? '重新算' : '算行程') }}
            </button>
            <span v-if="st.planResult" class="badge" :class="st.planStale ? 'b-warn' : 'b-green'">
              {{ st.plan.legs.length }} 趟 · 合计 {{ signed(st.plan.profit) }}
            </span>
          </div>
          <div class="t-countries">
            <span class="dim">计划国家</span>
            <label v-for="c in st.countries" :key="c.code" class="t-cc" :class="{ on: selected(c.code) }">
              <input type="checkbox" :checked="selected(c.code)" @change="toggleCountry(c.code)">
              {{ c.name }}
            </label>
            <span v-if="st.planStage" class="dim">{{ st.planStage }}</span>
          </div>
          <div v-if="st.planRunning" class="t-runline" role="status" aria-live="polite">
            <span class="t-spin" aria-hidden="true"></span>
            <span>{{ st.planStage || '准备中…' }}</span>
            <span class="dim">已跑 {{ st.planElapsed }} 秒，随时可以切页，结果会留着</span>
          </div>
          <div v-if="st.planLead" class="t-lead-line dim">{{ st.planLead }}</div>
          <div v-if="st.planResult" class="dim t-plan-when">
            算于 {{ clock(st.planResult.at) }}（{{ st.planHours() }} 小时窗口 · 就按那一刻的行情，不随时钟重算）
            <span v-if="st.planStale" class="t-plan-stale">参数已改，点「重新算」再排一次</span>
          </div>
          <div v-if="!st.planResult" class="t-empty dim">
            点右上角「算行程」跑一次：会先拉各国商店与预测，再按「等待模式」把今天剩下的趟排出来。结果留在页面上，不实时重算。
          </div>
          <div v-else-if="st.plan.note" class="t-empty dim">{{ st.plan.note }}</div>
          <div v-else class="t-plan">
            <div class="t-sum">
              <div class="t-kv"><span class="t-k">趟数</span><span class="t-kv-v">{{ st.plan.legs.length }}</span></div>
              <div class="t-kv"><span class="t-k">合计利润</span><span class="t-kv-v" :class="signOf(st.plan.profit)">{{ signed(st.plan.profit) }}</span></div>
              <div class="t-kv"><span class="t-k">要带现金</span><span class="t-kv-v">{{ fmtMoney(planCash.upFront) }}</span></div>
              <div class="t-kv"><span class="t-k">本金合计</span><span class="t-kv-v dim">{{ fmtMoney(planCash.total) }}</span></div>
              <div class="t-kv"><span class="t-k">回到 Torn</span><span class="t-kv-v">{{ clock(st.plan.homeAt) }}</span></div>
            </div>
            <div class="t-legs">
              <div class="t-legs-h dim">
                <span>#</span><span>去哪 · 买什么 · 什么时候</span>
                <span class="num">要带</span><span class="num">利润</span><span class="num">$每分 · 把握</span>
              </div>
              <div v-for="(l, i) in st.plan.legs" :key="i" class="t-leg">
                <span class="t-leg-n">{{ i + 1 }}</span>
                <div class="t-leg-main">
                  <div class="t-leg-when">
                    <img class="t-icon" :src="iconOf(l.itemId)" :alt="l.itemName" loading="lazy">
                    <span class="t-flag-s">{{ st.countryFlag(l.country) }}</span>
                    {{ st.countryName(l.country) }} · {{ l.itemName }}<span class="t-mul">× {{ l.units }}</span>
                    <span class="t-tag">{{ l.kind === 'in-stock' ? '现在有货' : '等补货' }}</span>
                    <span v-if="l.oneWay" class="t-tag">单程不回</span>
                    <span class="t-alt-pp">买 {{ fmtMoney(l.buyPrice) }} · 回收 {{ l.cityPrice === null ? '不收' : fmtMoney(l.cityPrice) }} · 市价 {{ fmtMoney(l.marketPrice) }}</span>
                  </div>
                  <div class="t-tl">
                    <span>{{ clock(l.depart) }} 起飞</span>
                    <span class="t-ar">→</span>
                    <span>{{ clock(l.land) }} 落地</span>
                    <span class="t-ar">→</span>
                    <span>{{ clock(l.homeAgain) }} 回城</span>
                    <span v-if="l.idleMs >= 60_000" class="t-tag warn">先等 {{ fmtDuration(Math.round(l.idleMs / 1000)) }}</span>
                    <span v-else-if="l.restockAt" class="t-tag">{{ clock(l.restockAt) }} 补</span>
                  </div>
                </div>
                <div class="t-nums">
                  <span class="num dim">{{ fmtMoney(l.cost) }}</span>
                  <span class="num" :class="signOf(l.profit)">{{ signed(l.profit) }}</span>
                  <span class="num dim">{{ signed(l.ppm) }}/分 · <span :class="hitTone(l.hit)">{{ fmtPct(l.hit) }}</span></span>
                </div>
              </div>
            </div>
            <div class="dim t-plan-line">
              要带现金 = 每趟本金扣掉前面几趟带回来的利润（{{ fmtMoney(planCash.upFront) }} 就够跑完）；本金合计 {{ fmtMoney(planCash.total) }} 是一趟都不回款的账。
            </div>
          </div>
          <details v-if="st.planCandidates.length" class="t-cand">
            <summary class="dim">候选对照 · 每个国家此刻最好的一趟（{{ st.planCandidates.length }} 国，看它为什么没被选中）</summary>
            <div v-for="c in st.planCandidates" :key="c.country" class="t-alt t-cand-row">
              <span class="t-alt-n">{{ st.countryFlag(c.country) }}</span>
              <span class="t-alt-what">
                <img class="t-icon" :src="iconOf(c.itemId)" :alt="c.name" loading="lazy">
                {{ st.countryName(c.country) }} · {{ c.name }}<span class="t-mul">× {{ c.units }}</span>
                <span class="t-tag">{{ c.kind === 'in-stock' ? '现在有货' : '等补货' }}</span>
                <template v-if="c.idleMs >= 60_000"><span class="t-tag warn">先等 {{ fmtDuration(Math.round(c.idleMs / 1000)) }}</span></template>
                <span class="t-alt-pp">买 {{ fmtMoney(c.buyPrice) }} · 回收 {{ c.cityPrice === null ? '不收' : fmtMoney(c.cityPrice) }} · 市价 {{ fmtMoney(c.marketPrice) }}</span>
              </span>
              <div class="t-nums">
                <span class="num dim">{{ fmtMoney(c.cost) }}</span>
                <span class="num" :class="signOf(c.profit)">{{ signed(c.profit) }}</span>
                <span class="num dim">{{ clock(c.land) }} 落地 · {{ signed(c.ppm) }}/分 · {{ fmtPct(c.hit) }}</span>
              </div>
            </div>
            <div v-if="st.planMissing.length" class="t-cand-row dim">
              该口径下一件都没有：{{ st.planMissing.map(st.countryName).join('、') }}
            </div>
            <div class="dim t-cand-note">
              每国只列它自己最好的那一趟，互不占用库存；行程是拿这些候选按「每趟占用时间里的总利润」往前推的。
            </div>
          </details>
          <div class="dim t-rank-note" style="margin:6px 0 0">
            候选池 = 各计划国家商店的在售物品（每国一份 /shop + 一份 /forecasts，各约 5–56 KB）；每件利润用与看板同一个卖价口径（取高 = 商店收价 vs 玩家价 × (1−折价)），所以两边数字对得上。
          </div>
        </div>
      </section>

      <div class="t-cols">
        <!-- 商店表（A2 + A3） -->
        <section class="page-section">
          <div class="card">
            <div class="t-card-h">
              <h3>商店 · {{ st.countryName(st.country) }}</h3>
              <span v-if="st.flightMinutes" class="dim">单程 {{ st.flightMinutes }} 分钟</span>
              <span class="spacer"></span>
              <select class="in t-in" aria-label="国家" :value="st.country" @change="onCountry">
                <option v-for="c in st.countries" :key="c.code" :value="c.code">{{ c.name }}</option>
              </select>
              <select class="in t-in" aria-label="排序" :value="st.sort" @change="onSort">
                <option value="margin">按利润</option>
                <option value="ppm">按每分钟</option>
                <option value="restock">按补货</option>
                <option value="stock">按库存</option>
                <option value="name">按名称</option>
              </select>
              <select class="in t-in" aria-label="落地时刻" :value="st.landMode" @change="onLandMode">
                <option value="trip">落地：我这趟</option>
                <option value="now">落地：下一班</option>
                <option value="custom">落地：手选</option>
              </select>
              <input v-if="st.landMode === 'custom'" class="in t-in" type="datetime-local" aria-label="手选落地时刻"
                :value="customLocal" @change="onCustomAt">
            </div>

            <div class="t-params">
              <label class="t-p">
                <span class="dim">容量</span>
                <input class="in t-num" type="number" min="1" max="500" aria-label="行李箱容量" :value="st.cfg.capacity" @change="onCapacity">
              </label>
              <label class="t-p">
                <span class="dim">旅行方式</span>
                <select class="in t-in" aria-label="旅行方式" :value="st.cfg.travelType" @change="onTravelType">
                  <option value="standard">Standard</option>
                  <option value="airstrip">Airstrip</option>
                  <option value="wlt">Wind Lines</option>
                  <option value="business">Business class</option>
                </select>
              </label>
              <label class="t-p">
                <span class="dim">卖价</span>
                <select class="in t-in" aria-label="卖价口径" :value="st.cfg.sellTo" @change="onSellTo">
                  <option value="best">取高</option>
                  <option value="players">玩家</option>
                  <option value="city">城市商店</option>
                </select>
              </label>
              <span v-if="overridden" class="dim t-hint" title="只改本浏览器里的覆盖值，不会写回你在 Torn Oracle 里的设置">本地覆盖中</span>
              <span class="spacer"></span>
              <span class="t-age">{{ ageText }}</span>
            </div>

            <div v-if="st.loading && !st.rows.length" class="t-empty dim">⏳ {{ st.stage || '读取商店…' }}</div>
            <div v-else-if="!st.rows.length" class="t-empty dim">这个国家没有可买的货。</div>
            <ShellTable v-else :shell="shell" bare @sort="onSortKey">
              <tr v-for="r in st.rows" :key="r.item.item_id">
                <td>
                  <img class="t-icon" :src="iconOf(r.item.item_id)" :alt="r.item.name" loading="lazy">
                  <span class="t-nm">{{ r.item.name }}</span><span class="t-type">{{ r.item.type }}</span>
                  <span class="o-sub">
                    买 {{ fmtMoney(r.item.cost) }}
                    · 官方 {{ r.item.sell_price === null ? '不收' : fmtMoney(r.item.sell_price) }}
                    · 市价 {{ fmtMoney(r.item.market_value) }}
                  </span>
                </td>
                <td class="num">
                  <span :class="r.item.quantity > 0 ? 'go' : 'muted'">{{ fmtInt(r.item.quantity) }}</span>
                  <span class="o-sub">{{ fmtShort(r.item.market_value) }} 市价 · {{ r.item.sell_price === null ? '不收' : fmtShort(r.item.sell_price) + ' 官方' }}</span>
                </td>
                <td class="t-restock">
                  <template v-if="r.restock.kind === 'in-stock'"><span class="muted">有货</span></template>
                  <template v-else-if="r.restock.at === null"><span class="muted">没记录过补货</span></template>
                  <template v-else>
                    <span class="t-clock">{{ restockRange(r) }}</span>
                    <span class="o-sub" :class="restockTone(r)">{{ restockNote(r) }}</span>
                  </template>
                </td>
                <td class="num">
                  <span :class="signOf(r.margin)">{{ signed(r.margin) }}</span>
                  <span class="o-sub" :class="signOf(r.total)">{{ signed(r.total) }} / {{ r.units }} 件</span>
                </td>
                <td class="num">
                  <template v-if="!st.landAt"><span class="muted">—</span></template>
                  <template v-else-if="landReason(r)"><span class="muted">{{ landReason(r) }}</span></template>
                  <template v-else-if="r.landing && r.landing.hit <= 0">
                    <span class="t-clock">{{ hm(st.landAt) }}</span>
                    <span class="o-sub bad">落地时无货</span>
                  </template>
                  <template v-else-if="r.landing">
                    <span class="t-clock">{{ hm(st.landAt) }}</span>
                    <span class="o-sub" :class="hitTone(r.landing.hit)">{{ r.landing.wait ? '需等补货 · ' : '' }}{{ fmtPct(r.landing.hit) }} 把握</span>
                  </template>
                  <template v-else><span class="muted">—</span></template>
                </td>
              </tr>
            </ShellTable>
          </div>
        </section>

        <!-- 出口排行（A4，D14 加每分钟） -->
        <section class="page-section">
          <div class="card">
            <div class="t-card-h">
              <h3>出口排行</h3>
              <span class="spacer"></span>
              <span class="badge">按每分钟利润</span>
            </div>
            <div class="dim t-rank-note">bazaar 买入 → 外国商店卖出</div>
            <div v-if="!st.groupedRanks.length" class="t-empty dim">没有哪个外国商店比 bazaar 收得更高。</div>
            <div v-else class="t-ranks">
              <template v-for="g in st.groupedRanks" :key="g.country">
                <div class="t-rank-grp">
                  <span class="t-rank-grp-t">{{ st.countryName(g.country) }}</span>
                  <span class="dim">{{ g.rows.length }} 条 · 最好 {{ signed(g.rows[0].total) }}</span>
                  <span v-if="g.country === st.nextCountry" class="badge b-blue">下一站</span>
                </div>
                <div v-for="(r, i) in g.rows.slice(0, 3)" :key="r.item_id" class="t-rk" :class="{ 'is-next': g.country === st.nextCountry }">
                  <span class="t-rk-pos">{{ String(i + 1).padStart(2, '0') }}</span>
                  <div class="t-rk-main">
                    <div class="t-rk-nm">{{ r.name }}<span class="t-type">{{ r.type }}</span></div>
                    <div class="o-sub">
                      {{ r.cost_source === 'market' ? '市价买入' : 'bazaar 买入 ' + fmtMoney(r.cost) }}
                      <template v-if="r.listed !== null"> · 挂单 {{ r.listed }}</template>
                    </div>
                  </div>
                  <div class="t-rk-mt">
                    {{ signed(r.margin) }}
                    <small>{{ signed(r.ppm) }}/分 · 满箱 {{ signed(r.total) }}</small>
                  </div>
                </div>
              </template>
            </div>
          </div>
        </section>
      </div>

      <div class="page-footer">
        <div class="dim t-foot">
          容量与卖价默认继承 Torn Oracle 的 /settings，页内改动只存本地并随备份同步
          · 预测时点 {{ st.forecastsAt ? clock(st.forecastsAt) : '—' }}
        </div>
      </div>
    </template>

    <TravelConfigModal :open="configOpen" @close="configOpen = false" />
  </div>
</template>

<script setup lang="ts">
// 飞花页（docs/飞花/需求文档.md §4 A 档）：只读看板 = 站位条 + 下一站 + 商店表 + 出口排行。
// 布局沿用 .page/.page-section/.page-footer；表格走 ShellTable（UI 规范 §1.5）。
import { computed, onBeforeUnmount, onMounted, ref } from 'vue';
import { useRouter } from 'vue-router';
import ShellTable from '../components/ShellTable.vue';
import TravelConfigModal from './travel/TravelConfigModal.vue';
import { tableShell, type TableCol } from '../lib/ui/tableShell';
import { useTravelStore, type LandMode } from '../lib/stores/travel';
import { fmtInt, fmtMoney, fmtShort, fmtPct, fmtClock, fmtDuration } from '../lib/utils/format';
import { toast } from '../components/toast';
import { cashFor, type ShopRow, type ShopSort } from '../lib/travel';
import { itemIconUrl } from '../lib/economy';

const st = useTravelStore();
const router = useRouter();
const gateError = ref<string | null>(null);
const configOpen = ref(false);

const COLS: TableCol[] = [
  { key: 'item', label: '物品', w: 250, group: 'basic' },
  { key: 'stock', label: '库存', w: 130, group: 'basic', cls: 'num' },
  { key: 'restock', label: '补货', w: 150, group: 'forecast' },
  { key: 'margin', label: '利润', w: 140, group: 'basic', cls: 'num' },
  { key: 'land', label: '落地', w: 150, group: 'forecast', cls: 'num' },
];

const TIPS: Record<string, string> = {
  margin: '每件利润 = 卖价 − 买价；下面一行是按容量的满箱利润（负数=亏本，来自卖价口径或买入价）',
  land: '你落地那一刻还有货的概率：≥85% 绿 / ≥70% 黄 / 更低红；「需等补货」= 落到时得在医院等补货点',
  restock: '服务端给的补货窗口；没有记录时如实写「没记录过补货」，不猜时间',
};

const shell = computed(() => tableShell(COLS, { sortKey: st.sort, sortDir: st.sort === 'name' ? 1 : 2, tips: TIPS }));

const best = computed<ShopRow | null>(() => {
  const list = st.rows.filter((r) => (r.margin || 0) > 0);
  if (!list.length) return null;
  return list.reduce((a, b) => ((b.ppm || 0) > (a.ppm || 0) ? b : a));
});

const whereLead = computed(() => {
  const dest = st.leg?.destination;
  if (!dest) return '🏠 在 Torn';
  return dest === 'Torn' ? '🛬 返程中' : '🛫 在外';
});

const whereText = computed(() => {
  const dest = st.leg?.destination;
  if (!dest) return '可以按下一站起飞';
  return dest === 'Torn' ? '飞回 Torn' : `已到 ${st.countryName(dest)}`;
});

const ageText = computed(() => {
  const age = st.shopAge;
  if (age === null) return '尚未取到读数';
  return '读数 ' + (age < 60_000 ? Math.round(age / 1000) + ' 秒前' : fmtDuration(age / 1000) + ' 前');
});

const endAt = computed(() => st.now + (st.oracleCfg?.end_hours || 8) * 3600_000);
const overridden = computed(() => !!(st.overrides.capacity || st.overrides.travelType || st.overrides.sellTo || st.overrides.haircutPct));

const customLocal = computed(() => {
  const at = st.customAt;
  if (!at) return '';
  return new Date(at - new Date(at).getTimezoneOffset() * 60000).toISOString().slice(0, 16);
});

/** 单趟推荐的大卡片：就是下方列表的第 1 条（store 里同源，页面不再自己挑一次） */
const hero = computed(() => st.oneHero);
const planCash = computed(() => cashFor(st.plan.legs));

/**
 * 页面一律按浏览器本地时区显示（东八区 = +480 分钟）。
 * 服务端给的都是 UTC 秒/毫秒，Torn 自己的日志也按 UTC 写，但这里看的是「我几点飞」。
 */
const TZ_OFFSET = -new Date().getTimezoneOffset();
const hm = (t: number | null): string => (t ? fmtClock(Math.floor(t / 1000), TZ_OFFSET).slice(6) : '—');
/** 跨天就把日期带上，免得「02:15 起飞 · 23:40 落地」被读成同一趟当天 */
function clock(t: number | null): string {
  if (!t) return '—';
  const full = fmtClock(Math.floor(t / 1000), TZ_OFFSET);
  const today = fmtClock(Math.floor(st.now / 1000), TZ_OFFSET).slice(0, 5);
  return full.slice(0, 5) === today ? full.slice(6) : full;
}
const countdown = (ms: number): string => fmtDuration(Math.ceil(Math.max(0, ms) / 1000));

/** 往返时长（D28）：单程票就没有回程那一段 */
type TripLen = { depart: number; land: number; homeAgain: number; oneWay: boolean };
const tripLen = (c: TripLen): string =>
  (c.oneWay ? '单程 ' : '往返 ') + fmtDuration(Math.round(st.roundTripMs(c) / 1000));
/** 悬停看拆解：去程 / 落地买货或等补货 / 回程（回程与去程同一段航程） */
function tripBreak(c: TripLen): string {
  const out = Math.round((c.land - c.depart) / 60_000);
  if (c.oneWay) return `去程 ${out} 分钟，这一趟不再回城`;
  const stay = Math.round((c.homeAgain - c.land) / 60_000);
  return `去程 ${out} 分钟 · 落地买货/等补货 ${stay} 分钟 · 回程 ${out} 分钟`;
}
/** 换排序：只重排手里的池子，不重新联网（下次点「算单趟」按新口径重取） */
function onOneSort(e: Event): void {
  st.setOneSort((e.target as HTMLSelectElement).value as typeof st.oneSort);
}

/** 物品图标：Torn 官方 id 规则直链（展示资源，不是请求接口） */
const iconOf = (itemId: number): string => itemIconUrl(itemId);

function signOf(n: number | null): string {
  if (n === null) return 'muted';
  return n > 0 ? 'go' : n < 0 ? 'bad' : 'muted';
}
function signed(n: number | null): string {
  if (n === null) return '—';
  return (n >= 0 ? '+' : '−') + fmtMoney(Math.abs(n));
}

function onCountry(e: Event): void { void st.setCountry((e.target as HTMLSelectElement).value); }
function onSort(e: Event): void { st.setSort((e.target as HTMLSelectElement).value as ShopSort); }
function onSortKey(key: string): void {
  const map: Record<string, ShopSort> = { name: 'name', margin: 'margin', restock: 'restock', stock: 'stock' };
  if (map[key]) st.setSort(map[key]);
}
function selected(code: string): boolean {
  return st.planCountries.length ? st.planCountries.includes(code) : true;
}
function toggleCountry(code: string): void {
  const all = st.countries.map((c) => c.code);
  const base = st.planCountries.length ? st.planCountries.slice() : all.slice();
  const next = base.includes(code) ? base.filter((c) => c !== code) : [...base, code];
  // 全选时回落到「空 = 全部」，避免存一份和 all 完全相同的名单
  void st.setPlanCountries(next.length === all.length ? [] : next);
}

function onLandMode(e: Event): void { st.setLandMode((e.target as HTMLSelectElement).value as LandMode); }
function onCustomAt(e: Event): void {
  const at = Date.parse((e.target as HTMLInputElement).value);
  st.setCustomAt(Number.isFinite(at) ? at : null);
}
function onCapacity(e: Event): void {
  const n = Math.round(Number((e.target as HTMLInputElement).value));
  if (!(n >= 1 && n <= 500)) { toast('容量要在 1–500 之间', 'warning'); return; }
  void st.patchOverrides({ capacity: n });
}
function onTravelType(e: Event): void { void st.patchOverrides({ travelType: (e.target as HTMLSelectElement).value }); }
function onSellTo(e: Event): void {
  void st.patchOverrides({ sellTo: (e.target as HTMLSelectElement).value as 'players' | 'city' | 'best' });
}

/** 补货：时间窗 + 倒计时；未记录时如实说明，不猜 */
function restockRange(r: ShopRow): string {
  const from = r.restock.at;
  if (from === null) return '—';
  return r.restock.to ? `${hm(from)}–${hm(r.restock.to)}` : hm(from);
}
function restockNote(r: ShopRow): string {
  const from = r.restock.at;
  if (from === null) return '';
  const left = from - st.now;
  return left <= 0 ? '已到点' : '还有 ' + countdown(left);
}
function restockTone(r: ShopRow): string {
  const from = r.restock.at;
  return from !== null && from - st.now <= 0 ? 'warn' : '';
}

/** 落地：没有预测时把服务端给的原因原样写出来（不编数字） */
function landReason(r: ShopRow): string {
  if (r.landing && r.landing.source !== 'none') return '';
  const reason = st.batch?.reasons[String(r.item.item_id)];
  if (reason?.reason === 'no_restock_estimate') return '没记录过补货';
  if (reason?.reason === 'no_depletion') return '没记录过售罄';
  return '';
}
/** 落地把握的底色：≥85% 绿 / ≥70% 黄 / 更低红 */
function hitTone(hit: number | null): string {
  const p = (hit || 0) * 100;
  return p >= 85 ? 'go' : p >= 70 ? 'warn' : 'bad';
}

function goSettings(): void { void router.push({ path: '/settings', hash: '#oracle' }); }

onMounted(() => { void st.init(); });
onBeforeUnmount(() => { st.stopLoops(); });
</script>
