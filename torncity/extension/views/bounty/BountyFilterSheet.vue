<template>
  <!-- 移动档筛选工具行 + 底部抽屉（规范 §6.4 G5，照帮派战 TargetsFilterBar 模式）：
       桌面过滤条 .b-filter 由 bounty.css 在 ≤719px 隐藏，这里显示「☰ 筛选 + 激活 chips」，
       点开 AppModal（≤719 自动变底部 sheet）。抽屉内控件直绑 store（无草稿态，改一个条件列表立即变化），
       chips 可单独点掉；排序（表头在手机隐藏）与预设的入口也收进抽屉。 -->
  <div class="b-mob">
    <div class="b-mob-row">
      <button class="btn" type="button" @click="sheetOpen = true">☰ 筛选<span v-if="chipCount" class="b-count">{{ chipCount }}</span></button>
      <span class="dim b-mob-hint">条件改动即时生效</span>
    </div>
    <div v-if="chipCount" class="b-chips">
      <span v-for="c in chips" :key="c.key" class="b-chip2">
        {{ c.label }}<button type="button" class="b-chip2-x" :aria-label="`移除 ${c.label}`" @click="store.setFilter(c.patch)">×</button>
      </span>
      <span v-if="sortLabel" class="b-chip2">
        {{ sortLabel }}<button type="button" class="b-chip2-x" aria-label="移除排序" @click="emit('clear-sort')">×</button>
      </span>
    </div>

    <AppModal :open="sheetOpen" width="420px" @close="sheetOpen = false">
      <div class="b-sheet">
        <div class="b-sheet-h">筛选<button class="b-sheet-x" type="button" aria-label="关闭" @click="sheetOpen = false">×</button></div>
        <div class="b-sheet-b">
          <div class="b-sec">
            <div class="b-sec-t">基础 · 列表字段（0 请求）</div>
            <div class="b-num-row b-row">
              <span class="b-k">金额</span>
              <NumField :model-value="store.filter.amountMin" @update:model-value="(v) => store.setFilter({ amountMin: v })" />
              <span class="dim">~</span>
              <NumField :model-value="store.filter.amountMax" @update:model-value="(v) => store.setFilter({ amountMax: v })" />
            </div>
            <div class="b-num-row b-row">
              <span class="b-k">等级</span>
              <NumField :model-value="store.filter.levelMin" @update:model-value="(v) => store.setFilter({ levelMin: v })" />
              <span class="dim">~</span>
              <NumField :model-value="store.filter.levelMax" @update:model-value="(v) => store.setFilter({ levelMax: v })" />
            </div>
            <div class="b-num-row b-row">
              <span class="b-k">事由</span>
              <input class="in" :value="store.filter.reasonKeyword" placeholder="关键词" @input="(e) => store.setFilter({ reasonKeyword: (e.target as HTMLInputElement).value })">
            </div>
            <div class="b-num-row b-row">
              <span class="b-k">挂单</span>
              <select class="in" :value="store.filter.anonymity" @change="(e) => store.setFilter({ anonymity: (e.target as HTMLSelectElement).value as Anonymity })">
                <option value="any">全部</option>
                <option value="named">实名</option>
                <option value="anon">匿名</option>
              </select>
            </div>
            <div class="b-sec-c">
              <label class="b-chk"><input type="checkbox" :checked="store.filter.excludeExpired" @change="(e) => store.setFilter({ excludeExpired: (e.target as HTMLInputElement).checked })"><span>未过期</span></label>
              <label class="b-chk" :title="store.settings.myId == null ? '未设置自己的 id，无法排除（去下方「设置与说明」填我的 id）' : ''">
                <input type="checkbox" :checked="store.filter.excludeMine" :disabled="store.settings.myId == null" @change="(e) => store.setFilter({ excludeMine: (e.target as HTMLInputElement).checked })"><span>排除我挂的</span>
              </label>
            </div>
          </div>

          <div class="b-sec">
            <div class="b-sec-t">
              战力 / FF · 批量数据
              <span class="th-q" :data-tip="FF_TIP" :title="FF_TIP">?</span>
            </div>
            <div class="b-num-row b-row">
              <span class="b-k">战力</span>
              <NumField :model-value="store.filter.bsMin" @update:model-value="(v) => store.setFilter({ bsMin: v })" />
              <span class="dim">~</span>
              <NumField :model-value="store.filter.bsMax" @update:model-value="(v) => store.setFilter({ bsMax: v })" />
            </div>
            <div class="b-num-row b-row">
              <span class="b-k">FF</span>
              <NumField :model-value="store.filter.ffMin" @update:model-value="(v) => store.setFilter({ ffMin: v })" />
              <span class="dim">~</span>
              <NumField :model-value="store.filter.ffMax" @update:model-value="(v) => store.setFilter({ ffMax: v })" />
            </div>
            <div class="b-num-row b-row">
              <span class="b-k">数据</span>
              <select class="in" :value="store.filter.ffFilter" :title="FF_DATA_TIP" @change="(e) => store.setFilter({ ffFilter: (e.target as HTMLSelectElement).value as FfFilter })">
                <option value="any">全部</option>
                <option value="has">有数据</option>
                <option value="none">未收录</option>
              </select>
            </div>
          </div>

          <div class="b-sec">
            <div class="b-sec-t">
              状态 / 位置 · 逐人核验（1 请求/人）
              <span class="th-q" :data-tip="STATUS_TIP" :title="STATUS_TIP">?</span>
            </div>
            <div class="b-num-row b-row">
              <span class="b-k">状态</span>
              <select class="in" :value="store.filter.statusFilter" @change="(e) => store.setFilter({ statusFilter: (e.target as HTMLSelectElement).value as StatusFilter })">
                <option value="any">不限</option>
                <option value="attackable">只看可行动</option>
                <option value="excludeHospital">排除住院中</option>
                <option value="hospitalSoon">住院 ≤ N 分钟出院</option>
              </select>
              <NumField
                v-if="store.filter.statusFilter === 'hospitalSoon'"
                class="b-inline-num"
                :model-value="store.filter.hospitalWithinMin"
                suffix="分"
                @update:model-value="(v) => store.setFilter({ hospitalWithinMin: v })"
              />
            </div>
            <div class="b-num-row b-row">
              <span class="b-k">位置</span>
              <select class="in" :value="store.filter.locationFilter" @change="(e) => store.setFilter({ locationFilter: (e.target as HTMLSelectElement).value as LocationFilter })">
                <option value="any">不限</option>
                <option value="town">城内</option>
                <option value="flying">飞行中</option>
                <option value="abroad">海外</option>
              </select>
            </div>
            <div class="b-num-row b-row" :title="CITY_TIP">
              <span class="b-k">城市</span>
              <select class="in" :value="''" @change="onAddRegion">
                <option value="" disabled>{{ store.filter.regions.length ? '添加…' : '不限' }}</option>
                <option v-for="r in regionOptions" :key="r.value" :value="r.value">{{ r.label }}</option>
              </select>
            </div>
            <div v-if="store.filter.regions.length" class="b-city-chips">
              <span v-for="r in store.filter.regions" :key="r" class="b-chip" :title="regionLabelOf(r)">
                {{ regionLabelOf(r) }}<button type="button" class="b-chip-x" :aria-label="`移除 ${regionLabelOf(r)}`" @click="removeRegion(r)">×</button>
              </span>
            </div>
          </div>

          <div class="b-sec">
            <div class="b-sec-t">
              排序
              <span class="th-q" :data-tip="SORT_TIP" :title="SORT_TIP">?</span>
            </div>
            <div class="b-sort-row">
              <select class="in" :value="sortKey ?? ''" @change="onSortKey">
                <option value="">默认序（最高单条赏金降序）</option>
                <option v-for="o in BOUNTY_SORT_OPTIONS" :key="o.key" :value="o.key">{{ o.label }}</option>
              </select>
              <button v-if="sortKey" type="button" class="btn b-sort-dir" @click="emit('toggle-dir')">{{ sortDir === 1 ? '↑ 升序' : '↓ 降序' }}</button>
            </div>
          </div>

          <div class="b-sec">
            <div class="b-sec-t">预设</div>
            <div class="b-sort-row">
              <input v-model="presetName" class="in" placeholder="预设名称" @keydown.enter="savePreset">
              <button type="button" class="btn" @click="savePreset">保存</button>
            </div>
            <div v-for="p in store.presets" :key="p.id" class="b-preset-row">
              <span class="nm" :title="p.name">{{ p.name }}</span>
              <button type="button" class="btn" @click="store.applyPreset(p.id)">套用</button>
              <button type="button" class="btn" @click="store.deletePreset(p.id)">删除</button>
            </div>
            <div v-if="!store.presets.length" class="dim b-preset-empty">还没有预设：填名称保存当前全部过滤条件</div>
          </div>
        </div>
        <div class="b-sheet-f">
          <button class="btn" type="button" @click="store.resetFilter()">重置</button>
          <button class="btn btn-pri" type="button" @click="sheetOpen = false">完成</button>
        </div>
      </div>
    </AppModal>
  </div>
</template>

<script setup lang="ts">
// 悬赏看板 · 移动档筛选抽屉（≤719px；规范 §6.4 G5）。桌面过滤条不动。
// 排序是视图状态（useTriSort 在 BountyView），这里通过 props/emit 读写，与桌面表头同源。
import { computed, ref } from 'vue';
import { useBountyStore } from '../../lib/stores/bounty';
import {
  activeFilterChips, sortChipLabel, BOUNTY_SORT_OPTIONS,
  type Anonymity, type FfFilter, type LocationFilter, type StatusFilter,
} from '../../lib/bounty';
import { REGIONS, REGION_LABEL, REGION_UNKNOWN, regionName } from '../../lib/utils/regions';
import { toast } from '../../components/toast';
import AppModal from '../../components/AppModal.vue';
import NumField from '../headhunt/NumField.vue';

const props = defineProps<{ sortKey: string | null; sortDir: 0 | 1 | 2 }>();
const emit = defineEmits<{ 'sort-key': [key: string]; 'toggle-dir': []; 'clear-sort': [] }>();

const store = useBountyStore();
const sheetOpen = ref(false);
const presetName = ref('');

const chips = computed(() => activeFilterChips(store.filter));
const sortLabel = computed(() => sortChipLabel(props.sortKey, props.sortDir));
const chipCount = computed(() => chips.value.length + (sortLabel.value ? 1 : 0));

const FF_TIP = '战力 = bs_estimate（可直接写 1.2m / 50k）；FF = fair_fight。都是闭区间，两端都可留空（留空 = 该端不限）；未收录的人不参与范围匹配，要看他们用「数据」条件。';
const FF_DATA_TIP = '有数据 / 未收录（ffscouter 没收录该玩家时）';
const STATUS_TIP = '只看可行动 = Okay；排除住院中 = 非住院；住院 ≤ N 分钟 = 住院且剩余 ≤ N 分钟（N 未填按 10 分钟）。状态 / 位置 / 城市依赖逐人核验，未核验的目标在有这类条件时不显示。';
const CITY_TIP = '按所在 / 正飞往的城市过滤（可多选；海外认不出国家归为「认不出国家」）';
const SORT_TIP = '与桌面表头点击同源：换字段重置为升序；选「默认序」恢复最高单条赏金降序；当前排序会以 chip 显示，点掉回默认';

/* ── 城市（与桌面过滤条同源 lib/utils/regions） ── */
const regionOptions = [
  ...REGIONS.filter((r) => r !== 'Torn').map((r) => ({ value: r, label: REGION_LABEL[r] })),
  { value: REGION_UNKNOWN, label: '认不出国家' },
];
function regionLabelOf(v: string): string {
  return v === REGION_UNKNOWN ? '认不出国家' : regionName(v as never);
}
function onAddRegion(e: Event) {
  const v = (e.target as HTMLSelectElement).value;
  if (v && !store.filter.regions.includes(v)) store.setFilter({ regions: [...store.filter.regions, v] });
  (e.target as HTMLSelectElement).value = '';
}
function removeRegion(v: string) {
  store.setFilter({ regions: store.filter.regions.filter((x) => x !== v) });
}

function onSortKey(e: Event) {
  emit('sort-key', (e.target as HTMLSelectElement).value);
}

function savePreset() {
  const n = presetName.value.trim();
  if (!n) { toast('给预设起个名字'); return; }
  store.savePreset(n);
  presetName.value = '';
}
</script>
