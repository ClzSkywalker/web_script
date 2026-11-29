<template>
  <div class="toolbar">
    <input class="in" :value="st.filters.q" placeholder="搜索名字/XID" style="width:130px" @input="onSearch">
    <span class="dim">在线</span>
    <label class="tgt-f"><input type="checkbox" :checked="st.filters.online.includes('Online')" @change="toggleOnline('Online')">在线</label>
    <label class="tgt-f"><input type="checkbox" :checked="st.filters.online.includes('Idle')" @change="toggleOnline('Idle')">闲置</label>
    <label class="tgt-f"><input type="checkbox" :checked="st.filters.online.includes('Offline')" @change="toggleOnline('Offline')">离线</label>
    <span class="dim">位置</span>
    <label class="tgt-f"><input type="checkbox" :checked="st.filters.locations.includes('town')" @change="toggleLocation('town')">城内</label>
    <label class="tgt-f"><input type="checkbox" :checked="st.filters.locations.includes('outside')" @change="toggleLocation('outside')">城外</label>

    <span class="dim" :title="HOSP_TIP">住院剩余</span>
    <select v-model="st.filters.hospOp" class="in" style="width:54px" :title="HOSP_TIP">
      <option value="<">＜</option>
      <option value=">">＞</option>
    </select>
    <input class="in" type="number" min="0" step="1" style="width:62px"
      :value="st.filters.hospMin" :title="HOSP_TIP" @input="onHospMin($event)">
    <span class="dim">分钟</span>

    <span class="dim" title="FF Scouter 估算（上限 3）：≥3 = 满 FF 高尊重目标，低 FF = 弱目标">FF</span>
    <input class="in" type="number" min="0" max="3" step="0.1" style="width:56px"
      placeholder="≥" :value="st.filters.ffMin" @input="onNum('ffMin', $event)">
    <input class="in" type="number" min="0" max="3" step="0.1" style="width:56px"
      placeholder="＜" :value="st.filters.ffMax" @input="onNum('ffMax', $event)">

    <span class="dim">Lv</span>
    <input class="in" type="number" style="width:56px" placeholder="min" :value="st.filters.levelMin" @input="onNum('levelMin', $event)">
    <input class="in" type="number" style="width:56px" placeholder="max" :value="st.filters.levelMax" @input="onNum('levelMax', $event)">

    <span class="dim">BS</span>
    <input class="in" type="number" style="width:88px" placeholder="min" :value="st.filters.bsMin" @input="onNum('bsMin', $event)">
    <input class="in" type="number" style="width:88px" placeholder="max" :value="st.filters.bsMax" @input="onNum('bsMax', $event)">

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
// 过滤工具条（需求 §4，条件全部可叠加；改动经 store filters → 自动回第 1 页）
// 住院剩余过滤语义见 lib/faction-war/rows.ts filterMembers 注释（冰蛙同款：启用后仅显示住院中的成员）。
import { useFactionWarStore } from '../../lib/stores/factionWar';
import { debounce } from '../../lib/utils/async';

const st = useFactionWarStore();

const HOSP_TIP = '分钟阈值，0 = 不过滤。\n启用后只显示「住院中」且剩余时间满足比较的成员（冰蛙宝鉴同款语义；不在院成员会被本过滤隐藏）\n剩余 ＜5 分钟 = 即将出院可打；＞5 分钟 = 还要躺很久';

// 搜索防抖（EmployeesFilterBar 同款 300ms）
const pushQ = debounce((v: string) => { st.filters.q = v; }, 300);
function onSearch(e: Event) { pushQ((e.target as HTMLInputElement).value); }

function toggleOnline(v: 'Online' | 'Idle' | 'Offline') {
  const arr = st.filters.online;
  const i = arr.indexOf(v);
  if (i >= 0) arr.splice(i, 1); else arr.push(v);
}
function toggleLocation(v: 'town' | 'outside') {
  const arr = st.filters.locations;
  const i = arr.indexOf(v);
  if (i >= 0) arr.splice(i, 1); else arr.push(v);
}

function onHospMin(e: Event) {
  const n = Number((e.target as HTMLInputElement).value);
  st.filters.hospMin = Number.isFinite(n) && n > 0 ? n : 0;
}

/** 可空数字过滤器统一处理：空/非法 → null（不限） */
function onNum(key: 'ffMin' | 'ffMax' | 'levelMin' | 'levelMax' | 'bsMin' | 'bsMax', e: Event) {
  const raw = (e.target as HTMLInputElement).value.trim();
  const n = Number(raw);
  (st.filters)[key] = raw !== '' && Number.isFinite(n) ? n : null;
}
</script>
