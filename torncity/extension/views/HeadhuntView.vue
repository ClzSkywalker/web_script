<template>
  <!-- 布局契约（v0.16.22）：根 .page（height:100%），条件/进度/历史行 = 自然高度，
       结果卡 = .page-primary 填满视口剩余高度、表格在 .tbl-wrap 内部滚动——
       条件卡收起后死空间全部让给列表（此前 .page-shell 纯页面流，卡片下方全是空白）；
       降级：顶部内容 + 列表地板超过视口时 .content 整页滚动（契约自带） -->
  <div class="page page-shell">
    <div class="page-head">
      <div>
        <div class="panel-title" style="font-size:15px">挖人</div>
        <div class="dim" style="font-size:11.5px">
          只读官方 API · 不自动私聊 / 不自动申请 · 每人 1 次 <code>hof</code> 实测总 WS
        </div>
      </div>
      <div class="toolbar" style="margin:0">
        <span class="seg">
          <button :class="{ on: st.source === 'company' }" :disabled="st.running" @click="st.setSource('company')">公司员工</button>
          <button :class="{ on: st.source === 'search' }" :disabled="st.running" @click="st.setSource('search')">玩家搜索</button>
        </span>
        <span class="dim" style="font-size:11px">
          {{ st.source === 'company' ? '行业名录 → 公司名单 → 逐人核验' : '系统条件下推 /user/search · 自定义条件本地过滤' }}
        </span>
      </div>
    </div>

    <div v-if="st.error" class="banner error">{{ st.error }}</div>
    <div v-if="st.rateWait" class="banner warn">
      官方接口返回限速（错误码 5），{{ st.rateWait }}s 后自动重试
      <span class="dim">退避时间计入时长上限，不会额外扣请求</span>
    </div>
    <div v-if="st.running" class="banner info">
      {{ st.paused ? '已暂停（进度保留）' : '扫描中' }}
      <span class="dim">其余模块的 API 请求会自动排队</span>
    </div>

    <div class="card hh-cond">
      <!-- ── 摘要行（常驻，2026-12-07）：条件卡默认收起，非默认条件以短 chip 摘要；
           主按钮常驻右侧——折叠态不展开也能直接开跑（运行态换成 暂停/继续/取消）── -->
      <div class="hh-sum">
        <button type="button" class="hh-sum-btn" title="展开 / 收起挖人条件"
                @click="st.setFiltersFolded(!st.filtersFolded)">
          <span class="hh-arrow" :class="{ open: !st.filtersFolded }">▾</span>
          <b>挖人条件</b>
          <span class="hh-chips">
            <span v-for="c in condChips.slice(0, 4)" :key="c" class="hh-chip">{{ c }}</span>
            <span v-if="condChips.length > 4" class="hh-chip">+{{ condChips.length - 4 }}</span>
            <span v-if="!condChips.length" class="dim">未设条件（展开设置）</span>
          </span>
          <span class="dim hh-est">预计约 {{ st.estimate.requests }} 次请求</span>
          <span v-if="st.saveError" class="warn-txt" title="条件改动写库失败，展开检查">条件未存上</span>
        </button>
        <div class="hh-sum-act">
          <template v-if="st.running">
            <button v-if="!st.paused" class="btn" @click="st.pause()">暂停</button>
            <button v-else class="btn" @click="st.resume()">继续</button>
            <button class="btn btn-danger" @click="st.cancel()">取消（保留结果）</button>
          </template>
          <button v-else class="btn btn-pri" :disabled="!st.canStart" @click="st.start()">开始挖！</button>
        </div>
      </div>

      <div v-show="!st.filtersFolded" class="hh-body">
      <!-- ── 公司员工档 ── -->
      <template v-if="st.source === 'company'">
        <div class="filters">
          <label class="field">行业
            <select class="in" style="width:190px" :value="st.company.typeId ?? ''" @change="onTypeChange">
              <option v-for="t in st.industryTypes" :key="t.typeId" :value="t.typeId">
                {{ t.nameZh }} {{ t.name }}（{{ t.typeId }}）
              </option>
            </select>
            <span v-if="st.myTypeId && st.company.typeId === st.myTypeId" class="chip on" title="默认取你所在公司的行业">
              我司
            </span>
          </label>
          <span class="field">公司星级
            <select class="in" style="width:72px" :value="starValue('min')" @change="setStars('min', $event)">
              <option value="">任意</option>
              <option v-for="n in 10" :key="'lo' + n" :value="n">{{ n }}★</option>
            </select>
            <span class="to">to</span>
            <select class="in" style="width:72px" :value="starValue('max')" @change="setStars('max', $event)">
              <option value="">任意</option>
              <option v-for="n in 10" :key="'hi' + n" :value="n">{{ n }}★</option>
            </select>
          </span>
          <span class="field">任职
            <NumField v-model="st.company.tenureMin" width="60px" />
            <span class="to">to</span>
            <NumField v-model="st.company.tenureMax" width="60px" suffix="天" />
          </span>
          <label class="field">最后活跃
            <select class="in" :value="st.company.lastActiveHours ?? 0" @change="setActiveHours">
              <option :value="24">24h</option>
              <option :value="72">72h</option>
              <option :value="0">不限</option>
            </select>
          </label>
          <span class="field">范围
            <span class="seg seg-sm">
              <button :class="{ on: st.company.scope === 'industry' }" @click="setScope('industry')">全行业</button>
              <button :class="{ on: st.company.scope === 'picked' }" @click="setScope('picked')">指定公司</button>
            </span>
          </span>
        </div>
        <div v-if="st.company.scope === 'picked'" class="filters" style="margin-top:6px">
          <label class="field">公司（可多选）
            <select v-model="st.company.companyIds" class="in" multiple style="width:260px;height:72px">
              <option v-for="c in st.companies" :key="c.id" :value="c.id">{{ c.rating }}★ {{ c.name }}（{{ c.hired }} 人）</option>
            </select>
          </label>
          <span class="dim" style="font-size:11px">不选 = 当前星级范围内的全部公司</span>
        </div>
        <div class="filters" style="margin-top:6px">
          <label class="field">职位白名单（可多选，空 = 不限）
            <select v-model="st.company.positions" class="in" multiple style="width:200px;height:72px">
              <option v-for="p in st.positionNames" :key="p" :value="p">{{ p }}</option>
            </select>
          </label>
          <span class="dim" style="font-size:11px">
            职位名来自公司员工名单，精确匹配；本行业 {{ st.positionNames.length }} 个职位
          </span>
        </div>
        <div class="dim" style="font-size:11px;margin-top:6px">
          候选公司 {{ st.companies.length }} 家 · 员工约 {{ st.candidateTotal }} 人
          <span v-if="st.rosterAt">· 星级来自实时名录（{{ fromNow(st.rosterAt) }}）</span>
          <span v-else class="warn-txt">
            · 星级来自行业快照{{ st.snapshotAt ? `（同步于 ${fromNow(st.snapshotAt)}）` : '' }}，可能已过期（星级每周结算）
          </span>
          <button class="btn" style="margin-left:8px;padding:1px 8px;font-size:11px"
                  :disabled="st.rosterLoading || st.running" @click="st.refreshRoster(true)">
            {{ st.rosterLoading ? '刷新中…' : '刷新名录' }}
          </button>
        </div>
      </template>

      <!-- ── 玩家搜索档 ── -->
      <template v-else>
        <div class="sub-hd">指定 UID<span class="dim">填了就只查这些人：不发 search，每人 2 次请求（hof + profile）</span></div>
        <div class="filters">
          <label class="field">UID 列表
            <input v-model="st.sys.ids" class="in" style="width:240px" placeholder="如 4033481 1234567（逗号/空格/换行分隔）">
          </label>
          <span v-if="st.idMode" class="chip on">直查 {{ st.idCount }} 人</span>
          <span v-else class="dim" style="font-size:11px">留空 = 按下面的系统条件搜索</span>
        </div>

        <div class="sub-hd">系统条件<span class="dim">{{ st.idMode ? '直查档按 ID 查，这些条件不参与（自定义条件仍生效）' : '下推给 /user/search · 0 请求' }}</span></div>
        <div class="filters" :style="{ opacity: st.idMode ? 0.5 : 1 }">
          <label class="field">名字 <input v-model="st.sys.name" class="in" style="width:110px" placeholder="可留空"></label>
          <label class="field">在职
            <select v-model="st.sys.company" class="in" style="width:200px">
              <option value="any">不限</option>
              <option value="not">不在玩家公司（含系统职业）</option>
              <option value="none">仅无业</option>
              <option value="job">仅系统职业</option>
              <option value="in">在玩家公司</option>
            </select>
          </label>
          <label class="field">帮派
            <select v-model="st.sys.faction" class="in" style="width:78px">
              <option value="any">不限</option><option value="in">有</option><option value="out">无</option><option value="ids">id</option>
            </select>
            <input v-if="st.sys.faction === 'ids'" v-model="factionIdsText" class="in" style="width:92px" placeholder="1;2;3">
          </label>
          <label class="field">性别
            <select v-model="st.sys.gender" class="in" style="width:70px">
              <option value="any">不限</option><option value="male">男</option><option value="female">女</option><option value="enby">enby</option>
            </select>
          </label>
          <label class="field">婚姻
            <select v-model="st.sys.married" class="in" style="width:70px">
              <option value="any">不限</option><option value="yes">已婚</option><option value="no">未婚</option>
            </select>
          </label>
          <span class="field" title="三个状态各自「任意 / 是 / 否」；多个条件时官方只能下推一个，其余在核验时本地判">
            状态
            <span v-for="s in STATES" :key="s.key" class="field">
              {{ s.label }}
              <select :value="st.sys[s.key]" class="in" style="width:58px" @change="setState(s.key, $event)">
                <option value="any">任意</option>
                <option value="yes">是</option>
                <option value="no">不在</option>
              </select>
            </span>
          </span>
        </div>
        <div class="filters" style="margin-top:6px">
          <span class="field">等级
            <NumField v-model="st.sys.levelMin" width="52px" />
            <span class="to">to</span>
            <NumField v-model="st.sys.levelMax" width="52px" />
          </span>
          <span class="field">账号年龄
            <NumField v-model="st.sys.ageMin" width="60px" />
            <span class="to">to</span>
            <NumField v-model="st.sys.ageMax" width="60px" suffix="天" />
          </span>
          <span class="field" title="官方 Offences：这个玩家累计的犯罪次数（不是犯罪类型、也不是犯罪记录明细）。数值越大说明账号越老练 / 越活跃；两端留空 = 不限。">
            犯罪次数
            <NumField v-model="st.sys.offencesMin" width="60px" />
            <span class="to">to</span>
            <NumField v-model="st.sys.offencesMax" width="60px" />
          </span>
          <label class="field">最后活跃
            <select v-model="st.sys.active" class="in" style="width:104px">
              <option value="any">不限</option><option value="now">15 分钟内</option><option value="recent">1 小时内</option>
              <option value="hour">最近 1 小时</option><option value="day">今天</option><option value="week">本周</option>
              <option value="month">本月</option>
            </select>
          </label>
          <label class="field">排序
            <select v-model="st.sys.sort" class="in" style="width:130px">
              <option value="desc">最近活跃优先</option><option value="asc">最久未动优先</option>
            </select>
          </label>
        </div>
      </template>

      <!-- ── 自定义条件（两档同一套控件，但条件各存各的：换档会换上那一档自己记的）── -->
      <div class="sub-hd alt">自定义条件<span class="dim">在我们这边过滤 · 需要请求的项会逐人查询 · 两档各记各的</span></div>
      <div class="filters">
        <span class="field">总 WS（实测）
          <NumField v-model="st.custom.wsMin" width="72px" />
          <span class="to">to</span>
          <NumField v-model="st.custom.wsMax" width="72px" />
        </span>
        <span class="field">日均Xan
          <NumField v-model="st.custom.xanMin" width="60px" />
          <span class="to">to</span>
          <NumField v-model="st.custom.xanMax" width="60px" />
        </span>
        <span class="field">连续活跃
          <NumField v-model="st.custom.streakMin" width="60px" />
          <span class="to">to</span>
          <NumField v-model="st.custom.streakMax" width="60px" suffix="天" />
        </span>
        <span class="field">屏蔽系统职业
          <label v-for="j in st.systemJobs" :key="j" class="field">
            <input v-model="st.custom.banJobs" type="checkbox" :value="j"> {{ j }}
          </label>
        </span>
        <span class="field">排除
          <label class="field" :title="`从官方日志读（/user/log 里的 Message send + 收件人）：给谁发过消息、什么时候，是官方数据。每轮开始挖之前会自动重读一次，不缓存。${st.sendSync ? `上次读取 ${fromNow(st.sendSync.at)}，覆盖最近 ${st.sendSync.days} 天` : '尚未读取'}`">
            <input :checked="st.custom.contactedWithinDays != null" type="checkbox"
                   @change="toggleContactCooldown(($event.target as HTMLInputElement).checked)">
            最近 <input v-model.number="st.custom.contactedWithinDays" class="in" style="width:44px" type="number" min="1" :disabled="st.custom.contactedWithinDays == null"> 天内发过消息
          </label>
          <button class="btn" :disabled="st.syncingSends" :title="st.sendSync
            ? `上次读取 ${fromNow(st.sendSync.at)}：日志里 ${st.sendSync.sends} 条 Message send，涉及 ${st.sendSync.people} 人${st.sendSync.truncated ? '（翻页到上限，可能不全）' : ''}`
            : '从官方日志读「最近 N 天我给谁发过消息」'" @click="st.syncSends()">
            {{ st.syncingSends ? '读取中…' : '现在读取' }}
          </button>
          <span v-if="st.sendError" class="warn-txt" style="font-size:11px" :title="st.sendError">
            最近 {{ st.custom.contactedWithinDays ?? 3 }} 天：{{ st.sendError }}
          </span>
          <span v-else-if="st.sendSync" class="dim" style="font-size:11px">
            最近 {{ st.sendSync.days }} 天：已读 {{ st.sendSync.sends }} 条 · {{ st.sendSync.people }} 人{{ st.sendSync.truncated ? '（未走完窗口，可能不全）' : '' }}
          </span>
          <span v-else class="dim" style="font-size:11px">尚未读取（最近 {{ st.custom.contactedWithinDays ?? 3 }} 天）</span>
          <label class="field"><input v-model="st.custom.excludeMine" type="checkbox"> 我司员工</label>
          <label class="field" :title="`命中清单：最近 ${st.hitIdsCap} 个挖到过的人（不是「最近 N 次运行」），超出淘汰最老的`">
            <input v-model="st.custom.excludeHistory" type="checkbox"> 历史已挖到
          </label>
          <label class="field" :title="'命中清单最多记多少人（默认 300）'">上限
            <input :value="st.hitIdsCap" class="in" style="width:56px" type="number" min="1"
                   @change="st.setHitsCap(Number(($event.target as HTMLInputElement).value))"> 人
          </label>
        </span>
      </div>

      <div class="stop-row">
        <span class="field" style="color:var(--c-text)">停止条件</span>
        <label class="field" :title="st.idMode ? '直查档不受命中数截断：填了几个 ID 就核验几个' : ''">
          命中 <input v-model.number="st.limits.maxResults" class="in" style="width:56px" type="number" min="1" :disabled="st.idMode"> 个即停
        </label>
        <label class="field">时长
          <select class="in" :value="st.limits.maxDurationMs / 60000" @change="onDurationChange">
            <option v-for="m in DURATIONS" :key="m" :value="m">{{ m }} 分钟</option>
          </select>
        </label>
        <span class="dim" style="font-size:11px">
          不设请求预算：60 次/分 × 时长即隐含请求上限（约 {{ impliedRequests }} 次）；请求数只显示不拦截
        </span>
        <!-- 条件落库的实况：改完就能看到有没有存下去，而不是刷新后才发现没存 -->
        <span v-if="st.saveError" class="warn-txt" style="font-size:11px">{{ st.saveError }}</span>
        <span v-else-if="st.savedAt" class="dim" style="font-size:11px" title="条件改动每次都写库（IndexedDB + chrome.storage.local 双写）">
          条件已存 {{ clock(st.savedAt) }}
        </span>
      </div>

      <div class="est-row">
        <span class="est">
          预计 <b>约 {{ st.estimate.requests }}</b> 次请求 · <b>约 {{ st.estimate.minutes }} 分钟</b>
          · 候选 <b>{{ st.candidateTotal || '—' }}</b> 人 · 本次预计核验 <b>{{ st.estimate.people }}</b> 人（{{ pct(st.estimate.coverage) }}）
        </span>
        <span class="chip" :class="{ on: st.poolStats.people > 0 }" title="已核验过的人 7 天内 0 请求复用">
          池内 {{ st.poolStats.people }} 人 · {{ st.poolStats.companies }} 家
        </span>
        <button class="btn" :disabled="st.running" @click="st.clearPool()">清空缓存池</button>
        <button v-if="st.source === 'company'" class="btn" :disabled="st.running" title="只清当前行业这些公司的池子与名单缓存"
                @click="st.clearPoolByIndustry()">按行业清空</button>
        <span v-if="suggested != null && (st.custom.wsMin == null || st.custom.wsMin < suggested)" class="hint">
          {{ st.company.starsMin }}★ 员工的实测 WS 在 {{ fmtNum(suggested) }} 以上，
          <button class="btn" style="padding:1px 6px;font-size:11px" @click="st.custom.wsMin = suggested">用 {{ fmtNum(suggested) }}</button>
          否则等于不筛
        </span>
        <span style="flex:1"></span>
        <button v-if="st.source === 'search' && !st.idMode && st.searchTotal == null" class="btn" :disabled="st.running || st.sysEmpty"
                title="花 1 次请求问一下这类人全服有多少（只取 total，不核验）" @click="st.probeSearchTotal()">预估人数</button>
        <span v-if="st.sysEmpty" class="warn-txt">系统条件全空：全服几十万人，至少给一个条件</span>
        <!-- 主按钮只在折叠摘要行保留一份：展开时这里不再重复，避免两个「开始挖！」 -->
      </div>
      </div><!-- /hh-body 条件区折叠容器 -->
    </div>

    <!-- ── 进度 ── -->
    <div v-if="st.progress" class="card">
      <div class="prog-head">
        <span>阶段 <b>{{ phaseText }}</b></span>
        <span v-if="st.source === 'company'">公司 <b>{{ st.progress.scannedCompanies }}/{{ st.progress.totalCompanies }}</b></span>
        <span v-else-if="!st.idMode">已翻 <b>{{ pagesScanned(st.progress.verified, 0) }}</b> 页</span>
        <span>核验 <b>{{ st.progress.verified }}</b>/{{ st.progress.totalPlayers || '—' }}</span>
        <span>请求 <b>{{ st.progress.requests }}</b></span>
        <span v-if="st.idMode">命中 <b>{{ st.progress.hits }}</b></span>
        <span v-else>命中 <b>{{ st.progress.hits }}/{{ st.limits.maxResults }}</b></span>
        <span>用时 <b>{{ mmss(st.progress.elapsedMs) }}</b> / {{ st.limits.maxDurationMs / 60000 }}:00</span>
      </div>
      <div class="bar"><i :style="{ width: pct(st.progress.totalPlayers ? st.progress.verified / st.progress.totalPlayers : 0) }"></i></div>
      <div class="dim" style="font-size:11.5px;margin-top:6px">
        {{ st.progress.current ? '正在核验 ' + st.progress.current : '准备中' }}
        <span v-if="st.lastStop"> · 上次停止：{{ st.lastStop }}</span>
      </div>
    </div>

    <!-- ── 历史运行 ── -->
    <div v-if="st.runs.length" class="toolbar" style="margin:0 0 8px">
      <span class="dim" style="font-size:11.5px">历史运行</span>
      <select class="in" style="width:280px" :value="viewRunId" @change="onViewRun">
        <option value="current">本次（{{ st.results.length }} 人）</option>
        <option v-for="r in st.runs" :key="r.id" :value="r.id">
          {{ fmtClockAuto(r.ts) }} · {{ r.source === 'search' ? '搜索' : '公司' }} · {{ r.results.length }} 人 · {{ stopText(r.stats.stopReason) }}
        </option>
      </select>
    </div>

    <div v-if="st.diffCandidates.length" class="toolbar" style="margin:0 0 8px">
      <span class="dim" style="font-size:11.5px">对比基线</span>
      <select v-model="st.diffBaseId" class="in" style="width:280px">
        <option :value="null">不对比</option>
        <option v-for="r in st.diffCandidates" :key="r.id" :value="r.id">
          {{ fmtClockAuto(r.ts) }} · {{ r.source === 'search' ? '搜索' : '公司' }} · {{ r.results.length }} 人
        </option>
      </select>
      <template v-if="st.diff">
        <span class="chip on">新增 {{ st.diff.summary.added }}</span>
        <span class="chip">消失 {{ st.diff.summary.removed }}</span>
        <span class="chip">WS 涨 {{ st.diff.summary.wsUp }}</span>
        <span class="chip">跌 {{ st.diff.summary.wsDown }}</span>
        <span v-if="st.diff.summary.joinedMine" class="chip on">已入职 {{ st.diff.summary.joinedMine }}</span>
      </template>
    </div>

    <div class="page-primary">
      <ResultTable
        :rows="shownRows"
        :is-search="st.source === 'search'"
        :cover-text="coverText"
        :empty-title="emptyTitle"
        :empty-hint="emptyHint"
        :marks="viewRunId === 'current' ? marksMap : undefined"
        :pitched="st.pitchedMap"
        @note="st.setNote"
        @pitch="openCompose"
        @copy="copyPitch"
        @export="st.exportCsv"
      />
    </div>
  </div>
</template>

<script setup lang="ts">
// 挖人页：条件（两档）→ 扫描 → 结果；算全部在 lib/headhunt
import { computed, onBeforeUnmount, onMounted, ref } from 'vue';
import { browser } from '#imports';
import { fmtClockAuto, fmtTimeSecMs } from '../lib/utils/format';
import { DURATIONS, HEADHUNT_DEFAULT_LIMITS, useHeadhuntStore } from '../lib/stores/headhunt';
import { buildPitch, impliedRequestCap, pagesScanned, type ResultRow } from '../lib/headhunt';
import { toast } from '../components/toast';
import ResultTable from './headhunt/ResultTable.vue';
import NumField from './headhunt/NumField.vue';

const st = useHeadhuntStore();
const factionIdsText = ref('');
const viewRunId = ref('current');

/** 从对方主页切回来时，重新读一遍池子标记（私信关闭是内容脚本在后台判定落库的） */
function onWindowFocus(): void { void st.refreshPoolFlags(); }

onMounted(() => {
  void st.loadContext();
  window.addEventListener('focus', onWindowFocus);
});
onBeforeUnmount(() => window.removeEventListener('focus', onWindowFocus));

const impliedRequests = computed(() => impliedRequestCap(st.limits.maxDurationMs));
const suggested = computed(() => st.suggestWsMin());

/**
 * 折叠摘要行上的条件 chips：只列「非默认」的条件，默认值不占位（2026-12-07）。
 * 展示层映射（值→短文案），条件语义以 lib/headhunt 为准；最多显示 4 枚，其余 +N。
 */
const condChips = computed<string[]>(() => {
  const out: string[] = [];
  if (st.idMode) out.push(`直查 ${st.idCount} 人`);
  if (st.source === 'company') {
    const c = st.company;
    if (c.starsMin > 1 || c.starsMax < 10) out.push(c.starsMin === c.starsMax ? `${c.starsMin}★` : `${c.starsMin}★~${c.starsMax}★`);
    if (c.tenureMin != null) out.push(`任职≥${c.tenureMin}天`);
    if (c.tenureMax != null) out.push(`任职≤${c.tenureMax}天`);
    if (c.lastActiveHours) out.push(`${c.lastActiveHours}h内活跃`);
    if (c.scope === 'picked') out.push(c.companyIds.length ? `${c.companyIds.length} 家公司` : '全部公司（未挑选）');
    if (c.positions.length) out.push(`${c.positions.length} 个职位`);
  } else if (!st.idMode) {
    const s = st.sys;
    if (s.name.trim()) out.push(`名:${s.name.trim()}`);
    const JOB: Record<string, string> = { not: '不在玩家公司', none: '仅无业', job: '仅系统职业', in: '在玩家公司' };
    if (s.company !== 'any') out.push(JOB[s.company] ?? s.company);
    if (s.faction !== 'any') out.push(s.faction === 'ids' ? '帮派:id' : s.faction === 'in' ? '有帮派' : '无帮派');
    if (s.gender !== 'any') out.push({ male: '男', female: '女', enby: 'enby' }[s.gender] ?? s.gender);
    if (s.married !== 'any') out.push(s.married === 'yes' ? '已婚' : '未婚');
    for (const t of STATES) if (s[t.key] !== 'any') out.push(`${t.label}:${s[t.key] === 'yes' ? '是' : '否'}`);
    if (s.levelMin != null) out.push(`Lv≥${s.levelMin}`);
    if (s.levelMax != null) out.push(`Lv≤${s.levelMax}`);
    if (s.ageMin != null) out.push(`年龄≥${s.ageMin}天`);
    if (s.ageMax != null) out.push(`年龄≤${s.ageMax}天`);
    if (s.offencesMin != null) out.push(`犯罪≥${s.offencesMin}`);
    if (s.offencesMax != null) out.push(`犯罪≤${s.offencesMax}`);
    if (s.active !== 'any') out.push({ now: '15分钟内', recent: '1小时内', hour: '最近1小时', day: '今天', week: '本周', month: '本月' }[s.active] ?? s.active);
    if (s.sort === 'asc') out.push('最久未动优先');
  }
  const u = st.custom;
  if (u.wsMin != null) out.push(`WS≥${fmtNum(u.wsMin)}`);
  if (u.wsMax != null) out.push(`WS≤${fmtNum(u.wsMax)}`);
  if (u.xanMin != null) out.push(`Xan≥${u.xanMin}`);
  if (u.xanMax != null) out.push(`Xan≤${u.xanMax}`);
  if (u.streakMin != null) out.push(`连续≥${u.streakMin}天`);
  if (u.streakMax != null) out.push(`连续≤${u.streakMax}天`);
  if (u.banJobs.length) out.push(`屏蔽 ${u.banJobs.length} 职业`);
  if (u.contactedWithinDays != null) out.push(`${u.contactedWithinDays}天内联系过`);
  if (u.excludeMine) out.push('排除我司');
  if (u.excludeHistory) out.push('排除历史');
  // 停止条件只在偏离默认时占位（默认 10 个 / 10 分钟不占位，与「默认值不占位」口径一致）
  if (!st.idMode) {
    if (st.limits.maxResults !== HEADHUNT_DEFAULT_LIMITS.maxResults) out.push(`命中 ${st.limits.maxResults} 个停`);
    if (st.limits.maxDurationMs !== HEADHUNT_DEFAULT_LIMITS.maxDurationMs) out.push(`${st.limits.maxDurationMs / 60000} 分钟`);
  }
  return out;
});

const phaseText = computed(() => {
  const p = st.progress;
  if (!p) return '—';
  return p.phase === 'enumerating' ? '1/2 枚举' : p.phase === 'verifying' ? '2/2 核验' : '收尾';
});
const coverText = computed(() => {
  const p = st.progress;
  if (!p) return st.poolStats.people ? `池内 ${st.poolStats.people} 人可 0 请求复用` : '';
  const total = p.totalPlayers || 0;
  return `已核验 ${p.verified}/${total || '—'} 人（${total ? pct(p.verified / total) : '—'}）`;
});
const emptyTitle = computed(() => {
  if (st.running) return '还在扫，命中一个就出现一个';
  return st.lastStop === '时长耗尽' || st.lastStop === '用户取消' ? '本次没找到达标的人' : '还没有扫描结果';
});
const emptyHint = computed(() => {
  if (!st.progress) return '设好条件点「开始挖！」；结果表只放达标者，WS 一律实测';
  const p = st.progress;
  if (st.running) return `已核验 ${p.verified}/${p.totalPlayers || '—'} 人，命中 ${p.hits}/${st.limits.maxResults}。达标的人会立刻加进这张表，不用等跑完。`;
  return `已核验 ${p.verified}/${p.totalPlayers || '—'} 人。再跑一次会从断点继续，已核验的人不重复花钱。`;
});

const marksMap = computed(() => {
  const out: Record<number, { tag: 'new' | 'gone' | 'ws' | 'mine'; delta?: number }> = {};
  for (const e of st.diff?.entries ?? []) out[e.playerId] = { tag: e.tag, delta: e.delta };
  return out;
});

const shownRows = computed<ResultRow[]>(() => (viewRunId.value === 'current'
  ? st.results
  : (st.runs.find((r) => r.id === viewRunId.value)?.results ?? [])));

function clock(ts: number): string {
  return fmtTimeSecMs(ts);   // 统一展示时区（此前手写 getHours = 浏览器本地时区）
}
function fromNow(ts: number): string {
  const m = Math.max(0, Math.round((Date.now() - ts) / 60000));
  if (m < 1) return '刚刚';
  if (m < 60) return `${m} 分钟前`;
  if (m < 1440) return `${Math.round(m / 60)} 小时前`;
  return `${Math.round(m / 1440)} 天前`;
}

function pct(v: number): string { return `${Math.round(Math.max(0, Math.min(1, v)) * 100)}%`; }
function mmss(ms: number): string {
  const s = Math.floor(ms / 1000);
  return String(Math.floor(s / 60)).padStart(2, '0') + ':' + String(s % 60).padStart(2, '0');
}
function fmtNum(v: number | null | undefined): string {
  if (v == null) return '不限';
  if (Math.abs(v) >= 1e6) return v / 1e6 + 'm';
  if (Math.abs(v) >= 1e3) return Math.round(v / 1e3) + 'k';
  return String(v);
}
const STATES = [
  { key: 'travel' as const, label: '旅行' },
  { key: 'hospital' as const, label: '住院' },
  { key: 'jail' as const, label: '监狱' },
];
function setState(key: 'travel' | 'hospital' | 'jail', e: Event): void {
  st.sys[key] = (e.target as HTMLSelectElement).value as 'any' | 'yes' | 'no';
}

/** 星级下拉：任意 = 下界 1 / 上界 10（1–10 就是全部档位） */
function starValue(which: 'min' | 'max'): number | '' {
  const v = which === 'min' ? st.company.starsMin : st.company.starsMax;
  return v === (which === 'min' ? 1 : 10) ? '' : v;
}
function setStars(which: 'min' | 'max', e: Event): void {
  const raw = (e.target as HTMLSelectElement).value;
  const v = raw === '' ? (which === 'min' ? 1 : 10) : Number(raw);
  if (which === 'min') st.company.starsMin = v;
  else st.company.starsMax = v;
}
function setActiveHours(e: Event): void {
  const v = Number((e.target as HTMLSelectElement).value) || 0;
  st.company.lastActiveHours = v === 0 ? null : v;
}
function onDurationChange(e: Event): void {
  st.limits.maxDurationMs = (Number((e.target as HTMLSelectElement).value) || 10) * 60_000;
}
async function onTypeChange(e: Event): Promise<void> {
  const id = Number((e.target as HTMLSelectElement).value);
  st.company.typeId = Number.isFinite(id) ? id : null;
  st.company.companyIds = [];
  st.company.positions = [];
  await Promise.all([st.loadCompanies(st.company.typeId), st.loadPositions(st.company.typeId)]);
}
async function setScope(next: 'industry' | 'picked'): Promise<void> {
  if (st.company.scope === next) return;
  st.company.scope = next;
  await st.loadCompanies(st.company.typeId);
}
function onViewRun(e: Event): void {
  viewRunId.value = (e.target as HTMLSelectElement).value;
}
function stopText(reason: string): string {
  switch (reason) {
    case 'hit': return '命中达标';
    case 'timeup': return '时长耗尽';
    case 'exhausted': return '全量扫完';
    case 'cancelled': return '用户取消';
    default: return '出错中止';
  }
}
function copyPitch(playerId: number): void {
  const row = shownRows.value.find((r) => r.playerId === playerId);
  if (!row) return;
  const text = buildPitch(row);
  if (navigator.clipboard?.writeText) {
    void navigator.clipboard.writeText(text).then(
      () => toast('文案已复制（发送由你自己决定）', 'success'),
      () => toast(text, 'info'),
    );
  } else {
    toast(text, 'info');
  }
}

/**
 * 「私信」按钮：直接开 Torn 的消息系统写消息页（`messages.php#/p=compose&XID=`，需求 D14）。
 * 「已联系」的判定仍然是官方日志 Message send（真发出去才进冷却期过滤，D14 不变）；
 * 本地只记一个「今天点过」的视觉标记（pitchedMap，当天有效），帮用户核对哪几行还没点，不参与过滤。
 */
function openCompose(playerId: number): void {
  st.markPitched(playerId);
  const url = `https://www.torn.com/messages.php#/p=compose&XID=${playerId}`;
  try {
    if (browser?.tabs?.create) void browser.tabs.create({ url });
    else window.open(url, '_blank', 'noopener');
  } catch { window.open(url, '_blank', 'noopener'); }
}

/** 冷却期开关：关掉 = 不限（null），打开 = 保留原天数或回到默认 3 天 */
function toggleContactCooldown(on: boolean): void {
  st.custom.contactedWithinDays = on ? (st.custom.contactedWithinDays ?? 3) : null;
}
</script>

<style scoped>
.page-shell { display: flex; flex-direction: column; gap: 10px; }
.page-head { display: flex; align-items: flex-start; justify-content: space-between; gap: 10px; flex-wrap: wrap; }
/* ── 条件卡折叠（2026-12-07，用户反馈「条件一大堆但列表很短」）──────────
   摘要行常驻：左区（可点）= ▾ + 条件 chips 摘要 + 预计请求数；右侧主按钮常驻（折叠态可直接开跑）。
   条件区 v-show 收起，展开态记忆在 settings（headhunt.filtersFolded）；运行中 store 自动收起一次 */
.hh-sum { display: flex; align-items: center; gap: 10px; }
.hh-sum-btn { display: flex; align-items: center; gap: 8px; flex: 1 1 auto; min-width: 0;
  background: none; border: 0; color: var(--c-text); font-family: inherit; font-size: 12px;
  cursor: pointer; padding: 2px 0; text-align: left; }
.hh-sum-btn b { color: #fff; flex-shrink: 0; }
.hh-arrow { color: var(--c-dim); flex-shrink: 0; transition: transform .2s; }
.hh-arrow.open { transform: rotate(180deg); }
.hh-chips { display: inline-flex; align-items: center; gap: 4px; flex-wrap: wrap; min-width: 0; }
.hh-chip { font-size: 10.5px; padding: 1px 7px; border-radius: 9px; border: 1px solid var(--c-border);
  color: var(--c-text); background: #22272d; white-space: nowrap; }
.hh-est { flex-shrink: 0; }
.hh-sum-act { display: flex; gap: 8px; flex-shrink: 0; }
.hh-body { margin-top: 10px; }
@media (max-width: 719px) {
  .page-head .dim { display: none; }     /* 页头两行说明手机档收掉（语义已在控件释义里）；说明嵌在子 div 里，不能写 > */
  .hh-est { display: none; }             /* 摘要行手机档去掉请求数，太挤 */
  .hh-sum-act .btn { padding: 6px 10px; min-height: 36px; }   /* 主按钮触控档 */
}
.seg { display: flex; gap: 4px; }
.seg button { background: #2a2f36; border: 1px solid #3d444d; border-radius: 5px; color: var(--c-text);
  padding: 3px 10px; font-size: 11.5px; cursor: pointer; font-family: inherit; }
.seg button.on { border-color: var(--c-accent); background: #2a1a1e; color: #fff; }
.seg button[disabled] { opacity: .5; cursor: not-allowed; }
.seg-sm button { padding: 2px 8px; font-size: 11px; }
select[multiple] { padding: 2px; }
.filters { display: flex; flex-wrap: wrap; gap: 8px 14px; align-items: center; }
.field { display: inline-flex; align-items: center; gap: 5px; font-size: 12px; color: var(--c-dim); }
.to { color: var(--c-dim); font-size: 11px; opacity: .8; }
.sub-hd { display: flex; align-items: baseline; gap: 8px; margin: 4px 0 7px; font-size: 11.5px; color: #fff; }
.sub-hd::before { content: ""; width: 3px; height: 11px; border-radius: 2px; background: var(--c-accent); align-self: center; }
.sub-hd.alt::before { background: var(--c-blue); }
.stop-row { display: flex; flex-wrap: wrap; gap: 8px 16px; align-items: center;
  margin-top: 10px; padding-top: 10px; border-top: 1px dashed #2b3138; }
.est-row { display: flex; flex-wrap: wrap; gap: 8px 14px; align-items: center; margin-top: 10px; }
.est-row .est { font-size: 12px; color: var(--c-text); }
.est-row .est b { color: #fff; font-variant-numeric: tabular-nums; }
.chip { display: inline-block; font-size: 10.5px; padding: 1px 8px; border-radius: 9px;
  border: 1px solid var(--c-border); color: var(--c-dim); background: #22272d; }
.chip.on { color: var(--c-green); border-color: #2c4536; background: #17251c; }
.warn-txt { color: var(--c-yellow); font-size: 11.5px; }
.prog-head { display: flex; flex-wrap: wrap; gap: 6px 18px; align-items: baseline; font-size: 12px; color: var(--c-dim); }
.prog-head b { color: #fff; font-variant-numeric: tabular-nums; }
.bar { height: 8px; background: #262b31; border-radius: 4px; overflow: hidden; margin-top: 8px; }
.bar > i { display: block; height: 100%; background: var(--c-blue); transition: width .18s linear; }
</style>
