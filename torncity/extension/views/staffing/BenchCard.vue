<template>
  <div :class="cardClass">
    <div class="panel-title">
      <span>岗位分布基准</span>
      <span class="dim" style="font-weight:400;font-size:11px">同行业 + 同容量 · 周收入 Top {{ sampleTarget }} 家的岗位构成</span>
      <span style="flex:1"></span>
      <span v-if="loading" class="dim" style="font-size:11px">样本 {{ progressText }}</span>
      <button v-if="loading" class="btn" title="停止后续请求，已采样本保留" @click="emit('abort')">中断</button>
      <button v-else class="btn" :disabled="!canSurvey" :title="surveyTip" @click="emit('survey', false)">
        {{ survey ? '重新调研' : '调研同行' }}（≈{{ budget }} 次请求）
      </button>
    </div>

    <slot name="toolbar"></slot>

    <div v-if="error" class="banner warn">{{ error }}</div>

    <!-- 结论条：只让人读「N 处差异」 -->
    <div v-if="survey && rows.length" class="bench-verdict" :class="diffCount ? 'warn' : 'ok'">
      <div style="min-width:0;flex:1 1 320px">
        <div class="bench-big">
          共识编制 · {{ total }} 人
          <span class="chip est" :title="survey.confidence.reason">共识度 {{ survey.confidence.label }}</span>
          <span v-if="stale" class="chip mid" title="基准数据不是本 UTC 周的，建议重新调研">跨周</span>
        </div>
        <div class="bench-comp">{{ composition }}</div>
        <div class="bench-meta">
          {{ typeName }} · 容量 {{ capacity }} · 同容量 {{ survey.cohortSize }} 家 → 合格 {{ survey.pool }} 家（满编 + 正收入）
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

    <!-- 证据区：样本公司 -->
    <div v-if="open && survey && survey.sample.length" style="margin-top:10px">
      <div class="dim" style="font-size:11px;margin-bottom:6px">
        样本公司（按周收入降序）· 只收满编（hired = capacity）的公司
      </div>
      <div class="tbl-wrap">
        <table class="emp" style="width:100%">
          <thead>
            <tr>
              <th style="width:200px">公司</th>
              <th style="width:56px">星级</th>
              <th style="width:88px">周收入</th>
              <th style="width:86px">满编</th>
              <th>构成</th>
            </tr>
          </thead>
          <tbody>
            <tr v-for="s in survey.sample" :key="s.id">
              <td>
                <a class="user-link" :href="companyUrl(s.id)" target="_blank" rel="noopener">{{ s.name }}</a>
              </td>
              <td>{{ s.rating }}★</td>
              <td class="num">{{ fmtShort(s.incomeWeekly) }}</td>
              <td class="num">{{ s.hired }}/{{ s.capacity }}</td>
              <td class="dim" style="font-size:11px">{{ sampleComp(s.positions) }}</td>
            </tr>
          </tbody>
        </table>
      </div>
    </div>

    <div v-if="survey && rows.length" class="bench-note dim">
      口径：头部 {{ sampleTarget }} 家逐岗中位 → 最大余数法填满容量（Σ = {{ capacity }}）；中位 ≥1 的岗位保底 1。
      岗位不带任何特权，名额只按头部共识分。他司员工属性不可得，<b>无法区分「编制好」与「员工素质高」</b>——这是基准，不是因果。
    </div>
  </div>
</template>

<script setup lang="ts">
// 岗位分布基准卡（需求 §12.7 结论条 → 分布表 → 证据区）：纯渲染，数据与动作由宿主传入。
// 两处宿主共用同一张卡：员工页（隐含档 = 我司容量）与行业详情（显式选容量档，§12.10）——
// 口径只有一份，避免两处长得不一样。
import { computed } from 'vue';
import { BENCH_SAMPLE, diffTargets } from '../../lib/employees';
import type { StaffingSurvey } from '../../lib/app/staffing';
import { fmtPct, fmtShort, fmtInt } from '../../lib/utils/format';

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
  busyHint?: string;
  idleHint?: string;
  needSyncHint?: string;
  emptyHint?: string;
  blockedHint?: string;
  showApply?: boolean;
  canApply?: boolean;
  applyTip?: string;
  applyLabel?: string;
}>(), {
  cardClass: 'card',
  budget: BENCH_SAMPLE,
  busyHint: '正在拉取同容量头部公司的岗位构成（1000ms 串行）…',
  idleHint: `尚未调研该容量档。点右上「调研同行」拉取同容量周收入 Top ${BENCH_SAMPLE} 家的岗位构成。`,
  needSyncHint: '本行业名录尚未同步：先到「行业分析」同步该行业，再回来调研。',
  emptyHint: '该容量档暂无其他公司可取样本（可能只有你自己）。',
  blockedHint: '需要 Director 的 Full Access key（读公司容量与类型）才能调研同行。',
  showApply: true,
  canApply: true,
  applyTip: '写入本机编制目标（不会操作游戏）',
  applyLabel: '写入编制目标',
});

const emit = defineEmits<{
  survey: [force: boolean];
  abort: [];
  apply: [];
  'update:open': [v: boolean];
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
  const d = new Date(ts);
  const p2 = (n: number) => String(n).padStart(2, '0');
  return `${p2(d.getUTCMonth() + 1)}-${p2(d.getUTCDate())} ${p2(d.getUTCHours())}:${p2(d.getUTCMinutes())}`;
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
const companyUrl = (id: number): string => `https://www.torn.com/joblist.php#/p=corpinfo&ID=${id}`;
const sampleComp = (positions: Record<string, number>): string =>
  Object.entries(positions).sort((x, y) => y[1] - x[1] || x[0].localeCompare(y[0])).map(([n, v]) => `${n} ${v}`).join(' · ');
</script>
