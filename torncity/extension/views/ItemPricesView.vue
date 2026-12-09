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
        <select v-model="scopeSel" class="in" title="回收渠道：Torn 本地店 / 只能海外 / 不可回收">
          <option value="all">全部渠道</option>
          <option value="torn">仅 Torn 本地回收</option>
          <option value="abroad">仅海外回收</option>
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
          <tr v-for="r in pagedRows" :key="r.id">
            <td>
              <div class="ip-item">
                <img class="ip-icon" :src="iconUrl(r.id)" :alt="r.name" loading="lazy">
                <span class="ip-name" :title="`${r.name}（id ${r.id}）`">{{ r.name }}</span>
                <span v-if="r.row.type" class="badge ip-type">{{ r.row.type }}</span>
              </div>
            </td>
            <td class="num">{{ r.row.recycle == null ? '—' : fmtShort(r.row.recycle) }}</td>
            <td>
              <span v-if="r.badge" class="badge" :class="r.badge.cls" :title="r.badge.title">{{ r.badge.text }}</span>
              <span v-else class="dim">—</span>
            </td>
            <td class="num">{{ r.row.market == null ? '—' : fmtShort(r.row.market) }}</td>
            <td class="num" :class="{ warn: r.ratio != null && r.ratio >= 1 }"
              :title="r.ratio == null ? '' : '官方回收价 ÷ 官方估值；≥100% 表示回收兜底不低于市场估值'">
              {{ r.ratio == null ? '—' : Math.round(r.ratio * 100) + '%' }}</td>
            <td class="num">{{ r.row.tradable ? '✓' : '✗' }}</td>
          </tr>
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
import { recycleRatio, type PricePool, type PricePoolRow } from '../lib/itemprices/model';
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
  ratio: number | null;
  badge: { text: string; cls: string; title: string } | null;
}

/** 回收地点徽标：Torn 绿 / 海外黄 / 黑市（vendor 兜底）灰 */
function badgeOf(row: PricePoolRow): IpRow['badge'] {
  if (row.recycleScope === 'torn' && row.tornSell != null) {
    return { text: 'Torn', cls: 'b-green', title: `Torn 本地回收 · ${row.tornShop ?? ''}` };
  }
  if (row.abroadSell != null) {
    const country = row.abroadWhere?.split(' · ')[0] ?? '?';
    return { text: `海外·${country}`, cls: 'b-yellow', title: `海外回收（最高）· ${row.abroadWhere ?? ''}` };
  }
  // vendor 兜底：分店明细两级全空、recycle 来自扁平 vendorSell（黑市类唯一有值的字段）。
  // vendor 在 Torn 时 model 归档 'torn'（model.ts ③），只认 'abroad' 会让这档有回收价却显示「—」。
  if (row.recycle != null && row.vendor && row.tornSell == null && row.abroadSell == null) {
    return {
      text: `黑市·${row.vendor.country}`,
      cls: 'b-gray',
      title: `官方默认回收点（黑市价不给分店明细）· ${row.vendor.country} · ${row.vendor.name}`,
    };
  }
  return null;
}

const allRows = computed<IpRow[]>(() => {
  const p = pool.value;
  if (!p) return [];
  return Object.entries(p.rows).map(([k, row]) => {
    const id = Number(k);
    return { id, name: poolName(p, id), row, ratio: recycleRatio(row), badge: badgeOf(row) };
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
    if (scopeSel.value !== 'all' && r.row.recycleScope !== scopeSel.value) return false;
    if (mr != null && (r.row.recycle ?? -1) < mr) return false;
    if (mm != null && (r.row.market ?? -1) < mm) return false;
    if (mp != null && (r.ratio == null || r.ratio * 100 < mp)) return false;
    return true;
  });
});

// ---- 排序（默认回收价降序；表头循环 降 → 升 → 默认） ----
const sortKey = ref('recycle');
const sortDir = ref(2);
const COLS: TableCol[] = [
  { key: 'name', label: '物品', w: 200, group: 'basic', sticky: true },
  { key: 'recycle', label: '默认回收价', w: 110, group: 'eff', cls: 'num' },
  { key: 'where', label: '回收地点', w: 130, group: 'eff' },
  { key: 'market', label: '市场价', w: 100, group: 'ws', cls: 'num' },
  { key: 'ratio', label: '回收÷市场', w: 90, group: 'act', cls: 'num' },
  { key: 'tradable', label: '可交易', w: 70, group: 'ext', cls: 'num' },
];
const TIPS: Record<string, string> = {
  recycle: '官方回收价：Torn 本地店最高 → 海外最高店 → 官方默认回收点（黑市），三级兜底',
  where: '默认回收价的出处：Torn（绿）/ 海外某国（黄）/ 黑市·官方默认回收点（灰）',
  market: '官方估值 Value（游戏物品弹窗里那个数），随池子 6h 刷新',
  ratio: '官方回收价 ÷ 官方估值；越高说明回收兜底越好，卖玩家折价也不吃亏',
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
    case 'recycle': return r.row.recycle ?? -1;
    case 'market': return r.row.market ?? -1;
    case 'ratio': return r.ratio ?? -1;
    case 'where': return r.badge?.title ?? '';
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
/* page-primary 契约（layout.css §3）：主区吃掉视口剩余高度、表格内部滚动——鼠标悬停在列表上滚轮直接翻行，
   不再依赖 .content 整页滚动（顶部筛选条恒可见，v0.17.13 用户反馈「鼠标放在数据列表中没法上下翻动」） */
.ip-primary { padding-top: 10px; }
.ip-table-card { flex: 1 1 auto; min-height: 0; display: flex; flex-direction: column; }
.ip-table-card :deep(.tbl-wrap) { flex: 1 1 auto; min-height: 0; overflow-y: auto; }
.ip-footer { padding-top: 6px; }
.ip-item { display: flex; align-items: center; gap: 6px; min-width: 0; }
.ip-icon { width: 18px; height: 18px; flex: 0 0 18px; }
.ip-name { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.ip-type { flex: none; opacity: .75; }
</style>
