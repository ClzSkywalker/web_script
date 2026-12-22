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
          <button class="btn" title="在 Torn 打开 Travel 页（只跳转，不代你操作）" @click="st.openTravelPage()">打开 Torn Travel</button>
          <button class="btn" title="飞花业务配置：国家、物品类别、容量、卖价、排程节奏、落地与药品" @click="configOpen = true">⚙ 参数</button>
        </div>
      </div>

      <!-- 单趟推荐（D22/D28）：独立的一次计算，只推荐一趟，不接后续；默认按每分钟收益排 -->
      <section class="page-section">
        <div class="card">
          <div class="t-card-h">
            <h3>单趟推荐 · 现在飞哪</h3>
            <span class="dim">
              {{ st.tripResult ? (st.tripResult.waitMin > 0 ? `最多等 ${st.tripResult.waitMin} 分钟` : '立即出发')
                : `出发窗 ${st.overrides.oneWait ?? 0} 分钟（0 = 立即出发，在「⚙ 参数」里调）` }}
              · 只算一趟、不接后续
            </span>
            <span class="spacer"></span>
            <button class="btn btn-pri t-run" :class="{ busy: st.tripRunning }" :disabled="st.tripRunning || !st.haveToken"
              :aria-busy="st.tripRunning ? 'true' : 'false'"
              title="只算一趟：从勾选的国家里挑这一趟最划算的地方，药品冷却算进去"
              @click="st.runTrip()">
              <span v-if="st.tripRunning" class="t-spin" aria-hidden="true"></span>
              {{ st.tripRunning ? `计算中 · ${st.tripElapsed}s` : (st.tripResult ? '重新算' : '算单趟') }}
            </button>
          </div>
          <div v-if="st.tripRunning" class="t-runline" role="status" aria-live="polite">
            <span class="t-spin" aria-hidden="true"></span>
            <span>{{ st.poolStage || '准备中…' }}</span>
            <span class="dim">已跑 {{ st.tripElapsed }} 秒；60 秒内取过的国家直接复用</span>
          </div>
          <div v-if="!st.tripResult && !st.tripRunning" class="t-empty dim">
            点右上角「算单趟」：只算一趟，从勾选的国家里挑这一趟最划算的地方，药品冷却也算进去。
          </div>
          <div v-else-if="st.tripResult?.note" class="t-empty dim">{{ st.tripResult.note }}</div>
          <template v-else-if="st.tripResult">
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
              <div v-if="st.tripAlts.length > 1" class="t-alts">
                <div class="t-trip-sort dim">
                  <span>排序</span>
                  <select class="in t-trip-sort-sel" :value="st.tripSort" title="换排序只重排这批候选，不会重新联网"
                    @change="onTripSort">
                    <option v-for="s in st.tripSorts" :key="s.id" :value="s.id">{{ s.label }}</option>
                  </select>
                  <span>前 {{ st.tripAlts.length }} · 各物品都算，钱不够就往下挑</span>
                </div>
                <div class="t-alts-h dim">
                  <span>#</span><span>按所选口径排序</span>
                  <span class="num">要带</span><span class="num">利润</span><span class="num">起飞 · $/分 · 把握</span>
                </div>
                <div v-for="(c, i) in st.tripAlts" :key="c.country + '|' + c.name + '|' + c.land" class="t-alt">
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
            <div v-if="st.tripResult.missing.length" class="dim t-plan-when">
              该口径下一件都没有：{{ st.tripResult.missing.map(st.countryName).join('、') }}
            </div>
            <div v-if="st.tripResult.failed.length" class="dim t-plan-when t-plan-stale">
              读取失败：{{ st.tripResult.failed.map(st.countryName).join('、') }}（点「重新算」重试）
            </div>
            <div v-if="hero" class="dim t-plan-line">
              要带 {{ fmtMoney(hero.cost) }} 现金（= {{ hero.units }} 件 × 商店买价），到那边卖掉才回款。
            </div>
            <div class="dim t-plan-when">
              算于 {{ clock(st.tripResult.at) }}（就按那一刻的行情，不随时钟重算）
              <span v-if="st.tripStale" class="t-plan-stale">参数已改，点「重新算」再排一次</span>
            </div>
          </template>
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
            <!-- 原来「下一站」卡上那行「当前国家最好一趟」压成这里的一行小字（零额外请求，数据就是这张表） -->
            <div class="dim t-rank-note">
              <template v-if="bestHere">
                本页最好：{{ bestHere.item.name }} × {{ bestHere.units }} · {{ signed(bestHere.total) }}（{{ signed(bestHere.ppm) }}/分）
                <template v-if="st.flightMinutes && st.landAt"> · {{ clock(st.landAt - st.flightMinutes * 60000) }} 起飞 · {{ clock(st.landAt) }} 落地</template>
              </template>
              <template v-else>这个国家按当前口径没有正利润的货——换个国家，或把卖价改成「玩家」</template>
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
            <div class="dim t-rank-note">bazaar 买入 → 外国商店卖出 · 点物品名去 weav3r 看买盘（只跳转，不代买）</div>
            <div v-if="!st.groupedRanks.length" class="t-empty dim">没有哪个外国商店比 bazaar 收得更高。</div>
            <div v-else class="t-ranks">
              <template v-for="g in st.groupedRanks" :key="g.country">
                <div class="t-rank-grp">
                  <span class="t-rank-grp-t">{{ st.countryName(g.country) }}</span>
                  <span class="dim">{{ g.rows.length }} 条 · 最好 {{ signed(g.rows[0].total) }}</span>
                  <span v-if="g.country === st.flyingTo" class="badge b-blue">在飞</span>
                </div>
                <div v-for="(r, i) in g.rows.slice(0, 3)" :key="r.item_id" class="t-rk" :class="{ 'is-next': g.country === st.flyingTo }">
                  <span class="t-rk-pos">{{ String(i + 1).padStart(2, '0') }}</span>
                  <div class="t-rk-main">
                    <div class="t-rk-nm">
                      <img class="t-icon" :src="iconOf(r.item_id)" :alt="r.name" loading="lazy">
                      <a class="t-rk-link" :href="w3bItemUrl(r.item_id)" target="_blank" rel="noopener"
                        :title="`在 weav3r.dev 看 ${r.name} 的买盘（只跳转，不代你买卖）`">{{ r.name }}<span class="t-rk-ext">↗</span></a>
                      <span class="t-type">{{ r.type }}</span>
                    </div>
                    <div class="o-sub">
                      买 <b>{{ fmtMoney(r.cost) }}</b>（{{ r.cost_source === 'market' ? '市价' : 'bazaar' }}）
                      · 卖 <b>{{ fmtMoney(r.pays) }}</b>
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
// 飞花页（docs/飞花/需求文档.md §4 A 档）：只读看板 = 站位条 + 单趟推荐 + 商店表 + 出口排行。
// v0.20.0：删掉「下一站」卡与「行程 · 今天接下来」（同名两义、与单趟推荐重复、数据零独占），
// 「打开 Torn Travel」搬到站位条；「当前国家最好一趟」压成商店表卡头一行小字。
// 布局沿用 .page/.page-section/.page-footer；表格走 ShellTable（UI 规范 §1.5）。
import { computed, onBeforeUnmount, onMounted, ref } from 'vue';
import { useRouter } from 'vue-router';
import ShellTable from '../components/ShellTable.vue';
import TravelConfigModal from './travel/TravelConfigModal.vue';
import { tableShell, type TableCol } from '../lib/ui/tableShell';
import { useTravelStore, type LandMode } from '../lib/stores/travel';
import { fmtInt, fmtMoney, fmtShort, fmtPct, fmtClock, fmtDuration } from '../lib/utils/format';
import { localInputOf, parseLocalInput } from '../lib/utils/timezone';
import { toast } from '../components/toast';
import { w3bItemUrl, type ShopRow, type ShopSort, type TripSort } from '../lib/travel';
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

/** 当前国家按 ppm 最好的一趟（原来「下一站」卡的全部内容，现在只是卡头一行小字） */
const bestHere = computed<ShopRow | null>(() => {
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
  if (!dest) return '可以起飞了';
  return dest === 'Torn' ? '飞回 Torn' : `已到 ${st.countryName(dest)}`;
});

const ageText = computed(() => {
  const age = st.shopAge;
  if (age === null) return '尚未取到读数';
  return '读数 ' + (age < 60_000 ? Math.round(age / 1000) + ' 秒前' : fmtDuration(age / 1000) + ' 前');
});

const overridden = computed(() => !!(st.overrides.capacity || st.overrides.travelType || st.overrides.sellTo || st.overrides.haircutPct));

/** datetime-local 的值按「展示时区」写，不按浏览器本地时区——否则配置北京时区但浏览器在 UTC 时会差 8 小时 */
const customLocal = computed(() => (st.customAt ? localInputOf(st.customAt) : ''));

/** 单趟推荐的大卡片：就是下方列表的第 1 条（store 里同源，页面不再自己挑一次） */
const hero = computed(() => st.tripHero);

/**
 * 时间展示统一走 format.ts（默认按设置里的 IANA 时区，北京时间），不在页面自己算偏移。
 * 服务端给的都是 UTC 秒/毫秒，fmtClock 按秒收。
 */
const hm = (t: number | null): string => (t ? fmtClock(Math.floor(t / 1000)).slice(6) : '—');
/** 跨天就把日期带上，免得「02:15 起飞 · 23:40 落地」被读成同一趟当天 */
function clock(t: number | null): string {
  if (!t) return '—';
  const full = fmtClock(Math.floor(t / 1000));
  const today = fmtClock(Math.floor(st.now / 1000)).slice(0, 5);
  return full.slice(0, 5) === today ? full.slice(6) : full;
}
const countdown = (ms: number): string => fmtDuration(Math.ceil(Math.max(0, ms) / 1000));

/** 往返时长（D28）：从起飞到回城，含落地买货/等补货 */
type TripLen = { depart: number; land: number; homeAgain: number };
const tripLen = (c: TripLen): string => '往返 ' + fmtDuration(Math.round(st.roundTripMs(c) / 1000));
/** 悬停看拆解：去程 / 落地买货或等补货 / 回程（回程与去程同一段航程） */
function tripBreak(c: TripLen): string {
  const out = Math.round((c.land - c.depart) / 60_000);
  const stay = Math.round((c.homeAgain - c.land) / 60_000);
  return `去程 ${out} 分钟 · 落地买货/等补货 ${stay} 分钟 · 回程 ${out} 分钟`;
}
/** 换排序：只重排手里的池子，不重新联网（下次点「算单趟」按新口径重取） */
function onTripSort(e: Event): void {
  st.setTripSort((e.target as HTMLSelectElement).value as TripSort);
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
function onLandMode(e: Event): void { st.setLandMode((e.target as HTMLSelectElement).value as LandMode); }
function onCustomAt(e: Event): void {
  const at = parseLocalInput((e.target as HTMLInputElement).value);
  st.setCustomAt(at);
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
