<template>
  <!-- 桌面工具条（需求 §4 原样；≤719px 由 targets.css 的 .fw-desk 隐藏） -->
  <div class="toolbar fw-desk">
    <input class="in" :value="st.filters.q" placeholder="搜索名字/XID" style="width:130px" @input="onSearch">
    <span class="dim">在线</span>
    <label class="tgt-f"><input type="checkbox" :checked="st.filters.online.includes('Online')" @change="toggleOnline('Online')">在线</label>
    <label class="tgt-f"><input type="checkbox" :checked="st.filters.online.includes('Idle')" @change="toggleOnline('Idle')">闲置</label>
    <label class="tgt-f"><input type="checkbox" :checked="st.filters.online.includes('Offline')" @change="toggleOnline('Offline')">离线</label>
    <span class="dim">位置</span>
    <label v-for="loc in LOCATION_OPTIONS" :key="loc" class="tgt-f" :title="LOC_TIP[loc]">
      <input type="checkbox" :checked="st.filters.locations.includes(loc)" @change="toggleLocation(loc)">{{ LOCATION_LABEL[loc] }}
    </label>
    <label class="tgt-f" title="表格按地区分组：每个地区一行标题（人数 / 在飞 / 住院 / 在线 / FF≥2），下面是该地区的成员。已在某地、正飞往该地、在该地医院住院算同一地区">
      <input type="checkbox" :checked="st.groupByRegion" @change="st.groupByRegion = !st.groupByRegion">按地区分组
    </label>

    <span class="dim" :title="HOSP_TIP">住院剩余</span>
    <input class="in" type="number" min="0" step="1" style="width:62px" placeholder="不限"
      :value="st.filters.hospMin" :title="HOSP_TIP" @input="onNum('hospMin', $event)">
    <span class="dim" :title="HOSP_TIP">至</span>
    <input class="in" type="number" min="0" step="1" style="width:62px" placeholder="不限"
      :value="st.filters.hospMax" :title="HOSP_TIP" @input="onNum('hospMax', $event)">
    <span class="dim" :title="HOSP_TIP">分钟</span>

    <span class="dim" :title="FF_TIP">FF</span>
    <input class="in" type="number" min="0" max="3" step="0.1" style="width:56px" placeholder="不限"
      :value="st.filters.ffMin" :title="FF_TIP" @input="onNum('ffMin', $event)">
    <span class="dim" :title="FF_TIP">至</span>
    <input class="in" type="number" min="0" max="3" step="0.1" style="width:56px" placeholder="不限"
      :value="st.filters.ffMax" :title="FF_TIP" @input="onNum('ffMax', $event)">

    <span class="dim" title="等级区间；两端都可留空（留空 = 不限）">Lv</span>
    <input class="in" type="number" style="width:56px" placeholder="不限" :value="st.filters.levelMin" @input="onNum('levelMin', $event)">
    <span class="dim">至</span>
    <input class="in" type="number" style="width:56px" placeholder="不限" :value="st.filters.levelMax" @input="onNum('levelMax', $event)">

    <span class="dim" title="ffscouter BS 估算区间；无数据/未收录的成员不满足 BS 过滤">BS</span>
    <input class="in" type="number" style="width:88px" placeholder="不限" :value="st.filters.bsMin" @input="onNum('bsMin', $event)">
    <span class="dim">至</span>
    <input class="in" type="number" style="width:88px" placeholder="不限" :value="st.filters.bsMax" @input="onNum('bsMax', $event)">

    <label class="tgt-f" title="仅显示 ffscouter is_revivable = true 的成员">
      <input type="checkbox" :checked="st.filters.revivableOnly" @change="st.filters.revivableOnly = !st.filters.revivableOnly">可复活
    </label>
    <label class="tgt-f" title="显示 ffscouter 未收录/未阅兵的成员（BS/FF 过滤会把它们排除）">
      <input type="checkbox" :checked="st.filters.showNoData" @change="st.filters.showNoData = !st.filters.showNoData">未收录
    </label>

    <span class="spacer"></span>
    <button class="btn" @click="st.exportCsv()">导出 CSV</button>
  </div>

  <!-- ── 移动档筛选（规范 §6.4 G5，2026-12-06）──────────
       过滤条 20+ 微型控件在手机上没法用：收进「筛选」按钮 + 底部抽屉（AppModal ≤719 自动贴底），
       已激活条件显示为可单独点掉的 chips（徽标 = 条件数）。抽屉内控件直接绑定 store（无草稿态，
       与桌面行为一致：改一个条件列表立即变化）。桌面/窄窗口完全不受影响 -->
  <div class="fw-mob">
    <div class="fw-mob-row">
      <button class="btn" @click="sheetOpen = true">☰ 筛选<span v-if="activeChips.length" class="fw-count">{{ activeChips.length }}</span></button>
      <input class="in fw-mob-search" :value="st.filters.q" placeholder="搜索名字/XID" @input="onSearch">
      <button class="btn" @click="st.exportCsv()">导出</button>
    </div>
    <div v-if="activeChips.length" class="fw-chips">
      <span v-for="c in activeChips" :key="c.key" class="fw-chip">{{ c.label }}<span class="fw-chip-x" @click="removeChip(c.key)">×</span></span>
    </div>

    <AppModal :open="sheetOpen" width="420px" @close="sheetOpen = false">
      <div class="fw-sheet">
        <div class="fw-sheet-h">筛选<button class="fw-sheet-x" @click="sheetOpen = false">×</button></div>
        <div class="fw-sheet-b">
          <div class="fw-sec">
            <div class="fw-sec-t">在线状态</div>
            <div class="fw-sec-c">
              <label class="tgt-f"><input type="checkbox" :checked="st.filters.online.includes('Online')" @change="toggleOnline('Online')">在线</label>
              <label class="tgt-f"><input type="checkbox" :checked="st.filters.online.includes('Idle')" @change="toggleOnline('Idle')">闲置</label>
              <label class="tgt-f"><input type="checkbox" :checked="st.filters.online.includes('Offline')" @change="toggleOnline('Offline')">离线</label>
            </div>
          </div>
          <div class="fw-sec">
            <div class="fw-sec-t">位置</div>
            <div class="fw-sec-c">
              <label v-for="loc in LOCATION_OPTIONS" :key="loc" class="tgt-f">
                <input type="checkbox" :checked="st.filters.locations.includes(loc)" @change="toggleLocation(loc)">{{ LOCATION_LABEL[loc] }}
              </label>
            </div>
          </div>
          <div class="fw-sec">
            <div class="fw-sec-t">地区<span class="th-q" :data-tip="REGION_TIP" :title="REGION_TIP">?</span></div>
            <!-- 与桌面分布条（RegionStats.vue）同一数据源/同一 store 字段：手机上分布条 CSS 隐藏，
                 入口收敛到抽屉；人数仍是「其它筛选下的全局分布」，选中后不缩水 -->
            <div class="fw-sec-c">
              <button v-for="d in st.regionStats" :key="d.region ?? '?'" type="button" class="rchip"
                :class="{ zero: !d.summary.count, on: st.filters.region === regionKey(d.region) }"
                @click="toggleRegion(d.region)">
                {{ regionName(d.region) }}<b>{{ d.summary.count }}</b>
              </button>
            </div>
          </div>
          <div class="fw-sec">
            <div class="fw-sec-t">住院剩余（分钟）<span class="th-q" :data-tip="HOSP_TIP" :title="HOSP_TIP">?</span></div>
            <div class="fw-num-row">
              <input class="in" type="number" min="0" step="1" placeholder="不限" :value="st.filters.hospMin" @input="onNum('hospMin', $event)">
              <span class="dim">至</span>
              <input class="in" type="number" min="0" step="1" placeholder="不限" :value="st.filters.hospMax" @input="onNum('hospMax', $event)">
            </div>
          </div>
          <div class="fw-sec">
            <div class="fw-sec-t">FF<span class="th-q" :data-tip="FF_TIP" :title="FF_TIP">?</span></div>
            <div class="fw-num-row">
              <input class="in" type="number" min="0" max="3" step="0.1" placeholder="不限" :value="st.filters.ffMin" @input="onNum('ffMin', $event)">
              <span class="dim">至</span>
              <input class="in" type="number" min="0" max="3" step="0.1" placeholder="不限" :value="st.filters.ffMax" @input="onNum('ffMax', $event)">
            </div>
          </div>
          <div class="fw-sec">
            <div class="fw-sec-t">等级 Lv</div>
            <div class="fw-num-row">
              <input class="in" type="number" placeholder="不限" :value="st.filters.levelMin" @input="onNum('levelMin', $event)">
              <span class="dim">至</span>
              <input class="in" type="number" placeholder="不限" :value="st.filters.levelMax" @input="onNum('levelMax', $event)">
            </div>
          </div>
          <div class="fw-sec">
            <div class="fw-sec-t">BS 估算<span class="th-q" data-tip="ffscouter BS 估算区间；无数据/未收录的成员不满足 BS 过滤" title="ffscouter BS 估算区间；无数据/未收录的成员不满足 BS 过滤">?</span></div>
            <div class="fw-num-row">
              <input class="in" type="number" placeholder="不限" :value="st.filters.bsMin" @input="onNum('bsMin', $event)">
              <span class="dim">至</span>
              <input class="in" type="number" placeholder="不限" :value="st.filters.bsMax" @input="onNum('bsMax', $event)">
            </div>
          </div>
          <div class="fw-sec">
            <div class="fw-sec-t">排序<span class="th-q" :data-tip="SORT_TIP" :title="SORT_TIP">?</span></div>
            <!-- 卡片化后手机端没有表头可点：排序入口收进抽屉，直绑 store 三态 sort（与桌面表头同源）。
                 换字段重置为升序（toggleSort 同语义）；方向按钮只在已选字段时出现，选「默认序」即回默认 -->
            <div class="fw-sort-row">
              <select class="in" :value="st.sort.key ?? ''" @change="onSortKey">
                <option value="">默认序（出院优先）</option>
                <option v-for="(label, key) in SORT_LABEL" :key="key" :value="key">{{ label }}</option>
              </select>
              <button v-if="st.sort.key" class="btn fw-sort-dir" :title="SORT_TIP" @click="toggleDir">
                {{ st.sort.dir === 1 ? '↑ 升序' : '↓ 降序' }}
              </button>
            </div>
          </div>
          <div class="fw-sec">
            <div class="fw-sec-t">其它</div>
            <div class="fw-sec-c">
              <label class="tgt-f"><input type="checkbox" :checked="st.filters.revivableOnly" @change="st.filters.revivableOnly = !st.filters.revivableOnly">可复活</label>
              <label class="tgt-f"><input type="checkbox" :checked="st.filters.showNoData" @change="st.filters.showNoData = !st.filters.showNoData">未收录</label>
              <label class="tgt-f"><input type="checkbox" :checked="st.groupByRegion" @change="st.groupByRegion = !st.groupByRegion">按地区分组</label>
            </div>
          </div>
        </div>
        <div class="fw-sheet-f">
          <button class="btn" @click="resetAll()">重置</button>
          <button class="btn btn-pri" @click="sheetOpen = false">完成</button>
        </div>
      </div>
    </AppModal>
  </div>
</template>

<script setup lang="ts">
// 过滤工具条（需求 §4，条件全部可叠加；改动直接驱动 store.filtered，不分页）
// 区间类过滤统一「下界 至 上界 + 单位」的写法：任一端留空 = 该侧不限，两端都空 = 不启用。
// 住院剩余过滤语义见 lib/faction-war/rows.ts filterMembers 注释（不在院视为剩余 0 分钟，正常成员不会被上界过滤排除）。
// 地区筛选：桌面入口是分布条胶囊（RegionStats.vue 单选）；移动档入口在抽屉「地区」区——
// 同一 filters.region 字段，手机上分布条由 targets.css 隐藏（≤719 它要占掉近一屏高度）。
// 移动档（§6.4 G5）：桌面工具条与移动筛选行双 DOM 共存（CSS 断点切换，无 JS 测量），
// 抽屉内控件直接绑 store（无草稿态），激活条件 chips 可单独移除。
// 排序（2026-12-07）：卡片化后手机端无表头，排序入口收进抽屉「排序」区（下拉 + 升降），
// 直绑 store 三态 sort；当前排序以 chip 展示（点掉回默认序），重置按钮不碰它（展示偏好）。
import { computed, ref } from 'vue';
import { useFactionWarStore } from '../../lib/stores/factionWar';
import { debounce } from '../../lib/utils/async';
import { LOCATION_LABEL, LOCATION_OPTIONS, REGION_UNKNOWN, makeDefaultFilters, regionKey, regionName, type Location, type OnlineState, type Region } from '../../lib/faction-war';
import AppModal from '../../components/AppModal.vue';

const st = useFactionWarStore();
const sheetOpen = ref(false);

/** 位置三态释义（官方 UserStatusStateEnum；飞行中不给落地时间，所以只能按「在飞机上/已落地」判） */
const LOC_TIP: Record<Location, string> = {
  town: '在 Torn 城内，含城内医院/监狱（status.state = Okay/Hospital/Jail 等）',
  flying: '在飞机上（status.state = Traveling）；官方不给落地时间，落地后下一次刷新才变成本地状态',
  abroad: '已在海外国家（status.state = Abroad，或 state = Hospital 但状态文本指明海外医院）',
};

const HOSP_TIP = '住院剩余分钟区间（含两端，留空 = 该侧不限）。\n不在院（正常）视为剩余 0 分钟参与比较：只填上界 / 0 至 N 会同时包含正常成员；只填下界 N>0 只命中住院中剩余 ≥ N 的成员\n例：0 至 4 = 4 分钟内出院 + 正常成员（现在就能打）；60 至 留空 = 还要躺 1 小时以上';
const FF_TIP = 'FF Scouter 估算（上限 3）：≥3 = 满 FF 高尊重目标，低 FF = 弱目标；留空 = 不限';

/** 地区区释义（与 RegionStats 的 STRIP_TIP 同语义；文案就地维护，避免跨组件导出 UI 字符串） */
const REGION_TIP = '点击地区 = 只看该地区的成员（单选；再点一次取消 = 看全部）。\n人数是其它筛选条件下的全局分布，不随所选地区变化。\n已在某地、正飞往该地、在医院住院的成员算同一地区。';

const ONLINE_LABEL: Record<OnlineState, string> = { Online: '在线', Idle: '闲置', Offline: '离线' };

/** 排序字段中文名（chip 文案用；与表头 label 同口径，SortKey 见 lib/faction-war/types.ts） */
const SORT_LABEL: Record<string, string> = {
  hospitalUntil: '出院', bs: 'BS', ff: 'FF', level: 'Lv', lastActionTs: '最后行动', online: '在线', name: '名字',
};
const SORT_TIP = '与桌面表头点击同源：换字段重置为升序，无数据成员恒排最后；选「默认序」恢复（在院优先按出院时间，不在院按 XID）';

// 搜索防抖（EmployeesFilterBar 同款 300ms）
const pushQ = debounce((v: string) => { st.filters.q = v; }, 300);
function onSearch(e: Event) { pushQ((e.target as HTMLInputElement).value); }

function toggleOnline(v: OnlineState) {
  const arr = st.filters.online;
  const i = arr.indexOf(v);
  if (i >= 0) arr.splice(i, 1); else arr.push(v);
}
function toggleLocation(v: Location) {
  const arr = st.filters.locations;
  const i = arr.indexOf(v);
  if (i >= 0) arr.splice(i, 1); else arr.push(v);
}

/** 地区单选开关（RegionStats.toggle 同款）：点没选中的 = 选它；点已选中的 = 取消（看全部） */
function toggleRegion(region: Region | null) {
  const key = regionKey(region);
  st.filters.region = st.filters.region === key ? null : key;
}

/** 抽屉排序下拉：空值 = 回默认序；换字段重置为升序（store.toggleSort 同语义，直接写三态状态） */
function onSortKey(e: Event) {
  const v = (e.target as HTMLSelectElement).value;
  if (!v) { st.sort.key = null; st.sort.dir = 0; return; }
  if (st.sort.key !== v) { st.sort.key = v; st.sort.dir = 1; }
}

/** 升 ⇄ 降（回默认走下拉选「默认序」或点掉排序 chip） */
function toggleDir() {
  st.sort.dir = st.sort.dir === 1 ? 2 : 1;
}

/** 可空数字过滤器统一处理：空/非法 → null（该侧不限） */
function onNum(key: 'hospMin' | 'hospMax' | 'ffMin' | 'ffMax' | 'levelMin' | 'levelMax' | 'bsMin' | 'bsMax', e: Event) {
  const raw = (e.target as HTMLInputElement).value.trim();
  const n = Number(raw);
  (st.filters)[key] = raw !== '' && Number.isFinite(n) ? n : null;
}

/* ── 激活条件 chips（移动档徽标与可移除项的唯一来源）────────── */
const activeChips = computed(() => {
  const f = st.filters;
  const chips: { key: string; label: string }[] = [];
  for (const o of f.online) chips.push({ key: `online:${o}`, label: `在线：${ONLINE_LABEL[o]}` });
  for (const loc of f.locations) chips.push({ key: `loc:${loc}`, label: `位置：${LOCATION_LABEL[loc]}` });
  if (f.region != null) chips.push({ key: 'region', label: `地区：${f.region === REGION_UNKNOWN ? '认不出国家' : regionName(f.region)}` });
  if (f.hospMin != null || f.hospMax != null) chips.push({ key: 'hosp', label: `住院剩余 ${rangeLabel(f.hospMin, f.hospMax)} 分钟` });
  if (f.ffMin != null || f.ffMax != null) chips.push({ key: 'ff', label: `FF ${rangeLabel(f.ffMin, f.ffMax)}` });
  if (f.levelMin != null || f.levelMax != null) chips.push({ key: 'level', label: `Lv ${rangeLabel(f.levelMin, f.levelMax)}` });
  if (f.bsMin != null || f.bsMax != null) chips.push({ key: 'bs', label: `BS ${rangeLabel(f.bsMin, f.bsMax)}` });
  if (f.revivableOnly) chips.push({ key: 'rev', label: '可复活' });
  if (f.showNoData) chips.push({ key: 'nodata', label: '未收录' });
  // store 初始三态就是 出院+升序，而 sortMembers 的 hospitalUntil 分支与 defaultOrder 同序——
  // 这个组合等价「默认序」，不是用户主动排的，不弹 chip（否则页面一打开就挂着「排序：出院 升」）
  const isDefaultSort = st.sort.key === 'hospitalUntil' && st.sort.dir === 1;
  if (st.sort.key && !isDefaultSort) chips.push({ key: 'sort', label: `排序：${SORT_LABEL[st.sort.key] ?? st.sort.key} ${st.sort.dir === 1 ? '升' : '降'}` });
  return chips;
});

/** 区间 chip 的文案：只下界 = ≥x，只上界 = ≤x，两端 = x~y */
function rangeLabel(min: number | null, max: number | null): string {
  if (min != null && max != null) return `${min}~${max}`;
  if (min != null) return `≥${min}`;
  return `≤${max}`;
}

/** 点掉一枚 chip = 清掉对应条件（区间两端一起清） */
function removeChip(key: string) {
  const f = st.filters;
  if (key.startsWith('online:')) { toggleOnline(key.slice(7) as OnlineState); return; }
  if (key.startsWith('loc:')) { toggleLocation(key.slice(4) as Location); return; }
  if (key === 'region') { f.region = null; return; }
  if (key === 'hosp') { f.hospMin = null; f.hospMax = null; return; }
  if (key === 'ff') { f.ffMin = null; f.ffMax = null; return; }
  if (key === 'level') { f.levelMin = null; f.levelMax = null; return; }
  if (key === 'bs') { f.bsMin = null; f.bsMax = null; return; }
  if (key === 'rev') { f.revivableOnly = false; return; }
  if (key === 'nodata') { f.showNoData = false; return; }
  if (key === 'sort') { st.sort.key = null; st.sort.dir = 0; }
}

/** 重置全部过滤条件（含地区——移动档它是抽屉的一部分；分组开关 / 排序不动——展示偏好非过滤条件） */
function resetAll() {
  pushQ.cancel();   // 先撤掉 pending 的搜索词，否则它会在重置后把旧 q 写回（300ms 窗口）
  Object.assign(st.filters, makeDefaultFilters());
}
</script>
