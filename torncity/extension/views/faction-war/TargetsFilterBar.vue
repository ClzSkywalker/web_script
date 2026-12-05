<template>
  <div class="toolbar">
    <input class="in" :value="st.filters.q" placeholder="搜索名字/XID" style="width:130px" @input="onSearch">
    <span class="dim">在线</span>
    <label class="tgt-f"><input type="checkbox" :checked="st.filters.online.includes('Online')" @change="toggleOnline('Online')">在线</label>
    <label class="tgt-f"><input type="checkbox" :checked="st.filters.online.includes('Idle')" @change="toggleOnline('Idle')">闲置</label>
    <label class="tgt-f"><input type="checkbox" :checked="st.filters.online.includes('Offline')" @change="toggleOnline('Offline')">离线</label>
    <span class="dim">位置</span>
    <label v-for="loc in LOCATION_OPTIONS" :key="loc" class="tgt-f" :title="LOC_TIP[loc]">
      <input type="checkbox" :checked="st.filters.locations.includes(loc)" @change="toggleLocation(loc)">{{ LOCATION_LABEL[loc] }}
    </label>
    <span class="dim" :title="REGION_TIP">地区</span>
    <select class="in" style="width:132px" :value="st.filters.region ?? ''" :title="REGION_TIP" @change="onRegion">
      <option value="">不限</option>
      <option v-for="rg in REGIONS" :key="rg" :value="rg">{{ REGION_LABEL[rg] }}</option>
    </select>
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
</template>

<script setup lang="ts">
// 过滤工具条（需求 §4，条件全部可叠加；改动直接驱动 store.filtered，不分页）
// 区间类过滤统一「下界 至 上界 + 单位」的写法：任一端留空 = 该侧不限，两端都空 = 不启用。
// 住院剩余过滤语义见 lib/faction-war/rows.ts filterMembers 注释（冰蛙同款：启用后仅显示住院中的成员）。
import { useFactionWarStore } from '../../lib/stores/factionWar';
import { debounce } from '../../lib/utils/async';
import { LOCATION_LABEL, LOCATION_OPTIONS, REGIONS, REGION_LABEL, type Location, type OnlineState, type Region } from '../../lib/faction-war';

const st = useFactionWarStore();

/** 位置三态释义（官方 UserStatusStateEnum；飞行中不给落地时间，所以只能按「在飞机上/已落地」判） */
const LOC_TIP: Record<Location, string> = {
  town: '在 Torn 城内，含城内医院/监狱（status.state = Okay/Hospital/Jail 等）',
  flying: '在飞机上（status.state = Traveling）；官方不给落地时间，落地后下一次刷新才变成本地状态',
  abroad: '已在海外国家（status.state = Abroad，或 state = Hospital 但状态文本指明海外医院）',
};

const REGION_TIP = '成员「人在 / 正飞往 / 住院」所在的目的地，按官方状态文本里的国家名识别。\n例：选「开曼群岛」= 已在开曼 + 正飞往开曼 + 在开曼医院住院的成员。\n与「位置」叠加：再勾「飞行中」就只剩飞往该地区的人。\n海外但状态文本认不出国家的成员，不会出现在任何地区下。';

const HOSP_TIP = '住院剩余分钟区间（含两端，留空 = 该侧不限）。\n启用后只显示「住院中」且剩余时间落在区间内的成员（不在院成员会被本过滤隐藏）\n例：0 至 5 = 5 分钟内出院（可以直接打）；60 至 留空 = 还要躺 1 小时以上';
const FF_TIP = 'FF Scouter 估算（上限 3）：≥3 = 满 FF 高尊重目标，低 FF = 弱目标；留空 = 不限';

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
function onRegion(e: Event) {
  const v = (e.target as HTMLSelectElement).value;
  st.filters.region = v ? (v as Region) : null;
}

/** 可空数字过滤器统一处理：空/非法 → null（该侧不限） */
function onNum(key: 'hospMin' | 'hospMax' | 'ffMin' | 'ffMax' | 'levelMin' | 'levelMax' | 'bsMin' | 'bsMax', e: Event) {
  const raw = (e.target as HTMLInputElement).value.trim();
  const n = Number(raw);
  (st.filters)[key] = raw !== '' && Number.isFinite(n) ? n : null;
}
</script>
