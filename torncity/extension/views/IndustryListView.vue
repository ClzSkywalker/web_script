<template>
  <div class="page-shell">
    <div class="page-head">
      <div>
        <div class="panel-title" style="font-size:15px">行业分析 · 跨行业对比</div>
        <div class="dim" style="font-size:11.5px">
          官方数据截至 {{ dataAsOf }}（本地） · 39 类 · 当前为周快照口径（官方 weekly 为滚动 7 天）
        </div>
      </div>
      <div class="toolbar" style="margin:0">
        <span v-if="st.bulk" class="dim" style="font-size:11.5px">全量同步 {{ st.bulk.done }}/{{ st.bulk.total }}</span>
        <button v-else-if="st.syncing" class="btn" @click="st.abort()">中断同步</button>
        <button v-if="!confirming" class="btn btn-pri" :disabled="!!st.syncing || st.loading" @click="confirming = true">全量同步</button>
        <button v-else class="btn btn-danger" :disabled="!!st.syncing" @click="runAll">确认同步（约 {{ estimate }} 次请求）</button>
      </div>
    </div>

    <div v-if="st.error" class="banner warn">{{ st.error }}</div>
    <div v-if="st.syncing" class="banner info">
      {{ syncText }}
      <span class="dim">其余模块的 API 请求会自动排队</span>
    </div>

    <div class="ind-kpis four">
      <div class="ind-kpi">
        <div class="k"><span>行业数</span></div>
        <div class="v">{{ st.totals.synced }} / {{ st.totals.total }}</div>
        <div class="d flat">已同步 / 全部</div>
      </div>
      <div class="ind-kpi">
        <div class="k"><span>活跃公司</span></div>
        <div class="v">{{ st.totals.active.toLocaleString() }}</div>
        <div class="d flat">已同步行业合计</div>
      </div>
      <div class="ind-kpi">
        <div class="k"><span>行业总周收入</span></div>
        <div class="v">{{ fmtMoney(st.totals.income) }}</div>
        <div class="d flat">滚动 7 天口径</div>
      </div>
      <div class="ind-kpi">
        <div class="k"><span>我司行业</span></div>
        <div class="v">
          <router-link v-if="st.myTypeId" :to="`/industry/${st.myTypeId}`" style="color:var(--c-yellow);text-decoration:none">
            {{ myName }}
          </router-link>
          <span v-else class="dim" style="font-size:13px">未检测到公司</span>
        </div>
        <div class="d flat">点击进入详情</div>
      </div>
    </div>

    <div class="ind-card">
      <h4>
        39 类对比
        <span class="dim" style="font-weight:400">点击任意行进入该行业详情 · 点表头排序</span>
        <span style="flex:1"></span>
        <input v-model="st.filter" class="in" placeholder="过滤行业名 / 中文名 / typeId" style="width:220px">
        <span class="dim" style="font-size:11px">{{ st.filteredList.length }} / {{ st.listView.length }}</span>
      </h4>
      <div v-if="st.loading && !st.listView.length" class="dim" style="padding:16px">加载中…</div>
      <div v-else-if="!st.filteredList.length" class="dim" style="padding:16px">没有匹配的行业</div>
      <CrossTable
        v-else
        :rows="st.sortedList"
        :sort-key="st.sort.key"
        :sort-dir="st.sort.dir"
        :my-type-id="st.myTypeId"
        @sort="st.toggleSort"
        @open="openType"
      />
      <p v-if="st.totals.synced === 0" class="ind-note">
        尚未同步任何行业：点右上「全量同步」（约 {{ estimate }} 次请求 / 2 分钟），或先进入某个行业只同步它。
      </p>
    </div>
  </div>
</template>

<script setup lang="ts">
import { computed, onMounted, ref } from 'vue';
import { useRouter } from 'vue-router';
import CrossTable from './industry/CrossTable.vue';
import { useIndustryStore } from '../lib/stores/industry';
import { estimateRequests } from '../lib/industry';
import { fmtMoney } from '../lib/utils/format';

const st = useIndustryStore();
const router = useRouter();
const confirming = ref(false);

onMounted(() => { void st.initList(); });

const myName = computed(() => {
  const t = st.listView.find((r) => r.typeId === st.myTypeId);
  return t ? `#${t.typeId} ${t.name}` : '—';
});

/** 顶部时间：取已同步行业里最新的 companies_timestamp */
const dataAsOf = computed(() => {
  const ts = [...st.metas.values()].map((m) => m.companiesTimestamp).filter((v) => v > 0);
  if (!ts.length) return '未同步';
  const d = new Date(Math.max(...ts));
  const p = (n: number) => String(n).padStart(2, '0');
  return `${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`;
});

const estimate = computed(() => {
  const totals = new Map<number, number>();
  for (const [id, m] of st.metas) totals.set(id, m.total);
  return estimateRequests(st.types.map((t) => t.id), totals);
});

const syncText = computed(() => {
  const s = st.syncing;
  if (!s) return '';
  const name = st.listView.find((r) => r.typeId === s.typeId)?.name ?? `#${s.typeId}`;
  return st.bulk
    ? `全量同步 ${st.bulk.done}/${st.bulk.total} 个行业 · 当前 ${name}`
    : `${name} · 已取 ${s.fetched}/${s.total} 家（第 ${s.page}/${s.pages} 页）`;
});

async function runAll(): Promise<void> {
  confirming.value = false;
  await st.syncEverything();
}

function openType(typeId: number): void {
  void router.push(`/industry/${typeId}`);
}
</script>
