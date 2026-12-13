<template>
  <div class="page-shell">
    <div class="page-head cd-head">
      <div style="display:flex;align-items:flex-start;gap:8px;flex-wrap:wrap;min-width:0">
        <button class="btn" title="返回上一页（基准卡的星级档 / 样本展开状态保留）" @click="back">← 返回</button>
        <div style="min-width:0">
          <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap">
            <span class="panel-title" style="font-size:15px;margin:0">{{ title }}</span>
            <span class="dim">#{{ companyId }}</span>
            <span class="chip est" :title="typeName || ''">{{ typeCN || typeName || '行业 —' }}</span>
            <span class="chip est"><span class="c-yellow" style="font-weight:700">{{ rating }}★</span></span>
            <span class="chip" :class="isMine ? 'ext' : 'est'">{{ isMine ? '我司' : '他司' }}</span>
          </div>
          <div class="dim" style="font-size:11.5px;margin-top:2px">
            总监 {{ directorName }} · 数据截至 <span :class="{ 'c-yellow': stale }">{{ asOfText }}{{ stale ? '（已过期）' : '' }}</span>
          </div>
        </div>
      </div>
      <div class="toolbar cd-head-btns" style="margin:0">
        <button class="btn" :disabled="loading" @click="refresh">⟳ 刷新资料</button>
        <button v-if="!isMine && wsState === 'none'" class="btn btn-pri" :disabled="loading || !staff" @click="startWs">补全 WS（≈{{ seatCount }} 次）</button>
        <button v-else-if="!isMine && wsState === 'partial'" class="btn btn-danger" @click="abortWs">中断（{{ wsDone }}/{{ seatCount }}）</button>
        <span v-else-if="!isMine" class="chip est" title="名单与 WS 共用 7 天缓存，与排班调研互通">WS 已采全</span>
        <a class="btn" :href="tornUrl" target="_blank" rel="noopener">在 Torn 打开 ↗</a>
      </div>
      <button class="btn cd-more-trigger" @click.stop="more = !more">更多 ▾</button>
      <div v-if="more" class="cd-more" @click.stop>
        <button class="btn" :disabled="loading" @click="refresh(); more = false">⟳ 刷新资料</button>
        <button v-if="!isMine && wsState === 'none'" class="btn btn-pri" :disabled="!staff" @click="startWs(); more = false">补全 WS（≈{{ seatCount }} 次）</button>
        <button v-else-if="!isMine && wsState === 'partial'" class="btn btn-danger" @click="abortWs(); more = false">中断（{{ wsDone }}/{{ seatCount }}）</button>
        <a class="btn" :href="tornUrl" target="_blank" rel="noopener">在 Torn 打开 ↗</a>
      </div>
    </div>

    <div v-if="isMine" class="banner warn">
      这是<b>我司</b>：本页只读展示全量数据（Extended / Full 自动返回，冷启动 2 次请求）。
      <a class="btn" :href="workbenchLink('/employees')" target="_blank" rel="noopener">调岗、发工资、编制编辑 → 员工管理</a>
      <a class="btn" :href="workbenchLink('/company-dashboard')" target="_blank" rel="noopener">经营总览 → 公司仪表盘</a>
    </div>
    <div v-if="profile && stale" class="banner warn">
      公司资料已超过 6 小时未更新：周收入 / 客户可能偏旧 —— 点右上「⟳ 刷新资料」更新（1 次请求）。员工名单与 WS 走 7 天独立缓存，不受影响。
    </div>
    <div v-if="error" class="banner warn">{{ error }}</div>
    <div v-if="stopReason" class="banner warn">{{ stopReason }}</div>
    <div v-if="loading && !result" class="ind-card dim">正在读取本地缓存与官方档案…</div>

    <template v-if="result">
      <CompanyKpis :profile="result.profile" :local="result.local" :rank="result.rank"
        :need-sync="result.needSync" :is-mine="isMine" @go-industry="goIndustry" />
      <CompositionCard :counts="counts" :hired="hired" :capacity="capacity" :type-id="result.typeId"
        :type-name="typeName" :type-c-n="typeCN" :rating="rating" :is-mine="isMine"
        :same-type="result.sameType" :targets="result.targets" :consensus="result.consensus" :notes="notes" />
      <StaffCard :rows="result.rows" :agg="result.agg" :is-mine="isMine" :ws-state="wsState"
        :done="wsDone" :total="seatCount" :notes="notes" @fill-ws="startWs" @abort-ws="abortWs" />
      <div class="ind-note">
        <b>口径</b>：<template v-if="isMine">我司全量数据由 key 与公司的关系自动升级返回，本页只读；经营分析 → 公司仪表盘，调岗 / 编制编辑 → 员工管理。</template>
        <template v-else>他司只能读到「公开档案 + 员工名单骨架 + 每人属性总量（= MAN+INT+END 之和）」。<b>工资、三项分项、效能分量对他司永久不可得</b>——官方不提供，不是权限问题。</template>
        数据来源：/v2/company/{id}/profile · /employees · /user/{id}/hof。公司资料缓存 6h；名单与 WS 复用排班调研缓存（7 天，双向互通）。他司员工数据只存本机、不进备份、不导出。
      </div>
    </template>
  </div>
</template>

<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import CompanyKpis from './company/CompanyKpis.vue';
import CompositionCard from './company/CompositionCard.vue';
import StaffCard from './company/StaffCard.vue';
import { CACHE_POLICIES } from '../lib/core/cachePolicies';
import { CONFIG } from '../lib/core/config';
import { loadIndustryCatalog, type IndustryCatalog } from '../lib/industry';
import { Registry } from '../lib/employees';
import { loadCompanyDetail, fillCompanyWorkStats, buildDetailRows, COMPANY_DETAIL_MAX_REQUESTS, type CompanyDetailResult } from '../lib/app/companyDetail';
import { useEmployeesStore } from '../lib/stores/employees';
import { useIndustryStore } from '../lib/stores/industry';
import { fmtClockAuto } from '../lib/utils/format';

const route = useRoute();
const router = useRouter();
const employees = useEmployeesStore();
const industry = useIndustryStore();
const companyId = computed(() => Number(route.params.id));

const result = ref<CompanyDetailResult | null>(null);
const loading = ref(false);
const error = ref<string | null>(null);
const stopReason = ref<string | null>(null);
const more = ref(false);
const catalog = ref<IndustryCatalog | null>(null);
let controller: AbortController | null = null;
/** 切换公司时旧请求可能后到：只接受最后一次 load 的结果 */
let loadSeq = 0;

const profile = computed(() => result.value?.profile ?? null);
const local = computed(() => result.value?.local ?? null);
const isMine = computed(() => result.value?.isMine ?? false);
const rating = computed(() => profile.value?.rating ?? local.value?.rating ?? 0);
const title = computed(() => profile.value?.name || local.value?.name || `#${companyId.value}`);
const typeId = computed(() => result.value?.typeId ?? 0);
const catalogType = computed(() => (catalog.value ? catalog.value.byId.get(typeId.value) ?? null : null));
const typeName = computed(() => profile.value?.typeName || catalogType.value?.name || '');
const typeCN = computed(() => catalogType.value?.nameCN || '');
const hired = computed(() => profile.value?.hired ?? local.value?.hired ?? result.value?.staff?.hired ?? 0);
const capacity = computed(() => profile.value?.capacity ?? local.value?.capacity ?? result.value?.staff?.capacity ?? 0);
const directorName = computed(() => profile.value?.director?.name || local.value?.directorName || '—');
const asOfText = computed(() => {
  const ts = profile.value?.fetchedAt || local.value?.syncedAt || 0;
  return ts ? fmtClockAuto(ts) : '未取到';
});
const stale = computed(() => {
  const ts = profile.value?.fetchedAt;
  return !!ts && Date.now() - ts > (CACHE_POLICIES['company-detail'] as { ttl: number }).ttl;
});
const tornUrl = computed(() => `https://www.torn.com/joblist.php#/p=corpinfo&ID=${companyId.value}`);
const notes = computed<Record<string, string>>(() => {
  const out: Record<string, string> = {};
  for (const p of catalogType.value?.positions ?? []) out[p.name] = p.descriptionCN || p.description || p.name;
  const adapter = typeId.value ? Registry.get(typeId.value) : null;
  if (adapter?.positionNotes) Object.assign(out, adapter.positionNotes);
  return out;
});
const counts = computed(() => {
  const out: Record<string, number> = {};
  for (const r of result.value?.rows ?? []) out[r.position] = (out[r.position] || 0) + 1;
  return out;
});

const staff = computed(() => result.value?.staff ?? null);
const seatCount = computed(() => staff.value?.seats?.length ?? 0);
const wsDone = computed(() => (result.value?.staff?.seats ?? []).filter(
  (s) => s.total != null && Date.now() - Number(s.at || 0) < CONFIG.TTL_STAFF_MS).length);
const filling = ref(false);
const wsState = computed<'mine' | 'none' | 'partial' | 'full'>(() => {
  if (isMine.value) return 'mine';
  if (filling.value) return 'partial';
  if (seatCount.value && wsDone.value >= seatCount.value) return 'full';
  return 'none';
});

async function load(force = false): Promise<void> {
  const seq = ++loadSeq;
  const id = companyId.value;
  if (!Number.isInteger(id) || id <= 0) { void router.replace('/industry'); return; }
  loading.value = true;
  error.value = null;
  stopReason.value = null;
  try {
    // 我司行业从本地快照 / 设置读（0 请求）；同行业才给编制差异，异业不拿别行业预设冒充对比
    await industry.detectMyType();
    const res = await loadCompanyDetail({
      companyId: id,
      myCompanyId: employees.myCompanyId ?? industry.myCompanyId,
      myTypeId: employees.data?.typeId ?? industry.myTypeId,
      force,
    });
    if (seq !== loadSeq) return;        // 已切到别的公司：旧响应丢弃
    result.value = res;
    error.value = res.error;
  } catch (e) {
    if (seq !== loadSeq) return;
    error.value = `公司详情加载失败：${e instanceof Error ? e.message : String(e)}`;
  } finally {
    if (seq === loadSeq) loading.value = false;
  }
}

async function refresh(): Promise<void> {
  if (loading.value) return;
  await load(true);
}

async function startWs(): Promise<void> {
  const staff = result.value?.staff;
  if (!staff || isMine.value || filling.value || wsState.value === 'full') return;
  controller = new AbortController();
  filling.value = true;
  stopReason.value = null;
  try {
    const used = result.value?.requests ?? 0;
    const res = await fillCompanyWorkStats({
      staff,
      typeId: result.value?.typeId ?? 0,
      signal: controller.signal,
      maxRequests: COMPANY_DETAIL_MAX_REQUESTS - used,
      onProgress: () => {
        // 逐人已采实时入表：从同一份 seats 重建视图行，聚合口径不变
        if (result.value) {
          const built = buildDetailRows(staff.seats ?? [], false);
          result.value = { ...result.value, rows: built.rows, agg: built.agg };
        }
      },
    });
    if (res.truncated) stopReason.value = res.stopReason;
  } finally {
    filling.value = false;
    controller = null;
  }
}

function abortWs(): void { controller?.abort(); }

function back(): void {
  if (window.history.length > 1) router.back();
  else void router.push('/industry');
}
function goIndustry(): void { void router.push(`/industry/${typeId.value || ''}`); }
/** 我司页的操作入口统一跳回工作台（独立标签页没有那些模块）；pop 内也是打开全屏标签，行为一致 */
function workbenchLink(route: string): string {
  const runtime = (globalThis as { chrome?: { runtime?: { getURL(p: string): string } } }).chrome?.runtime;
  const base = runtime?.getURL ? runtime.getURL('/popup.html?mode=full') : `${location.origin}/popup.html?mode=full`;
  return `${base}#${route}`;
}

onMounted(() => { void loadIndustryCatalog().then((c) => { catalog.value = c; }); void load(); });
watch(companyId, () => { void load(); });
onBeforeUnmount(() => { controller?.abort(); });
</script>
