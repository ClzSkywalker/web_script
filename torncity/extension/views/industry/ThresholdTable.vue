<template>
  <div>
    <ShellTable :shell="shell" bare>
      <tr v-for="r in rows" :key="r.fromStar" :class="{ mine: myCompany && myStar === r.fromStar }">
        <td>{{ r.fromStar }}★ → {{ r.toStar }}★</td>
        <td class="num dim">{{ r.quotaTo >= r.quotaFrom ? `#${r.quotaFrom}–#${r.quotaTo}` : '—（该档无公司）' }}</td>
        <td class="num" :class="r.blockers > 0 ? 'down' : 'dim'">{{ r.blockers > 0 ? `${r.blockers} 家` : '0' }}</td>
        <td class="num">{{ r.thresholdRank ?? '—' }}</td>
        <td class="num">{{ r.thresholdWeekly != null ? `≥ ${fmtMoney(r.thresholdWeekly)}` : '—' }}</td>
        <td class="num dim">{{ r.thresholdDaily != null ? `≥ ${fmtMoney(r.thresholdDaily)}` : '—' }}</td>
        <td>
          <span class="chip" :class="r.credibility" :title="r.credibilityReasons.join('；')">
            {{ r.credibility === 'high' ? '高' : r.credibility === 'mid' ? '中' : '低' }}
          </span>
        </td>
        <td v-if="myCompany" class="num">{{ cellFor(r) }}</td>
      </tr>
    </ShellTable>
    <p class="ind-note">
      门槛为按当前行业分布推算的<strong>估算值</strong>，官方未公布星级配额与收入阈值；可信度低的方向请只作量级参考。
    </p>
  </div>
</template>

<script setup lang="ts">
// 门槛反推表（静态表：无排序；「我司」列只在我司存在时出现，故列集为 computed）
import { computed } from 'vue';
import ShellTable from '../../components/ShellTable.vue';
import type { TableCol } from '../../lib/ui/tableShell';
import { tableShell } from '../../lib/ui/tableShell';
import { fmtMoney } from '../../lib/utils/format';
import type { IndustryCompany, ThresholdRow } from '../../lib/industry';

const props = defineProps<{
  rows: ThresholdRow[];
  myCompany: IndustryCompany | null;
  myRank: number | null;
  myStar: number | null;
}>();

const COLS = computed<TableCol[]>(() => [
  { key: 'dir', label: '方向', w: 104, group: 'basic' },
  { key: 'quota', label: '目标名额', w: 104, group: 'eff', cls: 'num' },
  { key: 'blockers', label: '占位者', w: 80, group: 'eff', cls: 'num' },
  { key: 'rank', label: '分界排名', w: 90, group: 'eff', cls: 'num' },
  { key: 'weekly', label: '门槛周收入', w: 152, group: 'act', cls: 'num' },
  { key: 'daily', label: '门槛日收入', w: 150, group: 'act', cls: 'num' },
  { key: 'cred', label: '可信度', w: 78, group: 'eff' },
  ...(props.myCompany ? [{ key: 'mine', label: '我司', w: 118, group: 'ext', cls: 'num' }] : []),
]);
const TIPS: Record<string, string> = {
  quota: '该星级的名额区间（按活跃公司数推算）',
  blockers: '分数更高、卡在你目标档位之上的公司数',
  weekly: '跨档需要的最低周收入（估算）',
  cred: '样本量与分布置信度：高/中/低',
};
const shell = computed(() => tableShell(COLS.value, { sortable: false, tips: TIPS }));

/** 我司列：只在我司下一档（fromStar === 我司星级）给出差额，其余留 — */
function cellFor(r: ThresholdRow): string {
  const me = props.myCompany;
  if (!me || props.myStar !== r.fromStar) return '—';
  if (r.thresholdWeekly == null) return '无法估算';
  const diff = r.thresholdWeekly - me.incomeWeekly;
  if (diff <= 0) return `已超 ${fmtMoney(-diff)}`;
  return `差 ${fmtMoney(diff)}`;
}
</script>
