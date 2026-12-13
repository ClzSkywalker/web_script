<template>
  <div class="ind-card">
    <h4>
      岗位构成
      <span class="chip est" :title="typeName">{{ typeCN || typeName || `行业 ${typeId || '—'}` }} · {{ rating }}★ · {{ hired }}/{{ capacity }}</span>
      <span class="dim" style="font-weight:400;font-size:11px">来源：/company/{id}/employees（名单长度校准 hired）</span>
    </h4>
    <div class="cd-comp-grid">
      <div>
        <div class="cd-comp-t">人数构成（占比按在职数）</div>
        <div v-if="!names.length" class="dim" style="font-size:12px;padding:6px 2px">尚无名单数据；点右上「刷新资料」拉取一次。</div>
        <div v-for="p in names" :key="p" class="cd-crow">
          <span class="cn" :title="notes[p] || p">{{ p }}</span>
          <span class="cbar"><i :style="{ width: `${max ? Math.round((counts[p] || 0) / max * 100) : 0}%` }"></i></span>
          <span class="n">{{ counts[p] || 0 }}</span>
          <span class="pct">{{ hired ? Math.round((counts[p] || 0) / hired * 100) : 0 }}%</span>
        </div>
      </div>
      <div>
        <!-- 与我司编制差异只对同行业有意义（§4.3.2）：异业连目标都不取，不拿别行业预设冒充对比 -->
        <template v-if="sameType && targets">
          <div class="cd-comp-t" style="display:flex;gap:8px;align-items:center;flex-wrap:wrap">
            {{ isMine ? '与我司编制目标对比' : '与我司编制差异' }}
            <span :class="diffCount ? 'c-yellow' : 'c-green'">{{ diffCount ? `${diffCount} 处差异` : '0 处差异 · 与目标一致' }}</span>
            <span v-if="!isMine" class="dim" style="margin-left:auto">Δ = 我司目标 − 他司人数</span>
          </div>
          <table class="cd-dt">
            <thead>
              <tr>
                <th>岗位</th>
                <th>{{ isMine ? '我司现员' : '他司' }}</th>
                <th>我司目标</th>
                <th title="正（绿）= 目标比现员多；负（黄）= 现员超配。与基准卡 diffTargets 同公式同色系">Δ</th>
              </tr>
            </thead>
            <tbody>
              <tr v-for="d in diffs" :key="d.name">
                <td :title="d.note">{{ d.name }}</td>
                <td>{{ d.other }}</td>
                <td>{{ d.target }}</td>
                <td :class="d.delta > 0 ? 'c-green' : d.delta < 0 ? 'c-yellow' : 'dim'">{{ d.delta > 0 ? `+${d.delta}` : d.delta }}</td>
              </tr>
            </tbody>
          </table>
        </template>
        <div v-else-if="!sameType" class="dim" style="font-size:12px;padding:6px 2px">
          非我司行业（{{ typeName || `行业 ${typeId || '—'}` }}）：不做编制差异对比，编制目标只在同一行业内才有意义。
        </div>
        <div v-else class="dim" style="font-size:12px;padding:6px 2px">该容量档没有可比的编制目标（本地尚未设置 / 未同步名录）。</div>

        <!-- 头部共识按本行业 + 容量档算，与是否同我司行业无关，0 请求 -->
        <div v-if="consensus" class="ind-note" style="margin-top:8px">
          头部共识编制（容量 {{ capacity }} · 共识度 {{ consensus.confidence }}）：{{ consensusText }} —— 来自岗位分布基准（复用，0 请求）
        </div>
        <div v-else-if="isMine && sameType && targets" class="ind-note">本页只读：改目标 / 调岗 → 员工管理（这里不做操作入口）。</div>
      </div>
    </div>
  </div>
</template>

<script setup lang="ts">
import { computed } from 'vue';
import { detailDiff } from '../../lib/app/companyDetail';

const props = defineProps<{
  counts: Record<string, number>;
  hired: number;
  capacity: number;
  typeId: number;
  typeName: string;
  typeCN: string;
  rating: number;
  isMine: boolean;
  /** 同我司行业才显示编制差异 */
  sameType: boolean;
  targets: Record<string, number> | null;
  consensus: { targets: Record<string, number>; confidence: string; asOf: number } | null;
  notes: Record<string, string>;
}>();

const names = computed(() => Object.keys({ ...props.counts, ...(props.targets ?? {}), ...(props.consensus?.targets ?? {}) })
  .sort((a, b) => (props.counts[b] || 0) - (props.counts[a] || 0) || a.localeCompare(b)));
const max = computed(() => Math.max(0, ...names.value.map((p) => props.counts[p] || 0)));
const diffs = computed(() => detailDiff(props.counts, props.targets, names.value, props.notes));
const diffCount = computed(() => diffs.value.filter((d) => d.delta !== 0).length);
const consensusText = computed(() => Object.entries(props.consensus?.targets ?? {})
  .map(([n, v]) => `${n} ${v}`).join(' · '));
</script>
