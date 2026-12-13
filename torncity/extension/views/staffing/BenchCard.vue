<template>
  <!-- data-fold = 实机核对的选择器钩子：folded 只留标题行 / open 正文展开；不可折叠的宿主（行业详情页）没有这个属性 -->
  <div :class="[cardClass, { 'is-foldable': foldable, 'is-folded': folded }]"
    :data-fold="foldable ? (folded ? 'folded' : 'open') : undefined">
    <div class="panel-title">
      <span>岗位分布基准</span>
      <span class="dim" style="font-weight:400;font-size:11px">同行业 + 同容量{{ starSuffix }} · 周收入 Top {{ sampleTarget }} 家的岗位构成</span>
      <span style="flex:1"></span>
      <!-- 收起时正文看不见：标题行补一句状态（有结果 = 共识编制与差异数；没结果 = 尚未调研） -->
      <span v-if="folded && foldStatus" class="bench-fold-status" :class="foldStatusCls">{{ foldStatus }}</span>
      <span v-if="loading" class="dim" style="font-size:11px">样本 {{ progressText }}</span>
      <button v-if="loading" class="btn" title="停止后续请求，已采样本保留" @click="emit('abort')">中断</button>
      <button v-else-if="!folded" class="btn" :disabled="!canSurvey" :title="surveyTip" @click="emit('survey', false)">
        {{ survey ? '重新调研' : '调研同行' }}<template v-if="!noPool">（≈{{ budget }} 次请求）</template>
      </button>
      <button v-if="foldable" class="btn" title="展开 / 收起正文（星级档、结论、分布表、排班分布、样本公司）"
        @click="emit('update:folded', !folded)">{{ folded ? '展开 ▼' : '收起 ▲' }}</button>
    </div>

    <!-- 正文：可折叠的宿主收起后整块隐藏（v-show，展开不必重建分布表） -->
    <div v-show="!folded" class="bench-body">
      <slot name="toolbar"></slot>

      <!-- 星级档（需求 §13.3）：每档的池子全部来自本地名录（0 请求），先看清再决定调研哪一档 -->
      <div v-if="stars && stars.length" class="bench-cap-row">
        <span class="lbl">公司星级</span>
        <button class="cap-chip" :class="{ on: star === 'all' }"
          title="§12.3 原口径：不看星级，同容量里按周收入取头部" @click="emit('star', 'all')">
          <span><b>不限</b></span>
          <span class="n">池 {{ allPool }}</span>
        </button>
        <button v-for="s in stars" :key="s.rating" class="cap-chip" :class="{ on: star === s.rating }"
          :title="starTitle(s)" @click="emit('star', s.rating)">
          <span><b>{{ s.rating }}</b>★<span v-if="s.rating === myRating" class="chip mid" style="font-size:9px;margin-left:4px">我司</span></span>
          <span class="n">池 {{ s.pool }}</span>
        </button>
        <span class="dim" style="font-size:11px">同星池不足 5 家时自动放宽到相邻 1 星</span>
      </div>

      <div v-if="error" class="banner warn">{{ error }}</div>

      <!-- 结论条：只让人读「N 处差异」 -->
      <div v-if="survey && rows.length" class="bench-verdict" :class="diffCount ? 'warn' : 'ok'">
        <div style="min-width:0;flex:1 1 320px">
          <div class="bench-big">
            共识编制 · {{ total }} 人
            <span class="chip est" :title="survey.confidence.reason">共识度 {{ survey.confidence.label }}</span>
            <span v-if="survey.scope?.widened" class="chip mid"
              :title="`同星合格池只有 ${survey.scope.sameStar} 家（不足 5 家），已放宽到相邻 1 星：同星的先按周收入取，不够再用相邻星补`">放宽到相邻 1 星</span>
            <span v-if="stale" class="chip mid" title="基准数据不是本 UTC 周的，建议重新调研">跨周</span>
          </div>
          <div class="bench-comp">{{ composition }}</div>
          <div class="bench-meta">
            {{ typeName }} · 容量 {{ capacity }} · {{ scopeLabel }} · 同容量 {{ survey.cohortSize }} 家 → 合格 {{ survey.pool }} 家（满编 + 正收入<template v-if="survey.scope?.excludeId != null">，不含我司</template>）
            · 池内取周收入 Top {{ Math.min(sampleTarget, survey.pool) }}（覆盖 {{ coverageText }}）
            <template v-if="survey.zeroIncome || survey.unfilled"> · 未入池 {{ survey.zeroIncome }} 家 0 收入、{{ survey.unfilled }} 家未满编</template>
            <template v-if="survey.failed"> · {{ survey.failed }} 家拉取失败已跳过</template>
            <template v-if="survey.asOf"> · 基准 {{ asOfText }}</template>
          </div>
        </div>
        <div style="text-align:right;min-width:0">
          <template v-if="current">
            <div class="bench-delta" :class="diffCount ? 'c-yellow' : 'c-green'">{{ diffCount ? diffCount + ' 处差异' : '0 处差异' }}</div>
            <div class="dim" style="font-size:11px;margin-top:2px;white-space:normal;max-width:320px;margin-left:auto">
              {{ diffCount ? changedText : '你的编制与头部共识一致，不用动' }}
            </div>
          </template>
          <div v-else class="bench-meta" style="max-width:240px;margin-left:auto">
            该档没有我司编制可比（不是本行业，或不是你司的容量档）
          </div>
          <div style="display:flex;gap:6px;justify-content:flex-end;margin-top:8px;flex-wrap:wrap">
            <button class="btn" @click="emit('update:open', !open)">{{ open ? '收起样本' : '看样本' }}</button>
            <button v-if="showApply" class="btn btn-pri" :disabled="!diffCount || !canApply" @click="emit('apply')"
              :title="canApply ? '写入本机编制目标（不会操作游戏）' : applyTip">{{ applyLabel }}</button>
          </div>
        </div>
      </div>

      <div v-else class="dim" style="font-size:12px;padding:6px 2px">
        <template v-if="loading">{{ busyHint }}</template>
        <template v-else-if="noPool">{{ noPoolText }}</template>
        <template v-else-if="!canSurvey">{{ blockedHint }}</template>
        <template v-else-if="survey && survey.needSync">{{ needSyncHint }}</template>
        <template v-else-if="survey && !survey.sample.length">{{ emptyHint }}</template>
        <template v-else>{{ idleHint }}</template>
      </div>

      <!-- 分布表（桌面 6 列 / 无我司时 4 列） -->
      <div v-if="rows.length" class="tbl-wrap bench-tbl">
        <table class="emp bench-emp" style="width:100%">
          <thead>
            <tr>
              <th class="al-l" style="width:180px">岗位</th>
              <th class="al-r" style="width:74px">头部中位</th>
              <th class="al-l" style="width:86px">共识度</th>
              <th class="al-l" style="width:132px">{{ sampleTarget }} 家分布</th>
              <template v-if="current">
                <th class="al-r" style="width:60px">我司</th>
                <th class="al-r" style="width:60px">Δ</th>
              </template>
              <th class="sp"></th>
            </tr>
          </thead>
          <tbody>
            <tr v-for="r in rows" :key="r.name" :class="r.delta ? 'short' : ''">
              <td :title="r.note">{{ r.name }}</td>
              <td class="num"><b>{{ fmtMedian(r.median) }}</b></td>
              <td><span class="chip" :class="r.cls">{{ r.agree }}/{{ r.n }}</span></td>
              <td>
                <span class="bench-dots">
                  <i v-for="(v, i) in r.vals" :key="i" :class="v === r.medKey ? 'on' : 'off'"
                    :title="'样本 #' + (i + 1) + ' · ' + v + ' 人'"></i>
                </span>
              </td>
              <template v-if="current">
                <td class="num">{{ r.current }}</td>
                <td class="num" :class="r.delta > 0 ? 'c-green' : r.delta < 0 ? 'c-yellow' : 'dim'">
                  {{ r.delta > 0 ? '+' + r.delta : r.delta || 0 }}
                </td>
              </template>
              <td class="sp"></td>
            </tr>
          </tbody>
        </table>
      </div>

      <!-- 移动端两行式 -->
      <div v-if="rows.length" class="bench-rows">
        <div v-for="r in rows" :key="r.name" class="bench-row">
          <div class="bench-line">
            <span>{{ r.name }}</span>
            <span class="dim">中位 <b style="color:#fff">{{ fmtMedian(r.median) }}</b></span>
          </div>
          <div class="bench-line" style="margin-top:4px">
            <span class="bench-dots">
              <i v-for="(v, i) in r.vals" :key="i" :class="v === r.medKey ? 'on' : 'off'"></i>
            </span>
            <span>
              <span class="chip" :class="r.cls">{{ r.agree }}/{{ r.n }}</span>
              <template v-if="current">
                <span class="dim" style="margin-left:6px">我司 {{ r.current }}</span>
                <b :class="r.delta > 0 ? 'c-green' : r.delta < 0 ? 'c-yellow' : 'dim'" style="margin-left:6px">
                  {{ r.delta > 0 ? '+' + r.delta : r.delta || 'Δ0' }}
                </b>
              </template>
            </span>
          </div>
        </div>
      </div>

      <!-- 排班分布（需求 §13.7）：由宿主放进 SeatingBlock——两处宿主的 store 动作不同，卡本身只管排版位置 -->
      <slot name="seating"></slot>

      <!-- 证据区：样本公司 -->
      <div v-if="open && survey && survey.sample.length" style="margin-top:10px">
        <div class="dim" style="font-size:11px;margin-bottom:6px">
          样本公司（按周收入降序）· 只收满编（hired = capacity）的公司
        </div>
        <div class="tbl-wrap">
          <table class="emp bench-ev" style="width:100%">
            <thead>
              <tr>
                <th style="width:170px">公司</th>
                <th style="width:48px">星级</th>
                <th style="width:76px">周收入</th>
                <th style="width:64px">满编</th>
                <th v-if="seated" style="width:76px" title="这家公司有属性总量数据的座位，其总量中位数">总量中位</th>
                <th class="wrap">构成</th>
              </tr>
            </thead>
            <!-- 调研过排班的公司多跟一行副行（ colspan 通栏 ）：强的人（司内前 1/3）坐在哪些岗位 -->
            <tbody>
              <template v-for="s in survey.sample" :key="s.id">
                <tr :class="{ main: seated && seatOf(s.id) }">
                  <td>
                    <a class="user-link" href="#" :title="`查看 ${s.name} 的公司详情`" @click.prevent="openCompany(s.id)">{{ s.name }}</a>
                    <a class="dim" :href="companyUrl(s.id)" target="_blank" rel="noopener" title="在 Torn 打开" style="margin-left:4px;text-decoration:none">↗</a>
                  </td>
                  <td>{{ s.rating }}★</td>
                  <td class="num">{{ fmtShort(s.incomeWeekly) }}</td>
                  <td class="num">{{ s.hired }}/{{ s.capacity }}</td>
                  <td v-if="seated" class="num">{{ medianText(s.id) }}</td>
                  <td class="dim wrap" style="font-size:11px">{{ sampleComp(s.positions) }}</td>
                </tr>
                <tr v-if="seated && seatOf(s.id)" class="sub">
                  <td class="dim wrap bench-strong" colspan="6">
                    <span class="seat-key hi"></span>强的人坐在：{{ strongText(s.id) }}
                  </td>
                </tr>
              </template>
            </tbody>
          </table>
        </div>
      </div>

      <div v-if="survey && rows.length" class="bench-note dim">
        口径：头部 {{ sampleTarget }} 家逐岗中位 → 最大余数法填满容量（Σ = {{ capacity }}）；中位 ≥1 的岗位保底 1。
        岗位不带任何特权，名额只按头部共识分。他司员工只读得到属性总量，<b>这张表只看「几个座」，谁强谁弱坐在哪见下方排班分布</b>——这是基准，不是因果。
      </div>
    </div>
  </div>
</template>

<script setup lang="ts">
// 岗位分布基准卡（需求 §12.7 结论条 → 分布表 → 证据区；§13.7 排班分布经插槽挂入）：纯渲染，数据与动作由宿主传入。
// 两处宿主共用同一张卡：员工页（隐含档 = 我司容量）与行业详情（显式选容量档，§12.10）——
// 口径只有一份，避免两处长得不一样。
// 整卡折叠（foldable / folded）只有员工页开：那边顶部卡片多，默认收起到只剩标题行，把高度让给主表。
import { computed } from 'vue';
import { useRouter } from 'vue-router';
import {
  BENCH_MIN_SAMPLE, BENCH_SAMPLE, cohortScopeLabel, diffTargets, sampleMedianTotal, strongSeatsOf,
  type CohortScope, type StarPool,
} from '../../lib/employees';
import type { SeatingSample } from '../../lib/employees';
import type { StaffingSurvey } from '../../lib/app/staffing';
import type { SeatingSurvey } from '../../lib/app/peerSeating';
import { fmtPct, fmtShort, fmtInt, fmtClockAuto } from '../../lib/utils/format';

const props = withDefaults(defineProps<{
  survey: StaffingSurvey | null;
  loading: { done: number; total: number } | null;
  error: string | null;
  open: boolean;
  capacity: number;
  typeName: string;
  /** 我司该档编制目标；null → 隐藏「我司 / Δ」两列（该档无可比数据） */
  current: Record<string, number> | null;
  canSurvey: boolean;
  surveyTip: string;
  /** 岗位释义（悬停标题） */
  notes?: Record<string, string>;
  cardClass?: string;
  /** 本次预计请求数（= min(Top N, 合格池)）；缺省 = 固定样本量 */
  budget?: number;
  /** 星级档（需求 §13.3）：每档合格池家数（0 请求）；省略 / 空 = 不显示星级行 */
  stars?: StarPool[];
  /** 当前选中的星级档：数字 = 该星级；'all' = 不限星级 */
  star?: number | 'all';
  /** 当前星级口径（池 0 时卡片要说明为什么调研不了）；null = 口径还没算出来 */
  scope?: CohortScope | null;
  /** 我司星级（星级行上打「我司」标） */
  myRating?: number | null;
  /** 同行排班调研结果（§13.7 证据区新列：总量中位、强的人坐在）；没有 = 不出这两列 */
  seating?: SeatingSurvey | null;
  /** 当前口径的合格池为 0 时的说明；省略 = 通用文案 */
  noPoolHint?: string;
  busyHint?: string;
  idleHint?: string;
  needSyncHint?: string;
  emptyHint?: string;
  blockedHint?: string;
  showApply?: boolean;
  canApply?: boolean;
  applyTip?: string;
  applyLabel?: string;
  /** 整卡可折叠：true 时正文可以收起到只剩标题行（员工页，给主表让高度）；不传 = 正文常开（行业详情页，排版不变） */
  foldable?: boolean;
  /** 收起态，只在 foldable 时生效；缺省收起 */
  folded?: boolean;
}>(), {
  cardClass: 'card',
  budget: BENCH_SAMPLE,
  star: 'all',
  scope: null,
  myRating: null,
  seating: null,
  busyHint: '正在拉取同容量头部公司的岗位构成（串行限速）…',
  idleHint: `尚未调研该容量档。点右上「调研同行」拉取同容量周收入 Top ${BENCH_SAMPLE} 家的岗位构成。`,
  needSyncHint: '本行业名录尚未同步：先到「行业分析」同步该行业，再回来调研。',
  emptyHint: '该容量档暂无其他公司可取样本（可能只有你自己）。',
  blockedHint: '需要 Director 的 Full Access key（读公司容量与类型）才能调研同行。',
  showApply: true,
  canApply: true,
  applyTip: '写入本机编制目标（不会操作游戏）',
  applyLabel: '写入编制目标',
  foldable: false,
  folded: true,
});

const emit = defineEmits<{
  survey: [force: boolean];
  abort: [];
  apply: [];
  'update:open': [v: boolean];
  'update:folded': [v: boolean];
  star: [v: number | 'all'];
}>();

interface BenchRow {
  name: string;
  median: number;
  medKey: number;
  agree: number;
  n: number;
  vals: number[];
  current: number;
  delta: number;
  order: number;
  note: string;
  cls: string;
}

const sampleTarget = BENCH_SAMPLE;
const progressText = computed(() => (props.loading ? `${props.loading.done}/${props.loading.total}` : ''));
/** 实际收起：不可折叠的宿主（行业详情页）永远是展开的 */
const folded = computed(() => props.foldable && props.folded);

// ── 星级档（需求 §13.3） ──
const allPool = computed(() => (props.stars ?? []).reduce((s, x) => s + x.pool, 0));
/** 标题里的星级口径后缀；不限星级时为空（保持 §12.3 的原标题） */
const starSuffix = computed(() => (props.star === 'all' ? '' : ` + ${cohortScopeLabel(props.scope ?? { rating: props.star })}`));
const scopeLabel = computed(() => (props.survey?.scope ? cohortScopeLabel(props.survey.scope) : cohortScopeLabel({ rating: props.star === 'all' ? null : props.star })));
/** 口径已算出来且池为 0：说明为什么调研不了 */
const noPool = computed(() => !!props.scope && props.scope.pool === 0);
const noPoolText = computed(() => props.noPoolHint
  ?? `「${props.scope ? cohortScopeLabel(props.scope) : ''}」里没有「满编 + 正收入」的其他公司：换一个星级档，或选「不限」。`);
const starTitle = (s: StarPool): string => {
  const parts = [`只看 ${s.rating}★：同容量 + 满编 + 正收入的 ${s.pool} 家，按周收入取头部`];
  if (s.pool < BENCH_MIN_SAMPLE) parts.push(`不足 ${BENCH_MIN_SAMPLE} 家，调研时会自动放宽到相邻 1 星`);
  return parts.join('；');
};

const rows = computed(() => {
  const survey = props.survey;
  if (!survey) return [];
  const names = survey.stats.map((s) => s.name);
  const diffs = props.current ? new Map(diffTargets(survey.targets, props.current, names).map((d) => [d.name, d])) : null;
  const out: BenchRow[] = [];
  survey.stats.forEach((s, i) => {
    if (!s.n) return;
    const d = diffs?.get(s.name);
    const ratio = s.agree / Math.max(1, s.n);
    out.push({
      name: s.name,
      median: s.median,
      medKey: Math.round(s.median),
      agree: s.agree,
      n: s.n,
      vals: s.vals,
      current: d ? d.current : 0,
      delta: d ? d.delta : 0,
      order: i,
      note: props.notes?.[s.name] ?? '',
      cls: ratio >= 0.8 ? 'hi' : ratio >= 0.5 ? 'mid' : 'lo',
    });
  });
  return out.sort((x, y) => (y.median - x.median) || (x.order - y.order));
});

const total = computed(() => Object.values(props.survey?.targets ?? {}).reduce((s, v) => s + (Number(v) || 0), 0));
const diffCount = computed(() => rows.value.filter((r) => r.delta !== 0).length);
/** 收起态标题行的一句话状态：正文里的结论条要展开才看得到，这里只报「有没有结果、与我司差几处」 */
const foldStatus = computed(() => {
  if (props.loading) return '';                         // 进度与「中断」已在标题行
  if (props.error) return '调研未成功';                   // 原因在正文里的横幅
  if (!rows.value.length) return props.survey ? '暂无样本' : '尚未调研';
  return `共识编制 ${total.value} 人${props.current ? ` · ${diffCount.value} 处差异` : ''}`;
});
/** 与结论条同一套语义色：有差异 / 调研出错 = 黄，与我司一致 = 绿；没有可比结果时是灰字 */
const foldStatusCls = computed(() => {
  if (props.error) return 'c-yellow';
  if (!rows.value.length || !props.current) return 'dim';
  return diffCount.value ? 'c-yellow' : 'c-green';
});
const coverageText = computed(() => {
  const n = props.survey?.sample.length ?? 0;
  const pool = props.survey?.pool ?? 0;
  return pool ? fmtPct(n / pool) : '—';
});
const composition = computed(() => rows.value.map((r) => `${r.name} ${r.median}`).join(' · '));
const changedText = computed(() => {
  const parts = rows.value.filter((r) => r.delta !== 0).map((r) => `${r.name} ${r.delta > 0 ? '+' : ''}${r.delta}`);
  return `${parts.join(' · ')} · 合计 ${total.value}`;
});
const asOfText = computed(() => {
  const ts = props.survey?.asOf ?? 0;
  if (!ts) return '';
  return fmtClockAuto(ts);   // 统一展示时区（此前手写 getUTC* = UTC）
});
const stale = computed(() => {
  const ts = props.survey?.asOf ?? 0;
  if (!ts) return false;
  const week = (t: number) => {
    const d = new Date(t);
    const day = (d.getUTCDay() + 6) % 7;
    return Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate() - day);
  };
  return week(ts) < week(Date.now());
});

const fmtMedian = (v: number): string => (Number.isInteger(v) ? fmtInt(v) : String(v));
const router = useRouter();
/** P0 入口（需求 §5）：样本公司名改站内跳转；返回后基准卡星级档 / 样本展开状态由宿主保活 */
const openCompany = (id: number): void => { void router.push(`/company/${id}`); };
const companyUrl = (id: number): string => `https://www.torn.com/joblist.php#/p=corpinfo&ID=${id}`;
const sampleComp = (positions: Record<string, number>): string =>
  Object.entries(positions).sort((x, y) => y[1] - x[1] || x[0].localeCompare(y[0])).map(([n, v]) => `${n} ${v}`).join(' · ');

// ── 证据区的排班两列（§13.7）：只有调研过排班的公司才有值，其余写「—」 ──
const seatOf = (companyId: number): SeatingSample | undefined => props.seating?.sample.find((x) => x.id === companyId);
const seated = computed(() => (props.seating?.companies ?? 0) > 0);
const medianText = (companyId: number): string => {
  const s = seatOf(companyId);
  return s ? fmtShort(sampleMedianTotal(s)) : '—';
};
/** 这家公司的强的人（司内前 1/3）坐在哪些岗位：岗位 ×人数 */
const strongText = (companyId: number): string => {
  const s = seatOf(companyId);
  if (!s) return '—';
  return Object.entries(strongSeatsOf(s))
    .sort((x, y) => y[1] - x[1] || x[0].localeCompare(y[0]))
    .map(([n, v]) => (v > 1 ? `${n} ×${v}` : n)).join(' · ') || '—';
};
</script>
