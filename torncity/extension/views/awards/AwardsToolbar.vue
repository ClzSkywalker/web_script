<template>
  <!-- 桌面工具条（需求 §7.4 / D8 原样；≤719px 由 awards.css 的 .aw-desk 隐藏） -->
  <div class="aw-toolbar aw-desk">
    <div class="tb-row">
      <div class="tabs">
        <button :class="{ active: st.kind === 'honor' }" @click="st.setKind('honor')">
          荣誉<span class="cnt">{{ s.honorGot }}/{{ s.honorAll }}</span>
        </button>
        <button :class="{ active: st.kind === 'medal' }" @click="st.setKind('medal')">
          奖章<span class="cnt">{{ s.medalGot }}/{{ s.medalAll }}</span>
        </button>
      </div>

      <div class="dd" :class="{ open: menuOpen === 'state' }">
        <!-- .stop 必须加：否则本次点击冒泡到 document 的 closeMenus，菜单刚打开就被同一个事件关掉 -->
        <button :class="{ on: st.filters.states.size > 0 }" @click.stop="toggleMenu('state')">
          状态{{ cnt(statesN) }}<span class="caret">▾</span>
        </button>
        <div class="dd-menu" @click.stop>
          <label v-for="sOpt in STATES" :key="sOpt.k">
            <input type="checkbox" :checked="st.filters.states.has(sOpt.k)" @change="toggleState(sOpt.k)">
            {{ sOpt.zh }}
          </label>
        </div>
      </div>

      <div class="dd" :class="{ open: menuOpen === 'rarity' }">
        <button :class="{ on: st.filters.rarities.size > 0 }" @click.stop="toggleMenu('rarity')">
          稀有度{{ cnt(raritiesN) }}<span class="caret">▾</span>
        </button>
        <div class="dd-menu" @click.stop>
          <label v-for="r in RARITIES" :key="r.lv">
            <input type="checkbox" :checked="st.filters.rarities.has(r.lv)" @change="toggleRarity(r.lv)">
            {{ r.zh }}
          </label>
        </div>
      </div>

      <div class="search">
        <input v-model="st.filters.q" placeholder="搜索中/英文名称或达成条件…">
      </div>

      <div class="spacer"></div>

      <div class="sortseg">
        <button :class="{ active: st.sortMode === 'group' }" @click="st.setSort('group')">按状态</button>
        <button :class="{ active: st.sortMode === 'rarity' }" @click="st.setSort('rarity')">按稀有度</button>
      </div>

      <button class="btn primary" :disabled="st.refreshing" @click="st.refreshProgress()">
        {{ st.refreshing ? `刷新中 ${st.step.done}/${st.step.total}…（点此取消）` : '⟳ 刷新进度' }}
      </button>
    </div>

    <CategoryBar />

    <div v-if="chips.length" class="chipbar">
      <span v-for="c in chips" :key="c.key" class="chip">{{ c.label }} <b @click="c.clear">×</b></span>
    </div>
    <div v-if="st.dataState === 'partial'" class="chipbar">
      <span class="chip warn">
        {{ st.failedCats.length }} 个类别获取失败
        <button class="btn aw-retry" @click="st.retryFailedCats()">重试</button>
      </span>
    </div>
  </div>

  <!-- ── 移动档筛选（UI布局规范 §6.4 G5，帮派战 TargetsFilterBar 同款双 DOM 模式）──────────
       ≤719px：荣誉/奖章 tabs 与刷新保留行内；状态/稀有度/排序/类别收进「筛选」底部抽屉
       （AppModal ≤719 自动贴底 sheet），抽屉内控件直接绑 store（无草稿态，改一个条件列表立即变）；
       已激活条件（含类别）显示为可点掉的 chips，按钮徽标 = 条件数。桌面/窄窗口不受影响 -->
  <div class="aw-mob">
    <div class="aw-mob-row">
      <div class="aw-mob-tabs">
        <button :class="{ active: st.kind === 'honor' }" @click="st.setKind('honor')">
          荣誉<span class="cnt">{{ s.honorGot }}/{{ s.honorAll }}</span>
        </button>
        <button :class="{ active: st.kind === 'medal' }" @click="st.setKind('medal')">
          奖章<span class="cnt">{{ s.medalGot }}/{{ s.medalAll }}</span>
        </button>
      </div>
      <span class="aw-mob-spacer"></span>
      <button class="btn" :disabled="st.refreshing" @click="st.refreshProgress()">
        {{ st.refreshing ? `${st.step.done}/${st.step.total}…` : '⟳ 刷新' }}
      </button>
    </div>

    <div class="aw-mob-row">
      <button class="btn aw-mob-filter" @click="sheetOpen = true">
        ☰ 筛选<span v-if="mobChips.length" class="aw-mob-cnt">{{ mobChips.length }}</span>
      </button>
      <input v-model="st.filters.q" class="in aw-mob-q" placeholder="搜索名称或条件…">
    </div>

    <div v-if="mobChips.length" class="aw-mob-chips">
      <span v-for="c in mobChips" :key="c.key" class="chip">{{ c.label }} <b @click="c.clear">×</b></span>
    </div>
    <div v-if="st.dataState === 'partial'" class="aw-mob-chips">
      <span class="chip warn">
        {{ st.failedCats.length }} 个类别获取失败
        <button class="btn aw-retry" @click="st.retryFailedCats()">重试</button>
      </span>
    </div>

    <AppModal :open="sheetOpen" width="420px" @close="sheetOpen = false">
      <div class="aw-sheet">
        <div class="aw-sheet-h">筛选<button class="aw-sheet-x" @click="sheetOpen = false">×</button></div>
        <div class="aw-sheet-b">
          <div class="aw-sec">
            <div class="aw-sec-t">类别</div>
            <CategoryBar />
          </div>
          <div class="aw-sec">
            <div class="aw-sec-t">状态</div>
            <div class="aw-sec-c">
              <label v-for="sOpt in STATES" :key="sOpt.k">
                <input type="checkbox" :checked="st.filters.states.has(sOpt.k)" @change="toggleState(sOpt.k)">
                {{ sOpt.zh }}
              </label>
            </div>
          </div>
          <div class="aw-sec">
            <div class="aw-sec-t">稀有度</div>
            <div class="aw-sec-c">
              <label v-for="r in RARITIES" :key="r.lv">
                <input type="checkbox" :checked="st.filters.rarities.has(r.lv)" @change="toggleRarity(r.lv)">
                {{ r.zh }}
              </label>
            </div>
          </div>
          <div class="aw-sec">
            <div class="aw-sec-t">排序</div>
            <div class="aw-mob-seg">
              <button :class="{ active: st.sortMode === 'group' }" @click="st.setSort('group')">按状态</button>
              <button :class="{ active: st.sortMode === 'rarity' }" @click="st.setSort('rarity')">按稀有度</button>
            </div>
          </div>
        </div>
        <div class="aw-sheet-f">
          <button class="btn" @click="st.clearFilters()">重置</button>
          <button class="btn primary" @click="sheetOpen = false">完成</button>
        </div>
      </div>
    </AppModal>
  </div>
</template>

<script setup lang="ts">
// 工具条（需求 §7.4 / D8）：类型 tab + 状态/稀有度多选下拉 + 搜索 + 排序切换 + 刷新（n/25、可取消）。
// 类别不在下拉里——独立按钮条 CategoryBar（一级导航）。
// 移动档（UI布局规范 §6.4 G5，2026-12-07）：桌面工具条与移动筛选行双 DOM 共存（CSS 断点切换，
// 无 JS 测量），状态/稀有度/排序/类别收进底部抽屉；抽屉控件直接绑 store（无草稿态）。
import { computed, onBeforeUnmount, ref } from 'vue';
import { STATE_ZH, catZh } from '../../lib/awards';
import type { AwardState } from '../../lib/awards';
import { useAwardsStore } from '../../lib/stores/awards';
import AppModal from '../../components/AppModal.vue';
import CategoryBar from './CategoryBar.vue';

const st = useAwardsStore();
// 响应性关键：必须经 computed 读——`const s = st.summary` 是快照捕获，roster 回来后数字不更新
const s = computed(() => st.summary);
const menuOpen = ref<'state' | 'rarity' | null>(null);
const sheetOpen = ref(false);
let docListener = false;

const STATES: { k: AwardState; zh: string }[] = [
  { k: 'unlocked', zh: STATE_ZH.unlocked },
  { k: 'inprog', zh: STATE_ZH.inprog },
  { k: 'noprog', zh: STATE_ZH.noprog },
];
// 7 档稀有度（1 极其稀有 … 7 非常常见）+ 未知（0）排末尾
const RARITIES = [1, 2, 3, 4, 5, 6, 7, 0].map((lv) => ({ lv, zh: rarityZhOf(lv) }));

function rarityZhOf(lv: number): string {
  const all = ['极其稀有', '非常稀有', '稀有', '有限', '不常见', '常见', '非常常见'];
  return all[lv - 1] ?? '未知';
}

const statesN = computed(() => st.filters.states.size);
const raritiesN = computed(() => st.filters.rarities.size);
const cnt = (n: number) => (n ? `(${n}) ` : '');

function toggleMenu(which: 'state' | 'rarity') {
  const was = menuOpen.value;
  menuOpen.value = null;
  if (!was) {
    menuOpen.value = which;
    if (!docListener) {
      document.addEventListener('click', closeMenus);
      docListener = true;
    }
  }
}
function closeMenus() { menuOpen.value = null; }
onBeforeUnmount(() => document.removeEventListener('click', closeMenus));

function toggleState(k: AwardState) {
  if (st.filters.states.has(k)) st.filters.states.delete(k);
  else st.filters.states.add(k);
}
function toggleRarity(lv: number) {
  if (st.filters.rarities.has(lv)) st.filters.rarities.delete(lv);
  else st.filters.rarities.add(lv);
}

const chips = computed(() => {
  const out: { key: string; label: string; clear: () => void }[] = [];
  for (const s of st.filters.states) {
    out.push({ key: `s-${s}`, label: `状态:${STATE_ZH[s]}`, clear: () => toggleState(s) });
  }
  for (const r of st.filters.rarities) {
    out.push({ key: `r-${r}`, label: `稀有度:${rarityZhOf(r)}`, clear: () => toggleRarity(r) });
  }
  return out;
});

// 移动档 chips = 状态/稀有度 + 类别（类别条收进抽屉后，手机上靠这枚 chip 看当前类别 / 一键回「全部」）
const mobChips = computed(() => {
  const out = [...chips.value];
  if (st.cat !== 'all') {
    out.push({ key: 'cat', label: `类别:${catZh(st.kind, st.cat)}`, clear: () => st.setCat('all') });
  }
  return out;
});
</script>
