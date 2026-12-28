<template>
  <div class="page ip-page">
    <!-- ① 状态条 + 筛选（需求 docs/物品价格/需求文档.md §6） -->
    <div class="page-section card ip-bar">
      <div class="toolbar">
        <b>物品价格</b>
        <span v-if="pool" class="dim num" :class="{ warn: !fresh }"
          :title="fresh ? '数据在 6h 新鲜期内（items:pricePool）' : '已过 6h 新鲜期，显示的是上次拉取的快照——点刷新重拉'">
          数据时点 {{ fmtClockAuto(pool.asOf) }} · {{ Object.keys(pool.rows).length }} 件{{ fresh ? '' : '（旧）' }}
        </span>
        <button class="btn" :disabled="loading" title="忽略缓存，向官方重新拉一次全站价格（1 次请求）"
          @click="load(true)">{{ loading ? '⟳ 拉取中…' : '⟳ 刷新价格' }}</button>
        <div class="spacer"></div>
        <span class="dim num">{{ shownLine }}</span>
      </div>
      <div class="toolbar ip-filters">
        <input v-model="q" class="in ip-q" placeholder="搜索物品名 / id…">
        <select v-model="typeSel" class="in" title="官方类型">
          <option value="">全部类型</option>
          <option v-for="t in types" :key="t" :value="t">{{ t }}</option>
        </select>
        <select v-model="scopeSel" class="in" title="回收渠道：本地可收 / 仅海外 / 海外价高于本地 / 不可回收">
          <option value="all">全部渠道</option>
          <option value="torn">本地可收</option>
          <option value="abroad">仅海外回收</option>
          <option value="better">海外价更高</option>
          <option value="none">不可回收</option>
        </select>
        <label class="dim ip-numin">回收 ≥ <input v-model.trim="minRecycle" class="in num ip-min" inputmode="numeric" placeholder="0"></label>
        <label class="dim ip-numin">市场 ≥ <input v-model.trim="minMarket" class="in num ip-min" inputmode="numeric" placeholder="0"></label>
        <label class="dim ip-numin" title="官方回收价 ÷ 官方市场价（Value）× 100%：100% 表示回收兜底正好等于市场估值，高于它说明卖不掉市场价也还有回收保底">回收比 ≥
          <input v-model.trim="minRatio" class="in num ip-min-s" inputmode="numeric" placeholder="0">%</label>
        <button v-if="hasFilter" class="btn" title="清空全部筛选条件" @click="clearFilters">✕ 清空</button>
        <button class="btn" :disabled="!sortedRows.length"
          title="复制当前筛选 + 排序下全部物品 id（逗号分隔）——是筛选结果全集，不是只复制本页"
          @click="copyIds">{{ copied ? `✓ 已复制 ${copied} 个 id` : '⧉ 复制筛选 id' }}</button>
      </div>
    </div>

    <!-- ② 空态 / 错误 / 加载 -->
    <div v-if="error && !pool" class="page-section card">
      <div class="panel-title">拉取失败</div>
      <div class="dim" style="margin:4px 0 10px">{{ error }}。价格池走官方 API（1 次全量请求），断网或限速时保留 7 天内的旧值；首次使用请先配置 key。</div>
      <button class="btn btn-pri" @click="router.push('/settings')">去设置页配置 API key</button>
    </div>
    <div v-else-if="!pool && loading" class="page-section card">
      <div class="dim" style="padding:14px 2px">正在拉取全站价格（全量 1 次请求，约 1–3 MB）…</div>
    </div>

    <!-- ③ 表格（page-primary 契约：主区吃掉视口剩余高度，表格内部滚动——鼠标悬停在列表上就能滚轮翻页） -->
    <div v-else-if="pool" class="page-primary ip-primary">
      <div class="page-section card ip-table-card">
        <ShellTable :shell="shell" @sort="onSort">
          <template v-for="r in pagedRows" :key="r.id">
            <tr class="ip-row" :class="{ 'ip-open': expandedId === r.id, 'ip-noclick': !r.opts.length }"
              @click="toggleExpand(r.id)">
              <td>
                <div class="ip-item">
                  <img class="ip-icon" :src="iconUrl(r.id)" :alt="r.name" loading="lazy">
                  <span class="ip-name" :title="`${r.name}（id ${r.id}）`">{{ r.name }}</span>
                  <span v-if="r.row.type" class="badge ip-type">{{ r.row.type }}</span>
                </div>
              </td>
              <td class="num">{{ r.best == null ? '—' : fmtShort(r.best) }}</td>
              <td>
                <div v-if="r.opts.length" class="ip-where">
                  <span v-for="o in r.opts.slice(0, 2)" :key="`${o.country}·${o.shop}`" class="badge ip-loc"
                    :class="o === r.opts[0] ? 'b-green' : 'b-gray'" :title="optTitle(o)">{{ optLabel(o) }}</span>
                  <span v-if="r.opts.length > 2" class="badge b-gray ip-more"
                    :title="r.opts.slice(2).map(optTitle).join('\n')">+{{ r.opts.length - 2 }}</span>
                </div>
                <span v-else class="dim">—</span>
              </td>
              <td class="num">{{ r.row.market == null ? '—' : fmtShort(r.row.market) }}</td>
              <td class="num" :class="{ warn: r.ratio != null && r.ratio >= 1 }"
                :title="r.ratio == null ? '' : '最高回收价 ÷ 官方估值；≥100% 表示回收兜底不低于市场估值'">
                {{ r.ratio == null ? '—' : Math.round(r.ratio * 100) + '%' }}</td>
              <td class="num">{{ r.row.tradable ? '✓' : '✗' }}</td>
            </tr>
            <tr v-if="expandedId === r.id" class="ip-expand">
              <td :colspan="COLS.length" class="ip-exp-cell">
                <div class="ip-exp-list">
                  <div v-for="o in r.opts" :key="`${o.country}·${o.shop}`" class="ip-exp-item">
                    <span class="ip-exp-loc">{{ optName(o) }} · {{ o.shop }}</span>
                    <span class="num">{{ fmtShort(o.sell) }}</span>
                    <span class="dim">{{ optNote(o, r.opts) }}</span>
                  </div>
                </div>
              </td>
            </tr>
          </template>
          <tr v-if="!filteredRows.length">
            <td :colspan="COLS.length" class="dim" style="text-align:center;padding:18px">
              没有符合筛选条件的物品——放宽条件或点「清空」
            </td>
          </tr>
        </ShellTable>
      </div>
      <div class="page-footer ip-footer">
        <Pager v-if="pages > 1" v-model:page="page" :pages="pages" :total="filteredRows.length" unit="件"
          :per="per" :pers="[30, 50, 100]" @update:per="onPer" />
      </div>
    </div>
  </div>
</template>

<script setup lang="ts">
// 物品价格页（#/items）：全站物品的官方回收价 / 市场价浏览与筛选。
// 数据全部来自价格池（lib/itemprices，6h 一次全量请求），页面纯内存过滤，筛选 / 排序 / 翻页零请求。
// 无跨页共享状态，因此不建 pinia store，页面自治（池子模块本身是共享的，经济收益页同样读它）。
import { computed, onMounted, ref, watch } from 'vue';
import { useRouter } from 'vue-router';
import ShellTable from '../components/ShellTable.vue';
import Pager from '../components/Pager.vue';
import { tableShell, type TableCol } from '../lib/ui/tableShell';
import { fmtClockAuto, fmtShort } from '../lib/utils/format';
import { getPricePool, poolName } from '../lib/itemprices/pool';
import { isAbroadBetter, sellOptions, type PoolSellOption, type PricePool, type PricePoolRow } from '../lib/itemprices/model';
import { countryMeta } from '../lib/recycle/model';
import { itemIconUrl } from '../lib/economy/icons';
import { toast } from '../components/toast';

const router = useRouter();
const iconUrl = itemIconUrl;

const pool = ref<PricePool | null>(null);
const fresh = ref(true);
const loading = ref(false);
const error = ref('');

async function load(force = false) {
  loading.value = true;
  error.value = '';
  try {
    const snap = await getPricePool({ force });
    pool.value = snap.pool;
    fresh.value = snap.fresh;
  } catch (e) {
    error.value = (e as Error)?.message ?? String(e);
    // 已有旧值时保留展示（顶部标「旧」），不闪空白
    fresh.value = false;
  } finally {
    loading.value = false;
  }
}
onMounted(() => void load());

// ---- 筛选 ----
const q = ref('');
const typeSel = ref('');
const scopeSel = ref('all');
const minRecycle = ref('');
const minMarket = ref('');
const minRatio = ref('');
const hasFilter = computed(() =>
  q.value !== '' || typeSel.value !== '' || scopeSel.value !== 'all'
  || minRecycle.value !== '' || minMarket.value !== '' || minRatio.value !== '');
function clearFilters() {
  q.value = ''; typeSel.value = ''; scopeSel.value = 'all';
  minRecycle.value = ''; minMarket.value = ''; minRatio.value = '';
}

interface IpRow {
  id: number;
  name: string;
  row: PricePoolRow;
  /** 全部回收地点（按价降序；空 = 不可回收） */
  opts: PoolSellOption[];
  /** 最高回收价（全地点 max；null = 不可回收） */
  best: number | null;
  ratio: number | null;
  /** 海外最高价严格高于 Torn 本地价 */
  abroadBetter: boolean;
}

/** 地点短名：Torn 本地 / 海外中文国名；黑市 vendor 兜底标「黑市·X」 */
function optName(o: PoolSellOption): string {
  if (o.local) return 'Torn';
  const zh = countryMeta(o.country).countryZh;
  return o.vendorFallback ? `黑市·${zh}` : zh;
}

/** 地点标签文字：短名 + 回收价（如「夏威夷 18.75m」） */
function optLabel(o: PoolSellOption): string {
  return `${optName(o)} ${fmtShort(o.sell)}`;
}

function optTitle(o: PoolSellOption): string {
  const tail = o.local ? 'Torn 本地，不用飞' : '需飞往该国';
  const fb = o.vendorFallback ? '；官方默认回收点（黑市分店不给价）' : '';
  return `${o.country} · ${o.shop} · 回收价 ${fmtShort(o.sell)}（${tail}）${fb}`;
}

/** 展开明细里的差价说明 */
function optNote(o: PoolSellOption, opts: PoolSellOption[]): string {
  const parts: string[] = [];
  const best = opts[0];
  if (o.vendorFallback) parts.push('官方默认回收点（黑市分店不给价）');
  else if (o === best) parts.push('最高价');
  else if (best && best.sell > o.sell) parts.push(`比最高低 ${fmtShort(best.sell - o.sell)}`);
  parts.push(o.local ? '本地，不用飞' : '需飞往该国');
  return parts.join(' · ');
}

const allRows = computed<IpRow[]>(() => {
  const p = pool.value;
  if (!p) return [];
  return Object.entries(p.rows).map(([k, row]) => {
    const id = Number(k);
    const opts = sellOptions(row);
    const best = opts[0]?.sell ?? null;
    return {
      id,
      name: poolName(p, id),
      row,
      opts,
      best,
      ratio: best != null && row.market != null ? best / row.market : null,
      abroadBetter: isAbroadBetter(opts),
    };
  });
});

const types = computed(() =>
  [...new Set(allRows.value.map((r) => r.row.type).filter(Boolean))].sort());

const num = (raw: string): number | null => {
  const n = Number(raw);
  return raw !== '' && Number.isFinite(n) && n >= 0 ? n : null;
};

const filteredRows = computed(() => {
  const kw = q.value.trim().toLowerCase();
  const mr = num(minRecycle.value);
  const mm = num(minMarket.value);
  const mp = num(minRatio.value);
  return allRows.value.filter((r) => {
    if (kw && !r.name.toLowerCase().includes(kw) && String(r.id) !== kw) return false;
    if (typeSel.value && r.row.type !== typeSel.value) return false;
    if (scopeSel.value === 'torn' && !r.opts.some((o) => o.local)) return false;
    if (scopeSel.value === 'abroad' && (!r.opts.length || r.opts.some((o) => o.local))) return false;
    if (scopeSel.value === 'better' && !r.abroadBetter) return false;
    if (scopeSel.value === 'none' && r.opts.length) return false;
    if (mr != null && (r.best ?? -1) < mr) return false;
    if (mm != null && (r.row.market ?? -1) < mm) return false;
    if (mp != null && (r.ratio == null || r.ratio * 100 < mp)) return false;
    return true;
  });
});

// ---- 行展开：点行看全部回收点明细（再点收起；同时只展开一行，避免 1500 行表格被撑散） ----
const expandedId = ref<number | null>(null);
function toggleExpand(id: number) {
  const row = allRows.value.find((r) => r.id === id);
  if (!row?.opts.length) return;
  expandedId.value = expandedId.value === id ? null : id;
}

// ---- 排序（默认回收价降序；表头循环 降 → 升 → 默认） ----
const sortKey = ref('recycle');
const sortDir = ref(2);
const COLS: TableCol[] = [
  { key: 'name', label: '物品', w: 200, group: 'basic', sticky: true },
  { key: 'recycle', label: '最高回收价', w: 110, group: 'eff', cls: 'num' },
  { key: 'where', label: '回收地点', w: 180, group: 'eff' },
  { key: 'market', label: '市场价', w: 100, group: 'ws', cls: 'num' },
  { key: 'ratio', label: '回收÷市场', w: 90, group: 'act', cls: 'num' },
  { key: 'tradable', label: '可交易', w: 70, group: 'ext', cls: 'num' },
];
const TIPS: Record<string, string> = {
  recycle: '全部回收点里的最高价（Torn 本地 / 海外分店 / 官方默认回收点取最大）；Torn 本地价见地点标签',
  where: '全部可回收地点，按回收价降序：绿 = 最高价，灰 = 其他；点击行展开全部回收点明细',
  market: '官方估值 Value（游戏物品弹窗里那个数），随池子 6h 刷新',
  ratio: '最高回收价 ÷ 官方估值；越高说明回收兜底越好，卖玩家折价也不吃亏',
  tradable: '官方目录的可交易标记（✗ 物品无法在玩家间流通）',
};
const shell = computed(() => tableShell(COLS, { tips: TIPS, sortKey: sortKey.value, sortDir: sortDir.value }));

function onSort(key: string) {
  if (sortKey.value !== key) { sortKey.value = key; sortDir.value = 2; return; }
  if (sortDir.value === 2) { sortDir.value = 1; return; }
  // 第三击回默认序：文档口径「默认 = 回收价降序」。清成 ''/0 会退化成 id 插入序，
  // 与需求 §6 的默认口径不符（review 2026-12-09）。
  sortKey.value = 'recycle';
  sortDir.value = 2;
}

const sortValue = (r: IpRow): number | string => {
  switch (sortKey.value) {
    case 'recycle': return r.best ?? -1;
    case 'market': return r.row.market ?? -1;
    case 'ratio': return r.ratio ?? -1;
    case 'where': return r.opts[0] ? optName(r.opts[0]) : '';
    case 'tradable': return r.row.tradable ? 1 : 0;
    default: return r.name;
  }
};

const sortedRows = computed(() => {
  if (!sortKey.value || !sortDir.value) return filteredRows.value;
  const dir = sortDir.value === 1 ? 1 : -1;
  return [...filteredRows.value].sort((a, b) => {
    const av = sortValue(a), bv = sortValue(b);
    if (typeof av === 'string' || typeof bv === 'string') return String(av).localeCompare(String(bv), 'zh') * dir;
    return (av - bv) * dir;
  });
});

// ---- 分页 ----
const page = ref(1);
const per = ref(30);
const pages = computed(() => Math.max(1, Math.ceil(sortedRows.value.length / per.value)));
const pagedRows = computed(() => sortedRows.value.slice((page.value - 1) * per.value, page.value * per.value));
watch(filteredRows, () => { page.value = 1; });
// 翻页 / 改筛选后收起展开行，避免展开态留在不可见页
watch([filteredRows, page], () => { expandedId.value = null; });
function onPer(n: number) { per.value = n; page.value = 1; }

const shownLine = computed(() =>
  `显示 ${pagedRows.value.length} / ${filteredRows.value.length} 件（全站 ${allRows.value.length}）`);

// ---- 一键复制符合条件 id（筛选 + 排序后的全集，逗号分隔；Clipboard API 失败回退隐藏 textarea） ----
const copied = ref(0);
async function copyIds() {
  const rows = sortedRows.value;
  if (!rows.length) return;
  const text = rows.map((r) => r.id).join(',');
  const done = () => { copied.value = rows.length; setTimeout(() => { copied.value = 0; }, 2000); };
  try {
    if (!navigator.clipboard?.writeText) throw new Error('clipboard API unavailable');
    await navigator.clipboard.writeText(text);
    done();
  } catch {
    // 回退：非安全上下文 / 无剪贴板权限时用隐藏 textarea 同步复制（仍在点击手势内）
    const ta = document.createElement('textarea');
    ta.value = text;
    ta.setAttribute('readonly', '');
    ta.style.cssText = 'position:fixed;top:-1000px;left:-1000px;opacity:0';
    document.body.appendChild(ta);
    ta.select();
    let ok = false;
    try { ok = document.execCommand('copy'); } catch { ok = false; }
    ta.remove();
    if (!ok) { toast('复制失败，请手动复制', 'warning'); return; }
    done();
  }
}
</script>

<style scoped>
.ip-bar { display: flex; flex-direction: column; gap: 8px; }
.ip-filters { flex-wrap: wrap; gap: 6px; }
.ip-q { width: 150px; }
.ip-numin { display: inline-flex; align-items: center; gap: 4px; white-space: nowrap; cursor: help; }
.ip-min { width: 96px; }
.ip-min-s { width: 56px; }
/* 列表高度（v0.18）：.tbl-wrap 自带 max-height: --list-max-h，本页不再覆盖。
   v0.17.13 的教训仍成立——「鼠标放在数据列表中没法上下翻动」就是无界表格造成的；
   那次靠 .page-primary 供高修掉，但同一种错在别的页反复出现，所以改成容器自带高度。 */
.ip-primary { padding-top: 10px; }
.ip-table-card { flex: 1 1 auto; min-height: 0; display: flex; flex-direction: column; }
.ip-footer { padding-top: 6px; }
.ip-item { display: flex; align-items: center; gap: 6px; min-width: 0; }
.ip-icon { width: 18px; height: 18px; flex: 0 0 18px; }
.ip-name { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.ip-type { flex: none; opacity: .75; }
/* 多回收地点：标签组不换行（列宽 180 可容两个「国家 价格」标签），最高价绿、其余灰 */
.ip-row { cursor: pointer; }
.ip-row.ip-noclick { cursor: default; }
.ip-where { display: flex; align-items: center; gap: 4px; min-width: 0; overflow: hidden; }
.ip-loc { flex: 0 1 auto; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font-variant-numeric: tabular-nums; }
.ip-more { flex: none; }
/* 展开态 / 明细行：选择器带 table.emp 前缀压过全局 td 的 nowrap + 省略号兜底与行悬停底色 */
table.emp tbody tr.ip-open td { background: #1b2128; }
table.emp tbody tr.ip-expand td.ip-exp-cell { white-space: normal; overflow: visible; text-overflow: clip; padding: 6px 9px 8px 22px; background: #161b20; }
.ip-exp-list { display: flex; flex-wrap: wrap; gap: 4px 18px; }
.ip-exp-item { display: inline-flex; align-items: baseline; gap: 6px; font-size: 12px; }
.ip-exp-loc { color: var(--c-text); }
.ip-exp-item .num { font-variant-numeric: tabular-nums; }
</style>
