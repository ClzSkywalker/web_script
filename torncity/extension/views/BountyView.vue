<template>
  <div class="bounty">
    <div class="b-head">
      <div>
        <h1>悬赏看板</h1>
        <div class="b-sub">{{ subline }}</div>
      </div>
      <div class="b-acts">
        <button class="btn" :title="store.settings.autoRefresh ? '暂停自动刷新（保留当前列表）' : '恢复自动刷新'" @click="store.togglePause()">
          {{ store.settings.autoRefresh ? '暂停刷新' : '恢复刷新' }}
        </button>
        <button class="btn btn-pri" :disabled="store.loading" title="立即刷新列表并强制复核候选状态（仍受窗口预算 / 核验上限截断）" @click="store.refreshNow()">
          {{ store.loading ? '刷新中…' : '立即刷新' }}
        </button>
      </div>
    </div>

    <div v-if="store.error" class="b-banner"><span class="badge b-red">加载失败</span><span>{{ store.error }}</span></div>

    <!-- 过滤条（桌面 ≥720 显示；≤719 隐藏，改由下方 BountyFilterSheet 的筛选按钮 + 抽屉承担） -->
    <section class="b-card b-desk">
      <div class="b-filter">
        <label class="bf">
          <span>金额</span>
          <NumField :model-value="store.filter.amountMin" width="76px" @update:model-value="(v) => store.setFilter({ amountMin: v })" />
          <span class="dim">to</span>
          <NumField :model-value="store.filter.amountMax" width="76px" @update:model-value="(v) => store.setFilter({ amountMax: v })" />
        </label>
        <label class="bf">
          <span>等级</span>
          <NumField :model-value="store.filter.levelMin" width="54px" @update:model-value="(v) => store.setFilter({ levelMin: v })" />
          <span class="dim">to</span>
          <NumField :model-value="store.filter.levelMax" width="54px" @update:model-value="(v) => store.setFilter({ levelMax: v })" />
        </label>
        <label class="bf">
          <span>事由</span>
          <input class="in" style="width:120px" :value="store.filter.reasonKeyword" placeholder="关键词" @input="(e) => store.setFilter({ reasonKeyword: (e.target as HTMLInputElement).value })">
        </label>
        <label class="bf">
          <span>挂单</span>
          <select class="in" :value="store.filter.anonymity" @change="(e) => store.setFilter({ anonymity: (e.target as HTMLSelectElement).value as Anonymity })">
            <option value="any">全部</option>
            <option value="named">实名</option>
            <option value="anon">匿名</option>
          </select>
        </label>
        <label class="bf">
          <span>状态</span>
          <select class="in" :value="store.filter.statusFilter" @change="(e) => store.setFilter({ statusFilter: (e.target as HTMLSelectElement).value as StatusFilter })">
            <option value="any">不限</option>
            <option value="attackable">只看可行动</option>
            <option value="excludeHospital">排除住院中</option>
            <option value="hospitalSoon">住院 ≤ N 分钟出院</option>
          </select>
          <template v-if="store.filter.statusFilter === 'hospitalSoon'">
            <span class="dim">≤</span>
            <NumField :model-value="store.filter.hospitalWithinMin" width="52px" suffix="分" @update:model-value="(v) => store.setFilter({ hospitalWithinMin: v })" />
          </template>
        </label>
        <label class="bf">
          <span>位置</span>
          <select class="in" :value="store.filter.locationFilter" @change="(e) => store.setFilter({ locationFilter: (e.target as HTMLSelectElement).value as LocationFilter })">
            <option value="any">不限</option>
            <option value="town">城内</option>
            <option value="flying">飞行中</option>
            <option value="abroad">海外</option>
          </select>
        </label>
        <label class="bf" title="按所在 / 正飞往的城市过滤（可多选；海外认不出国家归为「认不出」）">
          <span>城市</span>
          <select class="in" :value="''" @change="onAddRegion">
            <option value="" disabled>{{ store.filter.regions.length ? '添加…' : '不限' }}</option>
            <option v-for="r in regionOptions" :key="r.value" :value="r.value">{{ r.label }}</option>
          </select>
          <span v-for="r in store.filter.regions" :key="r" class="b-chip" :title="regionLabelOf(r)">
            {{ regionLabelOf(r) }}<button class="b-chip-x" @click="removeRegion(r)">×</button>
          </span>
        </label>
        <label class="bf" title="FF 范围（fair_fight）。两端都可留空 = 该端不限；未收录的人不参与范围匹配">
          <span>FF</span>
          <NumField :model-value="store.filter.ffMin" width="48px" @update:model-value="(v) => store.setFilter({ ffMin: v })" />
          <span class="dim">~</span>
          <NumField :model-value="store.filter.ffMax" width="48px" @update:model-value="(v) => store.setFilter({ ffMax: v })" />
        </label>
        <label class="bf" title="战力范围（bs_estimate）。可直接写 1.2m / 50k；两端留空 = 该端不限">
          <span>战力</span>
          <NumField :model-value="store.filter.bsMin" width="58px" @update:model-value="(v) => store.setFilter({ bsMin: v })" />
          <span class="dim">~</span>
          <NumField :model-value="store.filter.bsMax" width="58px" @update:model-value="(v) => store.setFilter({ bsMax: v })" />
        </label>
        <label class="bf" title="有数据 / 未收录（ffscouter 没收录该玩家时）">
          <select class="in" :value="store.filter.ffFilter" @change="(e) => store.setFilter({ ffFilter: (e.target as HTMLSelectElement).value as FfFilter })">
            <option value="any">全部</option>
            <option value="has">有数据</option>
            <option value="none">未收录</option>
          </select>
        </label>
        <label class="bf chk"><input type="checkbox" :checked="store.filter.excludeExpired" @change="(e) => store.setFilter({ excludeExpired: (e.target as HTMLInputElement).checked })"><span>未过期</span></label>
        <label class="bf chk" :title="store.settings.myId == null ? '未设置自己的 id，无法排除' : ''">
          <input type="checkbox" :checked="store.filter.excludeMine" :disabled="store.settings.myId == null" @change="(e) => store.setFilter({ excludeMine: (e.target as HTMLInputElement).checked })"><span>排除我挂的</span>
        </label>
        <button class="btn b-reset" @click="store.resetFilter()">重置</button>
      </div>
    </section>

    <!-- 移动档筛选工具行 + 底部抽屉（≤719 显示；桌面隐藏） -->
    <BountyFilterSheet
      :sort-key="sort.key"
      :sort-dir="sort.dir"
      @sort-key="onMobileSortKey"
      @toggle-dir="onMobileToggleDir"
      @clear-sort="onMobileClearSort"
    />

    <!-- 元信息 / 进度 -->
    <div class="b-meta">
      <span v-if="store.meta">数据 {{ agoText(store.meta.timestamp) }} · 已拉 {{ store.bounties.length }} 条<template v-if="store.meta.total != null"> / 全服 {{ store.meta.total }}</template> · {{ store.meta.pagesFetched }} 页
        <span v-if="store.meta.stoppedByThreshold">（命中金额阈值提前停止）</span>
        <span v-else-if="store.meta.hitPageCap" class="warn">（撞页数上限，未拉全，可提高上限）</span>
        <span v-else-if="store.meta.stoppedByBudget" class="warn" :title="budgetTip">（窗口预算不足，本轮少翻了页；下轮继续）</span>
      </span>
      <span v-if="store.loading" class="dim">{{ store.progress }}</span>
      <span v-if="store.nextListAt && store.settings.autoRefresh" class="dim" title="按服务器下发的快照时点 + 缓存时长 + 1s 排期；快照未更新时退回兜底周期">下次列表刷新 {{ fmtTimeSecMs(store.nextListAt) }}（{{ nextRefreshIn }}s 后）</span>
      <span class="dim">过滤后 {{ mergedRows.length }} 个目标 · 已核验状态 {{ store.statusCheckedCount }} 人<template v-if="store.statusLoading"> · 状态核验中…</template></span>
      <span v-if="store.statusPaused" class="warn" title="官方限速/鉴权失败后自动冷却，冷却结束会继续核验；不是永久停止">
        状态核验冷却中{{ store.statusCooldownUntil ? `（${cooldownText} 后继续）` : '' }}
      </span>
      <span v-if="store.ffLoading" class="dim">战力/FF 获取中…</span>
      <span v-else-if="store.ffError" class="warn" :title="store.ffError">战力/FF 不可用（{{ store.ffError }}）</span>
      <span v-if="store.settings.budgetMode === 'adaptive'" class="dim" :title="budgetTip">
        本轮预算 {{ store.listBudget }} 次（翻页 {{ store.listPagesAllowed }} 页 · 核验 {{ store.statusCapUsed }} 人）
      </span>
      <span class="b-preset b-desk">
        预设
        <input class="in" style="width:96px" v-model="presetName" placeholder="名称" @keydown.enter="savePreset">
        <button class="btn" @click="savePreset">保存</button>
        <select v-if="store.presets.length" class="in" :value="''" @change="onApplyPreset">
          <option value="" disabled>套用…</option>
          <option v-for="p in store.presets" :key="p.id" :value="p.id">{{ p.name }}</option>
        </select>
        <select v-if="store.presets.length" class="in" :value="''" @change="onDeletePreset">
          <option value="" disabled>删除…</option>
          <option v-for="p in store.presets" :key="p.id" :value="p.id">{{ p.name }}</option>
        </select>
      </span>
    </div>

    <!-- 列表 -->
    <section class="b-card">
      <div v-if="!store.bounties.length && store.loading" class="b-empty">正在拉取悬赏列表…</div>
      <div v-else-if="!store.bounties.length" class="b-empty">
        <h3>没有拿到悬赏数据</h3>
        <div>点「立即刷新」拉取全服悬赏；官方数据是整表 5 分钟快照，按赏金从高到低排序。</div>
      </div>
      <div v-else-if="!store.rows.length" class="b-empty">
        <h3>没有符合当前条件的悬赏</h3>
        <div>调低金额阈值或放宽条件试试（金额为空 = 不限）。</div>
      </div>
      <template v-else>
        <!-- 桌面表格（≥720 显示） -->
        <div class="b-table-desk">
        <ShellTable :shell="shell" :bare="true" @sort="onSort">
          <tr v-for="r in pageRows" :key="r.b.targetId">
            <td class="sticky-col">
              <a class="b-target" :href="profileUrl(r.b.targetId)" target="_blank" rel="noopener" :title="'打开资料页'">{{ r.b.targetName || ('#' + r.b.targetId) }}</a>
              <span class="b-xid">#{{ r.b.targetId }} · Lv{{ r.b.targetLevel }}</span>
              <span v-if="r.bounties.length > 1" class="b-multi" :title="`同一目标合并了 ${r.bounties.length} 条悬赏（赏金 = 最高单条 reward；份数 = 各条 quantity 合计），悬停赏金/事由/挂单/到期看每条明细`">{{ r.bounties.length }} 条</span>
            </td>
            <td class="num b-reward" :title="rewardTitle(r)">{{ shortMoney(r.maxReward) }}</td>
            <td class="num" :title="r.bounties.length > 1 ? `合计份数（${r.bounties.map((x) => x.quantity).join(' + ')}）` : ''">{{ r.totalQuantity }}</td>
            <td class="b-reason" :title="detailTitle(r)">{{ r.reasonText || '—' }}</td>
            <td :title="detailTitle(r)"><span v-if="r.bounties.every((x) => x.isAnonymous)" class="badge b-gray">匿名</span><span v-else>{{ r.listerText || '—' }}</span></td>
            <td class="b-until" :title="detailTitle(r)">{{ fmtUntil(r.earliestUntil) }}</td>
            <td class="num b-bs" :title="bsTitle(r.ff)">{{ bsText(r.ff) }}</td>
            <td class="num b-ff" :title="ffTitle(r.ff)">{{ ffText(r.ff) }}</td>
            <td>
              <template v-if="r.st">
                <span class="b-stcell">
                  <span class="badge" :class="stateClass(r.st.state)" :title="stateTip(r.st)">{{ stateLabel(r.st.state) }}</span>
                  <span v-if="locText(r.st)" class="b-loc" :title="locTip(r.st)">{{ locText(r.st) }}</span>
                </span>
              </template>
              <span v-else class="dim small">未核验</span>
            </td>
            <td class="num">
              <span v-if="r.st && r.remain != null" class="b-cd" :class="{ hit: r.remain <= 180 }" :title="dischargeTip(r.st)">{{ fmtRemain(r.remain) }}</span>
              <span v-else class="dim">—</span>
            </td>
            <td class="b-ops">
              <button class="b-refresh" :disabled="store.statusLoading" title="立即重新核验该玩家状态（1 次 profile 请求；不受核验周期/上限限制）" @click="store.refreshOneStatus(r.b.targetId)">刷新</button>
              <a class="b-atk" :href="attackUrl(r.b.targetId)" target="_blank" rel="noopener" title="打开攻击页（你自己决定是否出手，本工具不代为攻击）">攻击</a>
            </td>
          </tr>
        </ShellTable>
        </div>
        <!-- 移动档卡片（≤719 显示；与表格同一份 pageRows） -->
        <BountyCards class="b-cards-mob" :rows="pageRows" :status-loading="store.statusLoading" @refresh="store.refreshOneStatus" />
        <Pager :page="page" :pages="pages" :total="sortedRows.length" unit="个目标" :per="per" :pers="[25, 50, 100]" @update:page="(p) => (page = p)" @update:per="onPer" />
      </template>
    </section>

    <!-- 设置与说明（桌面直接展开；≤719 折叠成一行，避免长说明把页面拉成长卷） -->
    <section class="b-card b-more">
      <button class="b-more-toggle" :class="{ open: moreOpen }" type="button" @click="moreOpen = !moreOpen">
        <span>设置与说明</span><span class="b-more-arrow">▾</span>
      </button>
      <div class="b-more-body" :class="{ open: moreOpen }">
      <div class="b-settings">
        <label class="bf" title="服务器没给快照时点 / 服务器一直发同一份旧快照时的兜底刷新周期"><span>兜底周期</span>
          <select class="in" :value="store.settings.listInterval" @change="(e) => store.updateSettings({ listInterval: Number((e.target as HTMLSelectElement).value) })">
            <option v-for="s in LIST_INTERVAL_OPTIONS" :key="s" :value="s">{{ s / 60 }} 分钟</option>
          </select>
        </label>
        <label class="bf" title="多久对候选补跑一轮状态核验（每轮最多核验人数见下一项）"><span>状态核验周期</span>
          <select class="in" :value="store.settings.statusInterval" @change="(e) => store.updateSettings({ statusInterval: Number((e.target as HTMLSelectElement).value) })">
            <option v-for="s in STATUS_INTERVAL_OPTIONS" :key="s" :value="s">{{ s }} 秒</option>
          </select>
        </label>
        <label class="bf" title="每轮最多核验多少人（实际还受 60 秒窗口余量截断）；改大后立即按新上限补跑一轮"><span>状态核验上限</span>
          <input class="in" type="number" min="1" max="50" step="1" style="width:60px" :value="store.settings.statusCap" @change="(e) => store.updateSettings({ statusCap: Number((e.target as HTMLInputElement).value) || 40 })">
          <span class="dim">人/轮</span>
        </label>
        <label class="bf"><span>最大页数</span>
          <input class="in" type="number" min="1" max="51" step="1" style="width:60px" :value="store.settings.maxPages" @change="(e) => store.updateSettings({ maxPages: Number((e.target as HTMLInputElement).value) || 20 })">
        </label>
        <label class="bf" title="adaptive：总请求贴着 60 秒窗口余量跑，用满但不超；fixed：每轮固定「最大页数 + 状态核验上限」">
          <span>预算</span>
          <select class="in" :value="store.settings.budgetMode" @change="(e) => store.updateSettings({ budgetMode: (e.target as HTMLSelectElement).value as 'adaptive' | 'fixed' })">
            <option value="adaptive">自适应（推荐）</option>
            <option value="fixed">固定上限</option>
          </select>
        </label>
        <label v-if="store.settings.budgetMode === 'adaptive'" class="bf" title="留给帮派战/公司/扫货等其它模块的余量，避免悬赏把 60 次窗口吃干">
          <span>预留</span>
          <input class="in" type="number" min="0" max="50" step="1" style="width:52px" :value="store.settings.windowReserve" @change="(e) => store.updateSettings({ windowReserve: Number((e.target as HTMLInputElement).value) || 0 })">
          <span class="dim">次</span>
        </label>
        <label class="bf"><span>我的 id</span>
          <input class="in" type="number" min="1" style="width:90px" :value="store.settings.myId ?? ''" placeholder="用于排除我挂的" @change="(e) => store.updateSettings({ myId: Number((e.target as HTMLInputElement).value) || null })">
        </label>
      </div>
      <div class="b-note">
        官方悬赏列表是<b>整表统一 5 分钟快照</b>、按赏金<b>从高到低</b>排序：设金额阈值后翻到低于阈值即停，不必拉全 50+ 页。
        <b>列表刷新按服务器下发时间排期</b>：在官方快照时点 <code>bounties_timestamp</code> + 缓存时长 <code>bounties_delay</code> + 1 秒时拉下一轮
        （服务器没给时点或一直发同一份旧快照时，退回「兜底周期」）。
        <b>状态复核</b>：出院/出狱时刻到了（倒计时显示「已到达」）会自动补一轮核验；也可点行内「刷新」单独复核该玩家（1 次请求），
        或点「立即刷新」强制复核全部候选（仍受窗口预算 / 核验上限截断）。
        <b>过滤按数据成本排优先级</b>：列表字段（金额/等级/事由/匿名/到期，0 额外请求）→ 批量取的战力/FF（1 次/200 人）→
        逐人查 profile 的状态/位置/城市（<b>1 次/人</b>，只对前两级筛剩的候选查，同一目标只查一次）。
        <b>预算自适应</b>：每轮总请求贴着「近 60 秒窗口余量」跑（上限 {{ CONFIG.RATE_LIMIT_SHARED_CAP }} 次/分，留 {{ store.settings.windowReserve }} 次给其它模块），
        翻页优先、余下的给状态核验，用满即止、下轮继续。所有请求走全局限速。
        <b>同目标合并</b>：同一目标的多条悬赏合并为一行（名字后「N 条」= 合并了几条记录；赏金 = <b>最高单条赏金</b>——一次命中只能领一条，官方悬赏列表同口径显示最高那条；份数 = 各条 quantity 合计；总池子 = Σ reward×份数 放悬停明细；事由/挂单/到期合并展示，悬停看每条明细）。
        <b>排序</b>：点表头三态切换（升 → 降 → 默认最高单条赏金降序）；「状态」「出院」分两列——状态列按状态分组（可行动 → 住院 → 监狱 → 飞行中 → 海外 → 未知），
        出院列按「未住院在前 → 住院按出院倒计时从短到长 → 未核验沉底」排。
      </div>
      </div>
    </section>
  </div>
</template>

<script setup lang="ts">
// 悬赏看板：全服悬赏过滤 + 状态核验 + 暂停/自动刷新（docs/悬赏/需求文档.md）
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue';
import { useBountyStore } from '../lib/stores/bounty';
import { fmtTimeSecMs } from '../lib/utils/format';
import { tableShell, type TableCol } from '../lib/ui/tableShell';
import { useTriSort } from '../lib/ui/triSort';
import {
  LIST_INTERVAL_OPTIONS, STATUS_INTERVAL_OPTIONS, mergeBountyRows, sortBountyRows,
  type Anonymity, type FfFilter, type LocationFilter, type StatusFilter,
} from '../lib/bounty';
import { REGIONS, REGION_LABEL, REGION_UNKNOWN, regionName } from '../lib/utils/regions';
import { CONFIG } from '../lib/core/config';
import { toast } from '../components/toast';
import ShellTable from '../components/ShellTable.vue';
import Pager from '../components/Pager.vue';
import NumField from './headhunt/NumField.vue';
import BountyCards from './bounty/BountyCards.vue';
import BountyFilterSheet from './bounty/BountyFilterSheet.vue';
import {
  attackUrl, bsText, bsTitle, detailTitle, dischargeTip, ffText, ffTitle, fmtRemain, fmtUntil,
  locText, locTip, profileUrl, rewardTitle, shortMoney, stateClass, stateLabel, stateTip,
} from './bounty/display';

const store = useBountyStore();
const presetName = ref('');
const page = ref(1);
/** 默认每页 25：手机卡片一屏约 3 张，50 张要滚十几屏；桌面同步 25 行/页，Pager 仍可切 50/100 */
const per = ref(25);
/** 移动档「设置与说明」折叠态（桌面恒展开，按钮 CSS 隐藏） */
const moreOpen = ref(false);

const cols: TableCol[] = [
  { key: 'target', label: '目标', w: 210, group: 'basic', sticky: true },
  { key: 'reward', label: '赏金', w: 84, group: 'ws', cls: 'num' },
  { key: 'quantity', label: '份数', w: 52, group: 'basic', cls: 'num' },
  { key: 'reason', label: '事由', w: 160, group: 'act' },
  { key: 'lister', label: '挂单', w: 110, group: 'basic' },
  { key: 'until', label: '到期', w: 96, group: 'act' },
  { key: 'bs', label: '战力', w: 70, group: 'ws', cls: 'num' },
  { key: 'ff', label: 'FF', w: 56, group: 'ws', cls: 'num' },
  { key: 'state', label: '状态', w: 150, group: 'eff' },
  { key: 'discharge', label: '出院', w: 84, group: 'eff', cls: 'num' },
  { key: 'ops', label: '操作', w: 96, group: 'basic', sortable: false },
];
const TIPS: Record<string, string> = {
  target: '按目标等级排序；名字后的「N 条」= 同一目标合并了几条悬赏',
  reward: '按最高单条赏金排序（一次命中只能领一条赏金；同目标多条时官方悬赏列表显示最高那条）',
  quantity: '该目标所有悬赏的份数（quantity）合计；每条悬赏的份数见赏金悬停明细',
  until: '按到期时刻排序（未知到期沉底）',
  bs: '按战力估算排序（未收录/未取到沉底）',
  ff: '按 FF（fair_fight）排序（未收录/未取到沉底）',
  state: '按状态分组排序（可行动 → 住院 → 监狱 → 飞行中 → 海外 → 未知；未核验沉底）',
  discharge: '未住院在前 → 住院按出院倒计时从短到长 → 未核验沉底；再点反向',
};
/** 三态排序：默认 = 官方赏金降序（key=null）；点表头 升 → 降 → 默认 */
const { sort, toggleSort } = useTriSort();
const shell = computed(() => tableShell(cols, { sortKey: sort.key ?? '', sortDir: sort.dir, tips: TIPS }));

/** 过滤后的逐条悬赏 → 按目标合并成一行（同目标多条：赏金合计、份数合计、事由/挂单/到期合并） */
const mergedRows = computed(() => mergeBountyRows(store.rows));
/** 展示行：合并行再按当前排序列排序（纯函数，不改原数组）；默认 = 合计赏金降序 */
const sortedRows = computed(() => sortBountyRows(mergedRows.value, sort.key, sort.dir));
const pages = computed(() => Math.max(1, Math.ceil(sortedRows.value.length / per.value)));
const pageRows = computed(() => sortedRows.value.slice((page.value - 1) * per.value, page.value * per.value));

const subline = computed(() => {
  const m = store.meta;
  const auto = store.settings.autoRefresh ? '自动 · 快照到期 +1s 刷新' : '已暂停';
  const total = m?.total != null ? ` · 全服 ${m.total} 条` : '';
  return `${auto}${total} · 过滤后 ${mergedRows.value.length} 个目标`;
});

/** 距下一次列表刷新的秒数（按服务器快照时点排期，见 planNextListDelay） */
const nextRefreshIn = computed(() => {
  if (!store.nextListAt) return 0;
  return Math.max(0, Math.ceil((store.nextListAt - store.now) / 1000));
});

watch(() => sortedRows.value.length, (n) => {
  const p = Math.max(1, Math.ceil(n / per.value));
  if (page.value > p) page.value = p;
});

onMounted(() => { void store.init(); });
onBeforeUnmount(() => store.dispose());

function onPer(v: number) { per.value = v; page.value = 1; }
function onSort(key: string) { toggleSort(key); page.value = 1; }

/** 移动抽屉排序（与桌面表头 useTriSort 同源）：选字段重置为升序；选「默认序」回默认；换向 升⇄降 */
function onMobileSortKey(key: string) {
  if (!key) { sort.key = null; sort.dir = 0; }
  else if (sort.key !== key) { sort.key = key; sort.dir = 1; }
  page.value = 1;
}
function onMobileToggleDir() { sort.dir = sort.dir === 1 ? 2 : 1; page.value = 1; }
function onMobileClearSort() { sort.key = null; sort.dir = 0; page.value = 1; }

function savePreset() {
  const n = presetName.value.trim();
  if (!n) { toast('给预设起个名字'); return; }
  store.savePreset(n);
  presetName.value = '';
}
function onApplyPreset(e: Event) {
  const id = (e.target as HTMLSelectElement).value;
  if (id) store.applyPreset(id);
  (e.target as HTMLSelectElement).value = '';
}
function onDeletePreset(e: Event) {
  const id = (e.target as HTMLSelectElement).value;
  if (id) store.deletePreset(id);
  (e.target as HTMLSelectElement).value = '';
}

function agoText(ts: number): string {
  if (!ts) return '未知';
  const s = Math.max(0, Math.floor(Date.now() / 1000 - ts));
  if (s < 60) return `${s} 秒前`;
  if (s < 3600) return `${Math.floor(s / 60)} 分钟前`;
  return `${Math.floor(s / 3600)} 小时前`;
}
const cooldownText = computed(() => {
  const left = Math.max(0, Math.ceil((store.statusCooldownUntil - Date.now()) / 1000));
  return left > 0 ? `${left}s` : '即将';
});
/** 预算说明：把「60 秒滚动窗口」的口径讲清楚，避免把余量数字误读成「剩余配额」 */
const budgetTip = computed(() => {
  const cap = CONFIG.RATE_LIMIT_SHARED_CAP;
  const used = store.listBudget;
  return `近 60 秒窗口还剩 ${used} 次可用（自压上限 ${cap}/分，另留 ${store.settings.windowReserve} 次给其它模块）。`
    + 'adaptive 模式下每轮请求贴着这个余量跑：翻页优先（决定能看到多少候选），余下的给状态核验；用满即止，下轮继续。';
});
/* ── 位置 / 城市（与帮派战看板同源，lib/utils/regions） ── */
const regionOptions = [
  ...REGIONS.filter((r) => r !== 'Torn').map((r) => ({ value: r, label: REGION_LABEL[r] })),
  { value: REGION_UNKNOWN, label: '认不出国家' },
];
function regionLabelOf(v: string): string {
  return v === REGION_UNKNOWN ? '认不出国家' : regionName(v as never);
}
function onAddRegion(e: Event) {
  const v = (e.target as HTMLSelectElement).value;
  if (v && !store.filter.regions.includes(v)) store.setFilter({ regions: [...store.filter.regions, v] });
  (e.target as HTMLSelectElement).value = '';
}
function removeRegion(v: string) {
  store.setFilter({ regions: store.filter.regions.filter((x) => x !== v) });
}
</script>
