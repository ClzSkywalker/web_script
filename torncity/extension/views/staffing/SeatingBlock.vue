<template>
  <!-- data-state：idle 还没调研 / loading 进行中 / partial 有结果但没采完 / done 采完（实机核对的选择器钩子） -->
  <div class="seat-block" :data-state="loading ? 'loading' : !done ? 'idle' : truncated ? 'partial' : 'done'">
    <div class="seat-head">
      <span class="seat-title">排班分布 · 强的人坐哪、弱的人坐哪</span>
      <span class="dim" style="font-size:11px">他司只读得到属性总量，按各公司内排名论强弱</span>
      <span style="flex:1"></span>
      <template v-if="loading">
        <span class="dim" style="font-size:11px">已发请求 {{ loading.done }}/{{ loading.total }}</span>
        <button class="btn" title="停止后续请求，已采到的保留；下次只补没采的" @click="emit('abort')">中断</button>
      </template>
      <button v-else class="btn" :disabled="!canSurvey" :title="surveyTip" @click="emit('survey', false)">
        {{ done && truncated ? '继续调研排班' : done ? '重新调研排班' : '调研排班' }}<template v-if="pool == null || pool > 0">（≈{{ budget }} 次请求）</template>
      </button>
    </div>

    <div v-if="error" class="banner warn">{{ error }}</div>

    <!-- 还没调研 / 这轮什么都没读到 -->
    <div v-if="!done && !loading" class="dim seat-idle">
      <template v-if="seating && seating.truncated">
        没读到属性总量：{{ seating.stopReason }}。这轮只花了 {{ seating.requests }} 次请求就停了，没有空转。
      </template>
      <template v-else>
        还没调研排班。点右上「调研排班」：对同一批公司<b>逐人取属性总量</b>（每人 1 次请求），看每个岗位的座位里强的人占多少、弱的人占多少。7 天内不用重取，中断后接着补。
      </template>
    </div>
    <div v-else-if="!done" class="dim seat-idle">正在逐人取属性总量（串行限速，约 2 分钟）…</div>

    <template v-else>
      <div v-if="truncated" class="banner warn" style="margin-bottom:6px">
        没采完：{{ seating?.stopReason }}。已采的 {{ companies }} 家照常出结果；点「继续调研排班」只补没采的。
      </div>

      <!-- 结论条：只让人读「强的人放哪、弱的人在哪」 -->
      <div class="seat-verdict" :class="priority.length ? 'ok' : ''">
        <div class="bench-big">
          强的人优先放在
          <span :class="priority.length ? 'c-green' : 'dim'">{{ strongAt }}</span>
        </div>
        <div class="bench-comp">弱的人集中在 <span :class="weakList.length ? 'c-yellow' : 'dim'">{{ weakAt }}</span></div>
        <div class="bench-meta">
          样本 {{ seating?.sample.length }} 家（{{ companies }} 家有数据）· {{ seatsKnown }} 个座位
          · 强 = 各公司内属性总量前 1/3，弱 = 后 1/3（随机排的强人率是 {{ fmtPct(baseRate) }}）
          · 客户/日 <template v-if="customers"> {{ customers }}</template><template v-else>—</template>
          <template v-if="seating?.failed"> · {{ seating.failed }} 人没取到，不进比率</template>
          <template v-if="seating?.skipped"> · {{ seating.skipped }} 家名单拉取失败</template>
        </div>
        <div class="seat-lv-row">
          <span class="dim">优先岗判定</span>
          <button v-for="(lv, k) in LEVELS" :key="k" class="seat-lv" :class="{ on: level === k }" :title="lv.tip" @click="emit('level', k)">
            {{ lv.label }}
          </button>
          <span class="dim" style="font-size:11px">强人率高出随机多少才算 ★；只重算，不发请求</span>
        </div>
      </div>

      <!-- 分布表（桌面 7 列 / 无我司时 5 列） -->
      <div class="tbl-wrap seat-tbl">
        <table class="emp bench-emp" style="width:100%">
          <thead>
            <tr>
              <th class="al-c" style="width:24px" title="★ = 优先岗：同行的这个座位明显更常由强的人坐">★</th>
              <th class="al-l" style="width:150px">岗位</th>
              <th class="al-l">强 / 中 / 弱 · {{ seating?.sample.length }} 家合计</th>
              <th class="al-r" style="width:84px" title="该岗位的座位里，强的人坐的比例。随机排班的期望是 33%">强人率</th>
              <th class="al-r" style="width:92px" title="属性总量低于岗位两项要求之和 → 分项再怎么分也到不了 100%（必然不达标）">必然不足</th>
              <template v-if="mine">
                <th class="al-r" style="width:76px" title="我司这个岗位的座位里，强的人（我司内属性总量前 1/3）坐的比例">我司 强</th>
                <th class="al-r" style="width:84px" title="我司这个岗位属性拟合 ≥100% 的人数 / 在职人数（我司有三项分项，算得出精确拟合）">我司 达标</th>
              </template>
            </tr>
          </thead>
          <tbody>
            <tr v-for="r in rows" :key="r.name">
              <td class="al-c"><span v-if="r.star" class="c-green" title="优先岗：分配时先让这个座位坐到达标的人">★</span></td>
              <td :title="r.note">{{ r.name }}</td>
              <td>
                <div class="seat-cell">
                  <span class="seat-bar" :title="`强 ${r.high} · 中 ${r.mid} · 弱 ${r.low}（共 ${r.seats} 个座位）`">
                    <i class="hi" :style="{ width: pct(r.high, r.seats) }"></i><i class="md" :style="{ width: pct(r.mid, r.seats) }"></i><i class="lo" :style="{ width: pct(r.low, r.seats) }"></i>
                  </span>
                  <span class="dim seat-n">强 {{ r.high }} · 中 {{ r.mid }} · 弱 {{ r.low }}</span>
                </div>
              </td>
              <td class="num" :class="r.star ? 'c-green' : ''" :title="`强人率 ${r.high}/${r.seats}；本行判定线 ${fmtPct(r.cut)}（座位越少线越高）`">
                <b>{{ fmtPct(r.highRate) }}</b><span class="dim"> {{ r.high }}/{{ r.seats }}</span>
              </td>
              <td class="num" :title="r.shortRate == null ? '岗位不在岗位表里，没有要求可比' : `${r.short}/${r.seats} 个座位的属性总量低于岗位两项要求之和`">
                <span v-if="r.shortRate == null">—</span>
                <span v-else :class="r.shortRate >= 0.5 ? 'c-yellow' : 'dim'">{{ r.short }}/{{ r.seats }}</span>
              </td>
              <template v-if="mine">
                <td class="num" :title="r.mine ? `我司强的人 ${r.mine.high}/${r.mine.known}（我司内属性总量前 1/3）` : '我司没有这个岗位的人'">
                  <span v-if="!r.mine">—</span>
                  <span v-else :class="r.mine.known && r.mine.high / r.mine.known < (r.highRate ?? 0) - 0.2 ? 'c-yellow' : ''">{{ r.mine.high }}/{{ r.mine.known }}</span>
                </td>
                <td class="num" :title="r.mine ? `我司属性拟合 ≥100% 的 ${r.mine.ok}/${r.mine.seats}` : '我司没有这个岗位的人'">
                  <span v-if="!r.mine">—</span>
                  <span v-else :class="r.mine.ok >= r.mine.seats ? 'c-green' : r.mine.ok === 0 ? 'c-red' : 'c-yellow'">{{ r.mine.ok }}/{{ r.mine.seats }}</span>
                </td>
              </template>
            </tr>
          </tbody>
        </table>
        <div class="dim seat-legend">
          <span class="seat-key hi"></span>强 = 各公司内属性总量前 1/3　<span class="seat-key md"></span>中　<span class="seat-key lo"></span>弱 = 后 1/3
          　·　中位总量最低 {{ fmtShort(lowestMedian) }}（{{ lowestName }}）· 最高 {{ fmtShort(topMedian) }}（{{ topName }}）
        </div>
      </div>

      <!-- 移动端：逐岗两行式 -->
      <div class="seat-rows">
        <div v-for="r in rows" :key="r.name" class="seat-row">
          <div class="bench-line">
            <span><span v-if="r.star" class="c-green">★ </span>{{ r.name }}</span>
            <span><b :class="r.star ? 'c-green' : ''">{{ fmtPct(r.highRate) }}</b><span class="dim"> 强人率 · {{ r.high }}/{{ r.seats }}</span></span>
          </div>
          <span class="seat-bar" style="margin:4px 0" :title="`强 ${r.high} · 中 ${r.mid} · 弱 ${r.low}`">
            <i class="hi" :style="{ width: pct(r.high, r.seats) }"></i><i class="md" :style="{ width: pct(r.mid, r.seats) }"></i><i class="lo" :style="{ width: pct(r.low, r.seats) }"></i>
          </span>
          <div class="bench-line" style="font-size:11px">
            <span class="dim">强 {{ r.high }} · 中 {{ r.mid }} · 弱 {{ r.low }}</span>
            <span>
              <span class="dim">必然不足 </span>{{ r.shortRate == null ? '—' : r.short + '/' + r.seats }}
              <template v-if="mine">
                <span class="dim">　我司强 </span>{{ r.mine ? r.mine.high + '/' + r.mine.known : '—' }}
                <span class="dim">　达标 </span>{{ r.mine ? r.mine.ok + '/' + r.mine.seats : '—' }}
              </template>
            </span>
          </div>
        </div>
      </div>

      <div class="bench-note dim">
        口径：他司员工只能读到<b>属性总量</b>（三项之和），读不到分项，所以这里只论司内强弱、不论他司是否达标；
        「必然不足」= 总量低于岗位两项要求之和。<b>同行都这么做 ≠ 这样做收入更高</b>——这是描述，不是因果。
        优先岗（★）会用于分配建议：先让这些岗位坐到达标的人，再让其余座位总效能最大。
      </div>
    </template>
  </div>
</template>

<script setup lang="ts">
// 排班分布（需求 §13.7「基准卡 · 排班表」）：纯渲染，数据与动作由宿主传入。
// 回答的是「同行把强的人放哪、弱的人放哪」：强弱按各公司内属性总量排名（前 / 后 1/3），
// 逐岗给出强 / 中 / 弱人数、强人率、必然不足，以及我司同口径的对比（有我司逐人数据时才出这两列）。
import { computed } from 'vue';
import {
  SEATING_LEVELS, priorityCut, type MySeatStat, type SeatingLevel, type PriorityRow, type SeatStat,
} from '../../lib/employees';
import type { SeatingSurvey } from '../../lib/app/peerSeating';
import { fmtPct, fmtShort } from '../../lib/utils/format';

const props = withDefaults(defineProps<{
  seating: SeatingSurvey | null;
  loading: { done: number; total: number } | null;
  error: string | null;
  /** 我司逐岗（员工页传；行业详情页不传 → 不出「我司」两列） */
  mine?: Record<string, MySeatStat> | null;
  /** 当前口径的合格池家数；null = 口径还没算出来 */
  pool?: number | null;
  canSurvey: boolean;
  surveyTip: string;
  /** 本次预计请求数上限 */
  budget?: number;
  level?: SeatingLevel;
  /** 岗位释义（悬停标题） */
  notes?: Record<string, string>;
}>(), {
  mine: null,
  pool: null,
  budget: 0,
  level: 'standard',
  notes: () => ({}),
});

const emit = defineEmits<{
  survey: [force: boolean];
  abort: [];
  level: [v: SeatingLevel];
}>();

const LEVELS: Record<SeatingLevel, { label: string; tip: string }> = {
  loose: { label: '宽松', tip: '约 80% 把握不是随机排出来的：更容易标出优先岗，但小样本下可能把巧合当规律' },
  standard: { label: '标准', tip: '约 95% 把握不是随机排出来的（默认）。座位越少线越高：5 个座位要 ≥80%，10 个 ≥60%，45 个 ≥47%' },
  strict: { label: '严格', tip: '约 99% 把握不是随机排出来的：只留非常明显的岗位' },
};

interface Row {
  name: string;
  seats: number;
  high: number;
  mid: number;
  low: number;
  highRate: number | null;
  short: number;
  shortRate: number | null;
  cut: number;
  star: boolean;
  note: string;
  mine: MySeatStat | null;
  order: number;
}

/** 有数据可用（至少一家采到了属性总量） */
const done = computed(() => (props.seating?.companies ?? 0) > 0);
const truncated = computed(() => !!props.seating?.truncated);
const companies = computed(() => props.seating?.companies ?? 0);
const seatsKnown = computed(() => (props.seating?.stats ?? []).reduce((s, x) => s + x.seats, 0));
const baseRate = computed(() => props.seating?.baseRate ?? 1 / 3);
const priority = computed<PriorityRow[]>(() => props.seating?.priority ?? []);
const starNames = computed(() => new Set(priority.value.map((p) => p.name)));

const rows = computed<Row[]>(() => {
  const s = props.seating;
  if (!s) return [];
  const out: Row[] = [];
  s.stats.forEach((x: SeatStat, i) => {
    if (!x.seats) return;
    out.push({
      name: x.name, seats: x.seats, high: x.high, mid: x.mid, low: x.low, highRate: x.highRate,
      short: x.short, shortRate: x.shortRate,
      cut: priorityCut(x.seats, s.baseRate, SEATING_LEVELS[s.level] ?? SEATING_LEVELS.standard),
      star: starNames.value.has(x.name),
      note: props.notes?.[x.name] ?? '',
      mine: props.mine?.[x.name] ?? null,
      order: i,
    });
  });
  // 强人率高的在前（= 同行最舍得放强的人的岗位），并列看中位总量
  return out.sort((a, b) => (b.highRate ?? -1) - (a.highRate ?? -1) || (b.seats - a.seats) || a.order - b.order);
});

/** 结论条第一行：强人率最高的几个岗位（★ 的优先） */
const strongAt = computed(() => {
  const top = rows.value.filter((r) => r.highRate != null).slice(0, 4);
  return top.length ? top.map((r) => `${r.star ? '★' : ''}${r.name} ${fmtPct(r.highRate)}`).join(' · ') : '—';
});
/** 结论条第二行：弱的人集中的岗位（弱者率 ≥ 50%） */
const weakList = computed(() => rows.value.filter((r) => (r.seats ? r.low / r.seats : 0) >= 0.5).sort((a, b) => b.low / b.seats - a.low / a.seats));
const weakAt = computed(() => (weakList.value.length
  ? weakList.value.slice(0, 4).map((r) => `${r.name} ${Math.round((r.low / r.seats) * 100)}%`).join(' · ')
  : '没有明显集中在哪个岗位'));

const byMedian = computed(() => {
  const s = props.seating?.stats.filter((x) => x.medianTotal != null) ?? [];
  const sorted = [...s].sort((a, b) => (a.medianTotal ?? 0) - (b.medianTotal ?? 0));
  return { low: sorted[0] ?? null, top: sorted.at(-1) ?? null };
});
const lowestMedian = computed(() => byMedian.value.low?.medianTotal ?? 0);
const lowestName = computed(() => byMedian.value.low?.name ?? '—');
const topMedian = computed(() => byMedian.value.top?.medianTotal ?? 0);
const topName = computed(() => byMedian.value.top?.name ?? '—');

/** 样本公司客户/日区间（并列给出，只做描述） */
const customers = computed(() => {
  const list = (props.seating?.sample ?? []).map((x) => x.customersDaily).filter((n) => n > 0).sort((a, b) => a - b);
  const first = list[0];
  const last = list.at(-1);
  if (first == null || last == null) return '';
  return first !== last ? `${fmtShort(first)} – ${fmtShort(last)}` : fmtShort(first);
});

const pct = (n: number, d: number): string => `${d ? (n / d) * 100 : 0}%`;
</script>
