<template>
  <ShellTable :shell="shell" bare>
    <template v-for="b in buckets" :key="b.star">
      <tr class="clickable" :class="{ mine: myStar === b.star }" @click="toggle(b.star)">
        <td>
          <span class="bar" :style="{ width: `${Math.round(b.share * 40) + 2}px`, opacity: 0.45 + 0.55 * (b.star / 10) }"></span>
          <span style="color:var(--c-yellow);letter-spacing:1px">{{ '★'.repeat(Math.min(b.star, 5)) }}</span>
          {{ b.star }}★
          <span v-if="myStar === b.star" class="chip est">我司</span>
        </td>
        <td class="num">{{ b.count }}</td>
        <td class="num">{{ (b.share * 100).toFixed(1) }}%</td>
        <td class="num dim">{{ b.count ? `${fmtMoney(b.minWeekly)} ~ ${fmtMoney(b.maxWeekly)}` : '—' }}</td>
        <td class="num">{{ b.count ? fmtMoney(b.medianWeekly) : '—' }}</td>
        <td class="num dim">{{ b.count ? `${fmtMoney(b.minDaily)} ~ ${fmtMoney(b.maxDaily)}` : '—' }}</td>
        <td class="num dim">{{ b.count ? `${(b.fill * 100).toFixed(0)}%` : '—' }}</td>
      </tr>
      <tr v-if="expanded === b.star && b.count > 0">
        <td :colspan="COLS.length" style="background:#191d22;padding:6px 10px 10px">
          <div class="dim" style="font-size:11px;margin-bottom:4px">该档前 {{ diveRows.length }} 家（共 {{ b.count }} 家）</div>
          <table class="emp">
            <thead><tr><th>公司</th><th class="num">排名</th><th class="num">周收入</th><th class="num">员工</th><th class="num">招聘</th></tr></thead>
            <tbody>
              <tr v-for="c in diveRows" :key="c.id" :class="{ mine: c.id === myCompanyId }">
                <td>
                  <router-link :to="`/company/${c.id}`" class="user-link" @click.stop>{{ c.name }}</router-link>
                  <span class="dim">#{{ c.id }}</span>
                  <a class="dim" :href="`https://www.torn.com/joblist.php#/p=corpinfo&ID=${c.id}`"
                    target="_blank" rel="noopener" title="在 Torn 打开" style="margin-left:4px;text-decoration:none" @click.stop>↗</a>
                </td>
                <td class="num">#{{ rankOf(c.id) }}</td>
                <td class="num">{{ fmtMoney(c.incomeWeekly) }}</td>
                <td class="num dim">{{ c.hired }}/{{ c.capacity }}</td>
                <td class="num">{{ c.applicationsAllowed ? '招聘中' : '—' }}</td>
              </tr>
            </tbody>
          </table>
        </td>
      </tr>
    </template>
  </ShellTable>
</template>

<script setup lang="ts">
// 星级分布表（静态表：无排序，走公共表格层 tableShell + ShellTable bare）
import { computed, ref } from 'vue';
import ShellTable from '../../components/ShellTable.vue';
import type { TableCol } from '../../lib/ui/tableShell';
import { tableShell } from '../../lib/ui/tableShell';
import { fmtMoney } from '../../lib/utils/format';
import { starOf, type IndustryCompany, type StarBucket } from '../../lib/industry';

const props = defineProps<{
  buckets: StarBucket[];
  companies: IndustryCompany[];
  myCompanyId: number | null;
  myStar: number | null;
}>();

const COLS: TableCol[] = [
  { key: 'star', label: '星级', w: 150, group: 'basic', cls: '' },
  { key: 'count', label: '公司数', w: 88, group: 'eff', cls: 'num' },
  { key: 'share', label: '占比', w: 76, group: 'eff', cls: 'num' },
  { key: 'weekly', label: '周收入区间', w: 232, group: 'act', cls: 'num' },
  { key: 'median', label: '中位', w: 120, group: 'act', cls: 'num' },
  { key: 'daily', label: '日收入区间', w: 226, group: 'act', cls: 'num' },
  { key: 'fill', label: '填充', w: 76, group: 'eff', cls: 'num' },
];
const shell = computed(() => tableShell(COLS, { sortable: false }));

const expanded = ref<number | null>(null);
const ranked = computed(() => [...props.companies].sort((a, b) => (b.incomeWeekly - a.incomeWeekly) || (a.id - b.id)));
const diveRows = computed(() => ranked.value.filter((c) => starOf(c.rating) === expanded.value).slice(0, 10));

function toggle(star: number): void {
  expanded.value = expanded.value === star ? null : star;
}
function rankOf(id: number): number {
  return ranked.value.findIndex((c) => c.id === id) + 1;
}
</script>
