<template>
  <div class="tr-page">
    <!-- 骨架（首载） -->
    <div v-if="t.loading" class="card">
      <div class="panel-title">训练规划</div>
      <div class="dim" style="margin:4px 0 10px">⏳ 加载快照与参数…</div>
      <div v-for="i in 5" :key="i" class="skel"><span style="width:85%"></span></div>
    </div>

    <template v-else>
      <div class="tr-grid">
        <div class="tr-col">
          <!-- ① 结论条：一屏只回答「还要多久、要花多少」 -->
          <div class="card tr-card">
            <template v-if="latestValid && focusPlan">
              <div class="v-top">
                <span>{{ STAT_LABELS[t.focus] }}</span>
                <span class="num">{{ fmtShort(focusPlan.value) }} → {{ fmtShort(focusPlan.target) }}</span>
              </div>
              <div class="v-hero">
                <template v-if="focusPlan.days === 0">
                  <span class="v-days num">已达成</span>
                </template>
                <template v-else-if="focusPlan.days != null">
                  <span class="v-days num">{{ focusPlan.days }}<small>天</small></span>
                  <span class="v-eta">到达 <b class="num">{{ eta }}</b></span>
                </template>
                <template v-else>
                  <span class="v-days num" style="color:var(--c-dim)">—</span>
                  <span class="v-eta">{{ noForecastReason }}</span>
                </template>
                <span class="spacer"></span>
                <span class="v-cost" v-if="focusPlan.days">需花费 <b class="num">{{ money(total) }}</b></span>
              </div>
              <div class="v-track"><span :style="{ width: progressOf(focusPlan) + '%' }"></span></div>
              <div class="v-sub">
                <span>还差 <span class="num">{{ fmtShort(Math.max(0, focusPlan.target - focusPlan.value)) }}</span></span>
                <span v-if="focusPlan.days">
                  日均 <span class="num">{{ fmtShort(focusPlan.dailyGain) }}</span> → 末日
                  <span class="num">{{ fmtShort(focusPlan.dailyGainEnd) }}</span>
                </span>
                <span class="hint">公式模拟口径（参数决定天数）</span>
              </div>
            </template>
            <template v-else>
              <div class="v-top"><span>训练规划</span></div>
              <div class="v-hero"><span class="v-days num" style="color:var(--c-dim)">—</span></div>
              <div class="dim" style="font-size:12px;margin-top:8px">
                {{ latest ? '最新快照数据无效（四维全 0）' : '还没有快照' }}——点「更多数据」里的「立即快照」记下今天四维，明天起即可计算。
              </div>
            </template>
            <div v-if="simGym" class="tr-alert">
              <div>· 正在按 <b>{{ simGym.name }}</b> 模拟（你在 <b>{{ autoGymName }}</b>）——上面的天数是那家馆的口径，不是你现在这家馆</div>
            </div>
            <div v-if="issues.length" class="tr-alert">
              <div v-for="(msg, i) in issues" :key="i">· {{ msg }}</div>
            </div>
          </div>

          <!-- ② 聚焦详情：锻炼一次的增量与目标 -->
          <div class="card tr-card">
            <div class="f-line">
              <span class="k">锻炼一次</span>
              <span class="f-gain num">{{ nextPerTrain > 0 ? '+' + fmtInt(nextPerTrain) : '—' }}</span>
              <span class="k">{{ STAT_LABELS[t.focus] }}</span>
              <span class="k hint">期望值</span>
            </div>
            <div class="f-band" v-if="focusBand">
              单次实测会落在 <span class="num">{{ fmtInt(focusBand.lo) }} – {{ fmtInt(focusBand.hi) }}</span>
              （公式随机项 ±{{ (focusBand.pct * 100).toFixed(2) }}%，长期按期望值累计）
            </div>
            <div class="f-basis">
              {{ effectiveGym?.name ?? '—' }} · {{ effectiveGym?.energy ?? '—' }}e/次 · dots {{ focusDots.toFixed(1) }}
              · 加成 ×{{ bonusMult.toFixed(3) }} · Happy 本枪 <span class="num">{{ fmtInt(happyNext) }}</span><span class="hint">（{{ happySrc }}）</span>
              · 长线按 <span class="num">{{ fmtInt(happyPlan) }}</span><span class="hint">（满状态）</span>
            </div>
            <div class="f-band" v-if="simGym">
              ⚠ 这一枪是按 <b>{{ simGym.name }}</b> 算的（你在 <b>{{ autoGymName }}</b>）；要看你实际那家馆，
              <a href="#" @click.prevent="pickGym(null)">回到当前馆</a>
            </div>
            <div class="f-band" v-if="happySensitivity > 0">
              Happy 会随每次训练掉（{{ effectiveGym?.energy ?? 0 }}e 约掉
              <span class="num">{{ Math.round((effectiveGym?.energy ?? 0) * 0.6) }}</span>）：每降 <span class="num">1,000</span> happy，单枪
              <span class="num">−{{ fmtInt(happySensitivity) }}</span>。连练时增益会一点点走低是正常的
            </div>
            <div class="f-goal">
              <span>目标</span>
              <input v-model.number="targetInput" type="number" class="inp" style="width:150px"
                :placeholder="`默认 ${fmtShort(defaultTargetVal)}（<1b → 1b，以上每 +1b）`">
              <span class="hint">留空 = 下一个 1b 里程碑</span>
            </div>
          </div>

          <!-- ③ 计划与费用（常驻，改完即时重算） -->
          <div class="card tr-card">
            <div class="sec-head"><h2>计划与费用</h2><span class="hint">改动即时重算</span></div>
            <div class="ctl">
              <div class="wide gym-pick">
                <div class="gp-head">
                  <span class="gp-title">健身房</span>
                  <span class="hint">点子行 = 按该馆模拟（不改你在游戏里的馆） · 列 = 该馆对该属性的 dots（0 不可练）</span>
                </div>
                <div v-if="simGym" class="gp-sim">
                  <span>
                    正在按 <b>{{ simGym.name }}</b> 模拟（{{ simGym.energy }}e/次 · 聚焦属性 dots {{ focusDots.toFixed(1) }}）；
                    你在游戏里是 <b>{{ autoGymName }}</b>。天数、单枪增量、费用全部按这家馆算
                  </span>
                  <button class="btn" @click="pickGym(null)">回到当前馆</button>
                </div>
                <div class="gp-scroll">
                  <table class="gp-table">
                    <thead>
                      <tr>
                        <th class="gp-name">健身房</th>
                        <th v-for="s in STAT_KEYS" :key="s" class="gp-dot" :class="{ 'gp-focus': s === t.focus }">{{ STAT_LABELS[s] }}</th>
                        <th class="gp-e">e/次</th>
                        <th class="gp-tag"></th>
                      </tr>
                    </thead>
                    <tbody>
                      <tr v-for="row in gymRows" :key="row.key" class="gp-row"
                        :class="{ on: row.selected }" @click="pickGym(row.id)"
                        :title="row.reqText ? `解锁条件：${row.reqText}${row.req?.detail ? '；当前：' + row.req.detail : ''}` : ''">
                        <td class="gp-name">
                          <div class="gp-nm">{{ row.name }}<span v-if="row.sim" class="gp-cur sim">模拟中</span><span v-else-if="row.isCurrent" class="gp-cur">当前馆</span></div>
                          <div v-if="row.note" class="gp-req" :class="{ bad: row.req?.met === false }">{{ row.note }}</div>
                        </td>
                        <td v-for="s in STAT_KEYS" :key="s" class="num gp-dot"
                          :class="{ 'gp-focus': s === t.focus, zero: !(row.dots && row.dots[s] > 0) }">
                          {{ row.dots ? (row.dots[s] > 0 ? row.dots[s].toFixed(1) : '—') : '—' }}
                        </td>
                        <td class="num gp-e">{{ row.energy ?? '—' }}</td>
                        <td class="gp-tag">
                          <span v-if="!row.unlocked" class="tag warn">未解锁</span>
                          <span v-else-if="row.special" class="tag">专业</span>
                        </td>
                      </tr>
                    </tbody>
                  </table>
                </div>
              </div>
              <label>每日能量
                <div class="row">
                  <input v-model.number="t.params.dailyEnergy" type="number" class="inp">
                  <button class="btn" title="手册口径：实际可达" @click="t.params.dailyEnergy = 1500">1500</button>
                  <button class="btn" title="理论满打：3×250+150+720" @click="t.params.dailyEnergy = 1620">1620</button>
                </div>
              </label>
              <label>每日 xan 数
                <input v-model.number="t.params.xans" type="number" class="inp" min="0" max="10">
              </label>
              <label class="chk wide"><input v-model="t.params.refill" type="checkbox"> 每日 1 次 point refill（{{ REFILL_POINTS }} 点）</label>
            </div>
            <div v-if="effectiveGym" class="gp-note" :class="{ bad: selectedRow?.req?.met === false }">
              <div>
                <b>{{ effectiveGym.name }}</b>
                <span class="sep">·</span>会费 {{ moneyShort(effectiveGym.cost) }}
                <span class="sep">·</span>{{ reqStateText(selectedRow?.req ?? null, effectiveGym.req.kind === 'exp') }}
              </div>
              <div class="gp-cond">
                门槛：{{ effectiveGym.special ? gymConditionText(effectiveGym) : gymRequirementText(effectiveGym) }}
                <template v-if="selectedDetail">
                  <span class="sep">·</span>{{ selectedDetail }}
                </template>
              </div>
              <div v-if="selectedRow?.req?.met === false" class="gp-note-warn">
                {{ selectedWarn }}
              </div>
              <div v-else-if="selectedRow?.req?.met === null && effectiveGym.special" class="gp-note-warn">
                门槛无法判定（缺快照或该数据 API 不提供）；天数仍按这家馆的 dots 模拟
              </div>
            </div>

            <div class="divider"></div>

            <div class="money">
              <span class="k">日成本</span>
              <span class="num">{{ money(costPerDay) }}</span>
              <span class="sub">（xan {{ fmtMoney(t.params.xans * (effXan ?? 0)) }} + refill {{ fmtMoney(t.params.refill ? REFILL_POINTS * (effPoint ?? 0) : 0) }}）</span>
              <span class="spacer"></span>
              <span class="k">到目标</span>
              <b class="num">{{ focusPlan?.days ? money(total) : '—' }}</b>
            </div>
            <div class="ctl" style="margin-top:8px">
              <label>Xanax 单价（自动 {{ xanAutoLine }}）
                <input v-model.number="t.params.xanPriceManual" type="number" class="inp" placeholder="留空 = 自动价">
              </label>
              <label>点数单价·每点（自动 {{ pointAutoLine }}）
                <input v-model.number="t.params.pointPriceManual" type="number" class="inp" placeholder="留空 = 自动价">
              </label>
            </div>
            <div class="xanmeter" :class="{ warn: xanOver && !xanSteady }">
              <span>xan 终身</span>
              <span class="bar"><span :style="{ width: xanPct + '%' }"></span></span>
              <span class="num">{{ fmtInt(xantaken) }} / {{ XAN_CAP }}</span>
              <span class="hint">{{ xanNote }}</span>
            </div>

            <details class="adv">
              <summary class="hint">高级参数</summary>
              <div class="ctl" style="margin-top:6px">
                <label>Happy 覆盖（留空 = 本枪取当前 {{ fmtInt(latest?.happyCur ?? 0) }}／长线取满状态 {{ fmtInt(latest?.happyMax ?? 0) }}）
                  <input v-model.number="happyInput" type="number" class="inp" placeholder="普通 1000 / PI 5025">
                </label>
                <label>有效训练日占比 %（覆盖 OD 住院等损耗）
                  <input v-model.number="t.params.utilizationPct" type="number" class="inp">
                </label>
              </div>
            </details>

            <div class="p-actions">
              <button class="btn btn-pri" @click="t.saveParams()">保存计划</button>
              <span class="hint">当前改动已参与计算，保存后跨会话保留</span>
            </div>
            <div v-if="priceMissing" class="hint" style="margin-top:6px">
              自动价缺失（{{ missingNames }}）——上方手填即可参与计算，或点「↻ 刷新市场价」。
            </div>
            <div style="margin-top:6px"><button class="btn" :disabled="pricesLoading" @click="reloadPrices">↻ 刷新市场价</button></div>
          </div>
        </div>

        <div class="tr-col">
          <!-- ④ 四维对比：天数为主口径，花费随行 -->
          <div class="card tr-card">
            <div class="sec-head">
              <h2>四维对比</h2><span class="hint">天数 = 到下一个里程碑 · 点一行切换聚焦</span>
            </div>
            <div v-if="!plans.length" class="dim" style="font-size:12px;margin-top:6px">
              未识别当前健身房——上面「计划与费用」里手选一个即可
            </div>
            <div v-for="p in plans" :key="p.stat" class="qrow"
              :class="{ on: p.stat === t.focus, off: p.dots <= 0 }" @click="void t.setFocus(p.stat)">
              <div class="qrow-l1">
                <span class="qname">{{ STAT_LABELS[p.stat] }}</span>
                <span v-if="p.dots <= 0" class="qbadge warn">本馆不可练</span>
                <span v-else-if="p.days != null && p.days === fastest" class="qbadge star">最快</span>
                <span v-if="p.bonusMult > 1.001" class="qbadge">+{{ Math.round((p.bonusMult - 1) * 100) }}%</span>
                <span class="qdays num" :style="p.days == null ? 'color:var(--c-dim)' : ''">
                  {{ p.days === 0 ? '已达成' : (p.days ?? '—') }}<small v-if="p.days">天</small>
                </span>
              </div>
              <div class="qrow-l2">
                <span class="qval num">{{ fmtShort(p.value) }} → {{ fmtShort(p.target) }}</span>
                <span class="qtrack"><span :style="{ width: progressOf(p) + '%' }"></span></span>
                <span class="qpct num">{{ progressOf(p).toFixed(0) }}%</span>
                <span class="qcost num">{{ p.days ? money(p.days * costPerDay) : '—' }}</span>
              </div>
            </div>
          </div>

          <!-- ⑤ 加成来源：四维乘数常显，清单可勾选/改幅度 -->
          <div class="card tr-card">
            <div class="sec-head"><h2>加成来源</h2><span class="hint">按属性连乘 · 勾选即时生效</span></div>
            <div class="mult-row">
              <span v-for="s in STAT_KEYS" :key="s">{{ STAT_LABELS[s] }} <b class="num">×{{ bonusByStat[s].toFixed(3) }}</b></span>
            </div>
            <table class="src">
              <thead><tr><th style="width:30px">计入</th><th>来源</th><th style="width:46px">作用</th><th style="width:62px">幅度</th></tr></thead>
              <tbody>
                <tr v-for="r in bonusRows" :key="r.id" :class="{ off: !r.enabled }">
                  <td><input type="checkbox" v-model="r.enabled" @change="onBonusToggle(r)"></td>
                  <td class="src-name">
                    <div class="src-line">
                      <span class="src-cat">{{ r.groupLabel }}</span>
                      <span>{{ r.sourceName }}</span>
                      <span :class="r.detected ? 'c-ok' : 'c-bad'" class="src-tag">{{ r.detected ? 'API' : '手填' }}</span>
                    </div>
                    <div v-if="r.detail" class="src-sub">{{ r.detail }}</div>
                  </td>
                  <td>{{ r.scope === 'all' ? '全部' : STAT_LABELS[r.scope] }}</td>
                  <td><input type="number" class="inp tiny" :value="r.pct" @change="onBonusPct(r, $event)">%</td>
                </tr>
              </tbody>
            </table>
            <div class="hint" style="margin-top:6px">
              名字按官方条目反查：帮派 Steadfast 训练线 / 教育课程代码 / 公司特技 / 房产设施 / 书名。
              全部 gym gains 相乘叠加；被动属性加成（passive bonus）不计入。
            </div>
            <div v-if="!perkHits.length" class="hint c-bad" style="margin-top:4px">
              perks API 未返回任何 gym gains 条目——如有教育/帮派加成却没识别到，请复制原始响应反馈。
            </div>
            <details class="adv">
              <summary class="hint">perks 原始响应 / 恢复默认</summary>
              <div class="row" style="margin-top:6px">
                <button class="btn" @click="copyPerkRaw">复制 perks 响应</button>
                <button class="btn" @click="resetBonusOverrides">恢复 API 默认</button>
              </div>
              <pre class="perkraw">{{ perkRawText }}</pre>
            </details>
          </div>

          <!-- ⑥ 更多数据：快照与口径，默认收起 -->
          <details class="more">
            <summary>▾ 更多数据（快照记录 / 实测校准 / 计算口径）</summary>
            <div class="more-body">
              <div class="row" style="flex-wrap:wrap">
                <button class="btn" :disabled="t.collecting" title="记录今日快照（每日至多一条，先到先得）"
                  @click="t.tryCollect(true)">⤓ 立即快照</button>
                <button class="btn" :disabled="t.collecting" title="覆盖重拍今日快照" @click="t.recollectToday">↺ 覆盖</button>
                <span class="hint">快照 {{ t.snapshots.length }} 天 · 最新 {{ latest?.date ?? '—' }}</span>
              </div>
              <div v-if="measLine" class="hint">{{ measLine }}</div>
              <table v-if="histRows.length" class="hist">
                <thead>
                  <tr><th>日期</th><th>力量</th><th>防御</th><th>速度</th><th>敏捷</th><th>Δ{{ STAT_LABELS[t.focus] }}</th><th>Happy</th><th>xan 累计</th></tr>
                </thead>
                <tbody>
                  <tr v-for="r in histRows" :key="r.snap.date">
                    <td>{{ r.snap.date }}</td>
                    <td class="num">{{ fmtShort(r.snap.strength) }}</td>
                    <td class="num">{{ fmtShort(r.snap.defense) }}</td>
                    <td class="num">{{ fmtShort(r.snap.speed) }}</td>
                    <td class="num">{{ fmtShort(r.snap.dexterity) }}</td>
                    <td class="num">{{ r.delta == null ? '—' : (r.delta > 0 ? '+' : '') + fmtShort(r.delta) }}</td>
                    <td class="num">{{ fmtInt(r.snap.happyCur) }}</td>
                    <td class="num">{{ fmtInt(r.snap.xantaken) }}</td>
                  </tr>
                </tbody>
              </table>
              <div class="caliber">
                <div style="color:#9fb0c0;margin-bottom:4px">计算口径</div>
                单次增益 = S_p(该属性, Happy) ÷ 200000 × dots × 单次能量 × ∏(1+Pᵢ)，随机项 ±C 期望为 0 已省略；
                软上限只作用于 50m 以上的属性值。天数 = 逐日复利外推（每天用当天属性重算单次增益再累加），
                完全由参数与当前属性决定，不受历史实测速率影响；健身房 / 每日能量 / 加成勾选改动即时生效。
                上方实测日均只用于对账（偏差 &gt; 10% 多为实际能量 / Happy / 加成与参数不符）。
                花费 = 天数 ×（xan 数 × xan 单价 + refill {{ REFILL_POINTS }} 点 × 点数单价）。
                快照取 API 基础属性（不受 xan 减益影响）；到达日期按本地日历。
              </div>
            </div>
          </details>
        </div>
      </div>

      <!-- ⑦ 实际锻炼记录：按 Torn 日聚合本地已采集的官方日志（只读，不触发补采） -->
      <div class="card tr-card tr-log">
        <div class="sec-head">
          <h2>实际锻炼记录</h2>
          <div class="row">
            <button v-for="n in LOG_DAYS" :key="n" class="btn tl-btn"
              :class="{ 'btn-pri': t.gymLogDays === n }" @click="setLogDays(n)">{{ n }}天</button>
          </div>
        </div>
        <div class="hint tl-note">按 Torn 日（UTC 00:00 切 / 北京 08:00）统计本地已采集日志；「—」= 当天无 gym 记录或日志未采集。</div>
        <div v-if="t.gymLogLoading && !t.gymLogView" class="dim" style="font-size:12px;margin-top:6px">⏳ 读取本地日志…</div>
        <template v-else-if="t.gymLogView">
          <div class="tl-sum">
            <span>日均能量 <b class="num">{{ fmtInt(avg(t.gymLogView.total.energy)) }}</b></span>
            <span>日均 Happy <b class="num">{{ fmtInt(avg(t.gymLogView.total.happy)) }}</b></span>
            <span>日均属性
              <b v-for="s in STAT_KEYS" :key="s" class="num">+{{ fmtInt(avg(t.gymLogView.total[s])) }} {{ STAT_LABELS[s] }}</b>
            </span>
            <span class="hint">共 {{ fmtInt(t.gymLogView.total.trains) }} 枪 / {{ fmtInt(t.gymLogView.total.logCount) }} 条日志</span>
          </div>
          <div class="tl-wrap">
            <table class="tl-table">
              <thead>
                <tr>
                  <th>日期</th><th>枪数</th><th>能量</th><th>Happy</th>
                  <th>力量+</th><th>防御+</th><th>速度+</th><th>敏捷+</th><th class="tl-gym">健身房</th>
                </tr>
              </thead>
              <tbody>
                <tr v-for="r in logRows" :key="r.date">
                  <td>{{ r.date }}</td>
                  <td class="num">{{ cell(r.trains, r.logCount) }}</td>
                  <td class="num">{{ cell(r.energy, r.logCount) }}</td>
                  <td class="num">{{ cell(r.happy, r.logCount) }}</td>
                  <td class="num">{{ cell(r.strength, r.logCount) }}</td>
                  <td class="num">{{ cell(r.defense, r.logCount) }}</td>
                  <td class="num">{{ cell(r.speed, r.logCount) }}</td>
                  <td class="num">{{ cell(r.dexterity, r.logCount) }}</td>
                  <td class="tl-gym">{{ gymNamesOf(r.gyms) }}</td>
                </tr>
              </tbody>
              <tfoot>
                <tr>
                  <td>合计</td>
                  <td class="num">{{ fmtInt(t.gymLogView.total.trains) }}</td>
                  <td class="num">{{ fmtInt(t.gymLogView.total.energy) }}</td>
                  <td class="num">{{ fmtInt(t.gymLogView.total.happy) }}</td>
                  <td class="num">{{ fmtInt(t.gymLogView.total.strength) }}</td>
                  <td class="num">{{ fmtInt(t.gymLogView.total.defense) }}</td>
                  <td class="num">{{ fmtInt(t.gymLogView.total.speed) }}</td>
                  <td class="num">{{ fmtInt(t.gymLogView.total.dexterity) }}</td>
                  <td></td>
                </tr>
                <tr>
                  <td>日均</td>
                  <td class="num">{{ fmtInt(avg(t.gymLogView.total.trains)) }}</td>
                  <td class="num">{{ fmtInt(avg(t.gymLogView.total.energy)) }}</td>
                  <td class="num">{{ fmtInt(avg(t.gymLogView.total.happy)) }}</td>
                  <td class="num">{{ fmtInt(avg(t.gymLogView.total.strength)) }}</td>
                  <td class="num">{{ fmtInt(avg(t.gymLogView.total.defense)) }}</td>
                  <td class="num">{{ fmtInt(avg(t.gymLogView.total.speed)) }}</td>
                  <td class="num">{{ fmtInt(avg(t.gymLogView.total.dexterity)) }}</td>
                  <td></td>
                </tr>
              </tfoot>
            </table>
          </div>
        </template>
        <div v-else class="dim" style="font-size:12px;margin-top:6px">暂无日志数据。</div>
      </div>
    </template>
  </div>
</template>

<script setup lang="ts">
// 训练规划页（#/training，v0.5.13 重构为「结论优先」形态）：
// 结论条（还要多久 / 要花多少）→ 聚焦详情（单次增量 + 目标）→ 计划与费用（常驻）｜四维对比（天数）→ 加成来源 → 更多数据。
// 视图只做渲染与转发；推导全部来自 lib/training 纯函数（技术文档 §1 分层纪律）。
import { computed, onMounted, ref, watch } from 'vue';
import { useTrainingStore } from '../lib/stores/training';
import { CONFIG } from '../lib/core/config';
import { toast } from '../components/toast';
import { fmtInt, fmtMoney, fmtShort } from '../lib/utils/format';
// 全部经已发布 barrel 导入（eslint 规则 A）；派生逻辑在 lib/training/viewModel.ts（纯函数，有单测），
// 视图只转发，不再自己算天数/费用/门槛（审核 R2）
import {
  STAT_KEYS, STAT_LABELS, gymById, gymConditionText, gymDots, gymRequirementText, xanBudget, buildBonusRows,
  latestOf, validOf, statsOf, effectiveGymOf, autoGymNameOf, simGymOf,
  bonusRowsOf, bonusByStatOf, happyNextOf, happyPlanOf, happySrcOf, happySensitivityOf,
  nextPerTrainOf, focusBandOf, plansOf, focusPlanOf, fastestOf, progressOf as progressOfView,
  driftOf as driftOfView, measLineOf, etaOf, noForecastReasonOf,
  xanPctOf, xanNeedOf, xanNoteOf, costPerDayOf, issuesOf, gymRowsOf, selectedRowOf,
  selectedDetailOf, selectedWarnOf, histRowsOf, defaultTargetOf, moneyShort, reqStateText,
  type StatKey, type StatPlan, type TrainingSnapshot, type BonusRow, type GymRow,
} from '../lib/training';

const t = useTrainingStore();
const REFILL_POINTS = CONFIG.TRAINING_REFILL_POINTS;
const XAN_CAP = CONFIG.TRAINING_XAN_LIFETIME_CAP;
const pricesLoading = ref(false);

onMounted(() => { void t.init(); });

// ── 快照基础量（派生全在 lib/training/viewModel.ts，视图只转发；审核 R2） ──
const latest = computed<TrainingSnapshot | null>(() => latestOf(t.snapshots));
const latestValid = computed(() => validOf(latest.value));
const statsOfLatest = computed(() => statsOf(latest.value));

// ── 健身房 / 加成 ──
const effectiveGym = computed(() => effectiveGymOf(t.params, t.gymInfo));
const autoGymName = computed(() => autoGymNameOf(t.gymInfo));
/** 正在模拟别家馆（点了表里某行却不是游戏里的当前馆）——所有结论都要为此加一句说明 */
const simGym = computed(() => simGymOf(t.params, t.gymInfo));

/** 健身房选择表：一行一馆、四维 dots 各占一列，聚焦属性列高亮（横比四维，不用开下拉逐条读） */
const gymRows = computed<GymRow[]>(() => gymRowsOf({
  gymInfo: t.gymInfo,
  params: t.params,
  stats: latestValid.value ? statsOfLatest.value : null,
  drugs: latest.value ? { xan: Number(latest.value.xantaken) || 0, ext: Number(latest.value.exttaken) || 0 } : null,
  autoName: autoGymName.value,
}));
const selectedRow = computed<GymRow | null>(() => selectedRowOf(gymRows.value));
const selectedDetail = computed<string>(() => selectedDetailOf(selectedRow.value, effectiveGym.value));
const selectedWarn = computed<string>(() => selectedWarnOf(selectedRow.value, effectiveGym.value));
function pickGym(id: number | null): void { t.params.gymId = id; }
const focusDots = computed(() => (effectiveGym.value ? gymDots(effectiveGym.value, t.focus) : 0));
/** 「锻炼一次」的期望增益：按当前 happy */
const nextPerTrain = computed(() => nextPerTrainOf(latest.value, effectiveGym.value, t.focus, happyNext.value, bonusByStat.value));
const focusBand = computed(() => focusBandOf(nextPerTrain.value, t.focus));

const perkHits = computed(() => t.gymInfo.perkHits ?? []);
const extraMultPct = computed(() => Number(t.params.extraMultPct) || 0);

/** 加成来源清单（行状态唯一来源 = params.bonusOverrides；store 异步载入参数后重建即生效） */
const bonusRows = ref<BonusRow[]>([]);
watch(
  [perkHits, () => t.params.extraMultPct, () => t.params.bonusOverrides],
  () => { bonusRows.value = bonusRowsOf(t.gymInfo, t.params); },
  { immediate: true, deep: true },
);
const bonusByStat = computed(() => bonusByStatOf(bonusRows.value));
const bonusMult = computed(() => bonusByStat.value[t.focus]);

function onBonusToggle(r: BonusRow) {
  const ov = t.params.bonusOverrides ?? (t.params.bonusOverrides = {});
  ov[r.id] = { ...(ov[r.id] ?? {}), enabled: r.enabled };
}
function onBonusPct(r: BonusRow, e: Event) {
  const v = Number((e.target as HTMLInputElement).value);
  r.pct = Number.isFinite(v) ? v : 0;
  const ov = t.params.bonusOverrides ?? (t.params.bonusOverrides = {});
  ov[r.id] = { ...(ov[r.id] ?? {}), pct: r.pct };
}
function resetBonusOverrides() {
  t.params.bonusOverrides = {};
  bonusRows.value = buildBonusRows(perkHits.value, {}, extraMultPct.value);
}
const perkRawText = computed(() => {
  const raw = t.gymInfo.perkRaw;
  if (!raw) return '（无 perks 响应：可能是 API 失败或尚未加载）';
  try { return JSON.stringify(raw, null, 2); } catch { return String(raw); }
});
async function copyPerkRaw() {
  try {
    await navigator.clipboard.writeText(perkRawText.value);
    toast('perks 响应已复制到剪贴板', 'success');
  } catch {
    toast('复制失败，请手动选中下方文本', 'warning');
  }
}

// ── Happy / 目标 ──
// 单枪与长线用两个基准（用户口径，2026-11-29）：
//   ① 「锻炼一次」的推测用**当前** happy —— Happy 项是连续 ln(1+H/250)，每枪掉 10-15 点会直接反映到这一枪上；
//   ② 一切长线计算（四维天数、日成本、到目标花费、校准）用 happy 能量条的**上限** ——
//      不模拟一天内 happy 的递减，按长期维持满状态附近练来估。
const happyNext = computed(() => happyNextOf(latest.value, t.params));
const happyPlan = computed(() => happyPlanOf(latest.value, t.params));
const happySrc = computed(() => happySrcOf(latest.value, t.params, Date.now()));
/** happy 每降 1,000，单枪少多少（连续 ln 项 → 斜率随 happy 变化，直接两次求值） */
const happySensitivity = computed(() => happySensitivityOf(latest.value, effectiveGym.value, t.focus, happyNext.value, bonusByStat.value));
const happyInput = computed<number | null>({
  get: () => t.params.happyOverride,
  set: (v) => { t.params.happyOverride = v; },
});
const defaultTargetVal = computed(() => defaultTargetOf(latest.value, t.focus));
const targetInput = computed<number | null>({
  get: () => t.params.customTargets[t.focus] ?? null,
  set: (v) => {
    const n = Number(v);
    if (Number.isFinite(n) && n > 0) t.params.customTargets[t.focus] = n;
    else delete t.params.customTargets[t.focus];
  },
});

// ── 四维计划（天数口径） ──
/** 每属性实测日均（模式 A，≥1 条差值即可用；只用于对账，不参与天数） */
/**
 * 实测日均 ÷ 当前参数下的模型日均：**只用于对账提示**，不参与天数（用户口径 2026-12-01：
 * 「不考虑实际锻炼效果，这里就是做模拟，从理论出发」）。取实测日均最大的属性（数据最厚的一维）。
 */
const driftOf = computed<{ ratio: number; stat: StatKey } | null>(() => driftOfView({
  snapshots: t.snapshots, valid: latestValid.value, gym: effectiveGym.value, happy: happyPlan.value,
  params: t.params, bonusByStat: bonusByStat.value,
}));
/** 天数口径 = 纯公式：馆 dots / 每日能量 / 加成 / Happy 全部直接生效，实测不校准 */
const plans = computed<StatPlan[]>(() => plansOf({
  snapshot: latest.value, gym: effectiveGym.value, happy: happyPlan.value,
  bonusByStat: bonusByStat.value, params: t.params,
}));
const focusPlan = computed(() => focusPlanOf(plans.value, t.focus));
const fastest = computed<number | null>(() => fastestOf(plans.value));
const progressOf = (p: StatPlan): number => progressOfView(p);

/** 聚焦属性实测日均与「按实测日均外推」的对照（不参与天数，只做对账） */
const measLine = computed(() => measLineOf({
  snapshots: t.snapshots, valid: latestValid.value, focus: t.focus, plan: focusPlan.value,
  params: t.params, drift: driftOf.value, fmtShort,
}));
const eta = computed(() => etaOf(focusPlan.value?.days, Date.now()));
const noForecastReason = computed(() => noForecastReasonOf(effectiveGym.value, focusDots.value, t.params.dailyEnergy));

// ── 经济 ──
const effXan = computed(() => t.params.xanPriceManual ?? t.xanPrice.price);
const effPoint = computed(() => t.params.pointPriceManual ?? t.pointPrice.price);
const costPerDay = computed(() => costPerDayOf({
  params: t.params, xanPrice: effXan.value, pointPrice: effPoint.value, refillPoints: REFILL_POINTS,
}));
/** 金额展示：>1m 用紧凑单位（$203.4m），明细处才用精确值 */
const money = (v: number): string => '$' + fmtShort(v);
const total = computed(() => (focusPlan.value?.days ?? 0) * costPerDay.value);
const priceMissing = computed(() => effXan.value == null || effPoint.value == null);
const missingNames = computed(() => [effXan.value == null ? 'xan' : null, effPoint.value == null ? '点数' : null].filter(Boolean).join('、'));
const xanAutoLine = computed(() => (t.xanPrice.price != null ? `$${fmtInt(t.xanPrice.price)}` : '未获取'));
const pointAutoLine = computed(() => (t.pointPrice.price != null ? `$${fmtInt(t.pointPrice.price)}` : '未获取'));
async function reloadPrices() {
  pricesLoading.value = true;
  try { await t.loadPrices(); } finally { pricesLoading.value = false; }
}

// ── xan 终身额度（只在「还没超阈值且计划会越过」时提示） ──
const xantaken = computed(() => latest.value?.xantaken ?? 0);
const budget = computed(() => xanBudget(xantaken.value));
const xanSteady = computed(() => budget.value.inSteadyState);
const xanPct = computed(() => xanPctOf(xantaken.value, XAN_CAP));
const xanNeed = computed(() => xanNeedOf(focusPlan.value?.days, t.params.xans));
const xanOver = computed(() => xanNeed.value > budget.value.remaining);
const xanNote = computed(() => xanNoteOf({
  xans: t.params.xans, days: focusPlan.value?.days, xantaken: xantaken.value, fmtInt,
}));

// ── 问题清单（只在异常时出现） ──
const issues = computed(() => issuesOf({
  latest: latest.value, valid: latestValid.value, gym: effectiveGym.value,
  xan: effXan.value, point: effPoint.value,
}));

// ── 历史（近 30 条，含聚焦属性 Δ） ──
const histRows = computed(() => histRowsOf(t.snapshots, t.focus));

// ── 实际锻炼记录（近 N 天日志聚合，只读本地） ──
const LOG_DAYS = [7, 14, 30] as const;
/** 时间倒序：最新一天排最上面（聚合函数仍保持升序，便于按日期对账） */
const logRows = computed(() => (t.gymLogView ? [...t.gymLogView.rows].reverse() : []));
function setLogDays(n: 7 | 14 | 30): void { t.gymLogDays = n; }
/** 无 gym 记录的日期显示「—」，不把「没采集」伪装成 0 */
function cell(v: number, hasLog: number): string { return hasLog > 0 ? fmtInt(Math.round(v)) : '—'; }
function avg(v: number): number { return v / t.gymLogDays; }
function gymNamesOf(ids: number[]): string {
  return ids.map((id) => gymById(id)?.name ?? `馆 ${id}`).join(' / ') || '—';
}
</script>

<style scoped>
/* 两栏布局：popup 780px（内容 ~620px）单列，全屏 ≥1000px 转双栏（UI 布局规范 §3.3 第 4 条） */
.tr-col { display: grid; gap: 10px; align-content: start; }
.tr-grid > .tr-col + .tr-col { margin-top: 10px; }
@media (min-width: 1000px) {
  .tr-grid { display: grid; grid-template-columns: minmax(320px, 1fr) minmax(340px, 1.05fr); gap: 10px; align-items: start; }
  .tr-grid > .tr-col + .tr-col { margin-top: 0; }
}
.tr-card { margin-bottom: 0; }
.sec-head { display: flex; align-items: baseline; justify-content: space-between; gap: 8px; }
.sec-head h2 { font-size: 12px; font-weight: 600; color: var(--c-dim); margin: 0; letter-spacing: .3px; }
.hint { font-size: 11px; color: var(--c-dim); }
.num { font-variant-numeric: tabular-nums; }
.spacer { flex: 1; }
.row { display: flex; gap: 6px; align-items: center; }
.row .inp { flex: 1; }
.inp { width: 100%; background: #23262d; color: var(--c-text); border: 1px solid #3a3f49; border-radius: 4px; padding: 4px 6px; font-size: 12px; font-variant-numeric: tabular-nums; }
.inp.tiny { width: 54px; padding: 1px 3px; font-size: 11px; }

/* ① 结论条 */
.v-top { display: flex; gap: 8px; align-items: baseline; font-size: 11px; color: var(--c-dim); }
.v-hero { display: flex; gap: 8px; align-items: baseline; margin-top: 2px; flex-wrap: wrap; }
.v-days { font-size: 22px; font-weight: 600; }
.v-days small { font-size: 13px; font-weight: 400; color: var(--c-dim); margin-left: 2px; }
.v-eta { font-size: 13px; color: var(--c-dim); }
.v-cost { font-size: 13px; color: var(--c-dim); }
.v-cost b { font-size: 17px; color: var(--c-text); }
.v-track { height: 6px; background: #2a2e35; border-radius: 3px; overflow: hidden; margin-top: 10px; }
.v-track > span { display: block; height: 100%; background: var(--c-blue); transition: width .3s; }
.v-sub { display: flex; gap: 10px; flex-wrap: wrap; font-size: 11px; color: var(--c-dim); margin-top: 6px; }
.tr-alert { margin-top: 8px; padding: 6px 8px; border-left: 2px solid #8a6a1e; background: #241f14; color: #e6b455; font-size: 11px; border-radius: 0 4px 4px 0; }

/* ② 聚焦详情 */
.f-line { display: flex; gap: 8px; align-items: baseline; flex-wrap: wrap; }
.f-line .k { font-size: 11px; color: var(--c-dim); }
.f-gain { font-size: 17px; font-weight: 600; color: var(--c-green); }
.f-band { font-size: 11px; color: var(--c-muted); margin-top: 6px; }
.f-basis { font-size: 11px; color: var(--c-dim); margin-top: 6px; }
.f-goal { display: flex; gap: 8px; align-items: center; margin-top: 10px; font-size: 11px; color: var(--c-dim); flex-wrap: wrap; }

/* ③ 计划与费用 */
.ctl { display: grid; gap: 8px; grid-template-columns: 1fr 1fr; margin-top: 8px; }
/* 健身房选择表：一行一馆、四维各一列，聚焦属性列高亮 */
.gym-pick { grid-column: 1 / -1; display: grid; gap: 4px; }
.gp-head { display: flex; align-items: baseline; gap: 8px; font-size: 11px; color: var(--c-dim); }
.gp-scroll { max-height: var(--list-max-h-sm); overflow-y: auto; overflow-x: hidden; border: 1px solid #3a3f49; border-radius: 4px; background: #1b1f24; }
/* 定宽列：四维 dots 各 38px、e/次 38px、标记 44px，名称列吃掉剩余（超长省略号），永不横向滚动 */
table.gp-table { width: 100%; border-collapse: collapse; table-layout: fixed; font-size: 11px; }
table.gp-table thead th { position: sticky; top: 0; z-index: 1; background: #20242b; color: var(--c-dim);
  font-weight: 600; text-align: right; padding: 5px 6px; border-bottom: 1px solid #3a3f49; white-space: nowrap; }
table.gp-table td { padding: 3px 6px; text-align: right; border-bottom: 1px solid #262b31; white-space: nowrap; }
table.gp-table .gp-name { text-align: left; overflow: hidden; }
table.gp-table .gp-nm { overflow: hidden; text-overflow: ellipsis; }
table.gp-table .gp-req { font-size: 10px; line-height: 1.35; color: var(--c-dim); margin-top: 1px; white-space: normal; }
table.gp-table .gp-req.bad { color: var(--c-yellow); }
.gp-cur { margin-left: 6px; font-size: 10px; color: var(--c-blue); }
.gp-cur.sim { color: var(--c-yellow); }
.gp-sim {
  display: flex; gap: 8px; align-items: baseline; justify-content: space-between;
  margin: 4px 0 6px; padding: 5px 8px; font-size: 11px; line-height: 1.5;
  color: var(--c-yellow); background: #2a2418; border-left: 2px solid var(--c-yellow);
}
.gp-sim b { color: var(--c-text); font-weight: 600; }
.gp-sim .btn { flex: none; font-size: 11px; padding: 1px 8px; }
table.gp-table .gp-dot { width: 38px; }
table.gp-table .gp-e { width: 38px; }
.gp-row { cursor: pointer; }
.gp-row:hover td { background: #23272d; }
.gp-row.on td { background: #202a33; }
.gp-row.on td.gp-name { box-shadow: inset 2px 0 0 var(--c-blue); }

.gp-table .zero { color: #4d545e; }
.gp-table td.gp-focus { background: rgba(64,128,200,.10); }
.gp-table th.gp-focus { color: var(--c-text); }
.gp-tag { width: 44px; text-align: right; overflow: hidden; }
.gp-note { margin-top: 8px; font-size: 11px; line-height: 1.6; color: var(--c-dim); }
.gp-note b { color: var(--c-text); font-weight: 600; }
.gp-note .sep { margin: 0 4px; color: #4d545e; }
.gp-note.bad { color: var(--c-yellow); }
.gp-note .gp-cond { margin-top: 1px; }
.gp-note-warn { margin-top: 2px; color: var(--c-yellow); }
.tag { font-size: 10px; padding: 0 4px; border-radius: 8px; border: 1px solid #3a4653; color: #9fb0c0; }
.tag.warn { border-color: #6b4a1e; color: #e6b455; }
.ctl label { font-size: 11px; color: var(--c-dim); display: grid; gap: 3px; }
.ctl label.wide { grid-column: 1 / -1; }
.ctl .chk { display: flex; align-items: center; gap: 6px; font-size: 12px; align-self: end; padding-bottom: 4px; }
.divider { height: 1px; background: var(--c-border); margin: 10px 0 8px; }
.money { display: flex; align-items: baseline; gap: 6px; flex-wrap: wrap; font-size: 12px; }
.money .k { font-size: 11px; color: var(--c-dim); }
.money .sub { font-size: 11px; color: var(--c-dim); }
.money b { font-size: 15px; }
.xanmeter { display: flex; align-items: center; gap: 6px; margin-top: 8px; font-size: 11px; color: var(--c-dim); flex-wrap: wrap; }
.xanmeter .bar { flex: 1; min-width: 60px; height: 4px; background: #2a2e35; border-radius: 2px; overflow: hidden; }
.xanmeter .bar > span { display: block; height: 100%; background: #6f7d8c; }
.xanmeter.warn .bar > span { background: var(--c-yellow); }
.p-actions { display: flex; align-items: center; gap: 8px; margin-top: 10px; flex-wrap: wrap; }
.adv summary { cursor: pointer; margin-top: 8px; }
.perkraw { max-height: var(--list-max-h-sm); overflow: auto; background: #1c1f25; border: 1px solid #3a3f49; border-radius: 4px; padding: 6px 8px; font-size: 10px; line-height: 1.35; white-space: pre-wrap; word-break: break-all; margin-top: 6px; }

/* ④ 四维对比 */
.qrow { padding: 9px 8px; border-radius: 5px; cursor: pointer; border: 1px solid transparent; }
.qrow + .qrow { margin-top: 2px; }
.qrow:hover { background: #23272d; }
.qrow.on { background: #202a33; border-color: #2f4a60; }
.qrow.off { opacity: .45; }
.qrow-l1 { display: flex; align-items: baseline; gap: 6px; }
.qname { font-size: 13px; font-weight: 600; }
.qdays { margin-left: auto; font-size: 15px; font-weight: 600; }
.qdays small { font-size: 11px; font-weight: 400; color: var(--c-dim); margin-left: 2px; }
.qrow-l2 { display: flex; align-items: center; gap: 6px; margin-top: 4px; font-size: 11px; color: var(--c-dim); }
.qval { width: 96px; flex: none; }
.qtrack { flex: 1; height: 4px; background: #2a2e35; border-radius: 2px; overflow: hidden; }
.qtrack > span { display: block; height: 100%; background: var(--c-blue); }
.qpct { width: 32px; text-align: right; flex: none; }
.qcost { width: 68px; text-align: right; flex: none; }
.qbadge { font-size: 10px; padding: 0 5px; border-radius: 8px; border: 1px solid #3a4653; color: #9fb0c0; }
.qbadge.star { border-color: #6b5320; color: #e8c163; }
.qbadge.warn { border-color: #6b4a1e; color: #e6b455; }

/* ⑤ 加成来源 */
.mult-row { display: flex; gap: 10px; flex-wrap: wrap; font-size: 11px; color: var(--c-dim); margin: 6px 0 2px; }
.mult-row b { color: var(--c-text); font-weight: 600; }
table.src { width: 100%; border-collapse: collapse; font-size: 11px; }
table.src th, table.src td { text-align: right; padding: 4px 6px; border-bottom: 1px solid #262b31; white-space: nowrap; }
table.src th:first-child, table.src td:first-child { text-align: left; }
table.src .src-name { text-align: left; white-space: normal; }
table.src .src-line { display: flex; align-items: baseline; gap: 4px; flex-wrap: wrap; }
table.src .src-cat { flex: none; font-size: 10px; color: var(--c-dim); border: 1px solid #333a44; border-radius: 8px; padding: 0 4px; }
table.src .src-tag { font-size: 10px; }
table.src .src-sub { font-size: 10px; color: var(--c-dim); margin-top: 1px; }
table.src thead th { color: var(--c-dim); font-weight: 600; }
table.src tr.off td { color: #5b626d; }

/* ⑥ 更多数据 */
.more { border: 1px solid var(--c-border); border-radius: 8px; background: #1b1f24; }
.more > summary { padding: 9px 12px; font-size: 11px; color: var(--c-dim); cursor: pointer; list-style: none; }
.more > summary::-webkit-details-marker { display: none; }
.more[open] > summary { border-bottom: 1px solid var(--c-border); }
.more-body { padding: 10px 12px; display: grid; gap: 10px; font-size: 11px; color: var(--c-dim); }
table.hist { width: 100%; border-collapse: collapse; font-size: 11px; }
table.hist th, table.hist td { text-align: right; padding: 3px 6px; border-bottom: 1px solid #262b31; white-space: nowrap; }
table.hist th:first-child, table.hist td:first-child { text-align: left; }
table.hist thead th { color: var(--c-dim); font-weight: 600; }
.caliber { line-height: 1.6; }

/* ⑦ 实际锻炼记录 */
.tr-log { margin-top: 10px; }
.tl-btn { padding: 2px 8px; font-size: 11px; }
.tl-note { margin-top: 4px; }
.tl-sum { display: flex; gap: 10px; flex-wrap: wrap; margin-top: 8px; font-size: 11px; color: var(--c-dim); }
.tl-sum b { color: var(--c-text); font-weight: 600; margin-right: 5px; }
.tl-wrap { overflow-x: auto; margin-top: 8px; }
table.tl-table { width: 100%; min-width: 620px; border-collapse: collapse; table-layout: fixed; font-size: 11px; }
table.tl-table th, table.tl-table td { text-align: right; padding: 4px 6px; border-bottom: 1px solid #262b31;
  white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
table.tl-table th:first-child, table.tl-table td:first-child { text-align: left; width: 82px; }
table.tl-table thead th { color: var(--c-dim); font-weight: 600; }
table.tl-table tbody tr:hover td { background: #23272d; }
table.tl-table .tl-gym { width: 116px; text-align: left; font-size: 10px; color: var(--c-dim); }
table.tl-table tfoot td { color: var(--c-dim); border-top: 1px solid var(--c-border); border-bottom: none; }
table.tl-table tfoot tr:last-child td { color: var(--c-text); }
</style>
