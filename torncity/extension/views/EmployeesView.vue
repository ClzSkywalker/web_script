<template>
  <div class="page emp-page">
    <!-- 骨架（首载） -->
    <div v-if="st.loading && !st.data" class="page-section card">
      <div class="panel-title">员工管理</div>
      <div class="dim" style="margin:4px 0 10px">⏳ {{ st.stage || '加载中…' }}</div>
      <div v-for="i in 8" :key="i" class="skel"><span style="width:92%"></span></div>
    </div>

    <template v-else>
      <!-- 限速/错误横幅（旧 renderBanner） -->
      <div v-if="app.rateWait" class="page-section">
        <div class="banner warn">API 限速，{{ app.rateWait.sec }} 秒后自动重试（已重试 {{ app.rateWait.retry }}/{{ app.rateWait.max }}）…</div>
      </div>
      <div v-if="st.error" class="page-section">
        <div class="banner" :class="st.data ? 'warn' : 'error'">
          【{{ kindText }}】 {{ st.error.message }} {{ st.data ? '（以下为已缓存数据）' : '' }}
        </div>
      </div>

      <template v-if="st.data">
        <!-- 非矿业公司提示（§8.9） -->
        <div v-if="typeBanner" class="page-section"><div class="banner warn">{{ typeBanner }}</div></div>

        <div v-if="!st.data.employees.length" class="page-section card dim">
          API 返回成功但公司没有任何员工数据。
        </div>

        <template v-else>
          <div class="page-section"><StaffingPanel @edit-staffing="editorOpen = true" /></div>
          <div class="page-section"><StaffingBenchmarkCard /></div>
          <div class="page-section"><SuggestionsCard /></div>
          <div class="page-section"><DiffCard /></div>
          <div class="page-section"><EmployeesFilterBar /></div>

          <template v-if="st.pos">
            <!-- 主数据区：填满视口剩余高度（布局契约 .page-primary） -->
            <div v-if="st.filtered.length" class="page-primary">
              <EmployeesTable :cols="COLS" :rows="pagedRows" :ctx="st.cellCtx"
                :sort-key="st.sort.key" :sort-dir="st.sort.dir" :tips="COL_TIPS" :open-id="st.open"
                @sort="st.toggleSort" @row-click="onRowClick">
                <template #th="{ col }">
                  <span v-if="col.key === 'xan' && st.xanProgress" class="dim"> {{ st.xanProgress.done }}/{{ st.xanProgress.total }}</span>
                </template>
                <template #detail="{ row }"><EmployeeDetail :row="row" /></template>
              </EmployeesTable>
            </div>
            <div v-if="st.filtered.length" class="page-footer">
              <Pager v-if="st.pages > 1" :page="pageModel" :pages="st.pages" :total="st.filtered.length"
                @update:page="st.page = $event" />
              <div class="dim" style="font-size:11px;margin-top:6px">
                ⚑ = 编制/特效岗位 · 着色规则：MAN/INT/END 显示「我的属性/岗位需求」，按 1.2×需求比（&lt;1 红 &lt;2 黄）· 参 &lt;100% 红 &lt;150% 黄 ·
                效薪比：绿 ≥公司均值 / 红 &lt;80% 均值（越高性价比越好） · 潜力：+X = 教育加成吃满后还能再涨的效能 ·
                <span title="任一条件即计红旗：① 参（拟合度）&lt;100% ② 药瘾 ≤-10 ③ 不活跃惩罚为负 ④ 风险=高（岗位天数&lt;10 + 1/≥2天未登录 +2/≥1天 +1 + 不活跃惩罚 +1，累计 ≥3）">红旗 = 参&lt;100% / 药瘾≥10 / 不活跃惩罚 / 风险=高</span>
                · 点击行查看效能分解与最优岗位 · 表头 ? 悬停看字段释义
              </div>
            </div>
            <div v-else class="page-section card dim">无匹配员工。</div>
          </template>
          <div v-else class="page-section">
            <div v-if="st.loading" class="card dim">⏳ 岗位定义获取中…（首次直连约 5 秒；缓存后瞬间加载）</div>
            <div v-else class="banner warn">岗位定义加载失败，无法计算拟合数据。</div>
          </div>
        </template>
      </template>

      <!-- 错误态 / 空闲态 -->
      <div v-else-if="st.error" class="page-section card" style="text-align:center;padding:1.5rem 1rem">
        <div class="dim" style="margin-bottom:10px">数据加载失败，请根据上方横幅提示处理。</div>
        <button class="btn btn-pri" @click="st.load({ force: true })">重试加载</button>
      </div>
      <div v-else class="page-section card" style="text-align:center;padding:2.5rem 1rem">
        <div style="font-size:15px;color:#fff;margin-bottom:6px">尚未加载公司数据</div>
        <div class="dim" style="margin-bottom:12px">点击下方按钮加载；若无响应请检查设置页 key 与网络（api.torn.com 直连较慢，走代理更快）。</div>
        <button class="btn btn-pri" @click="st.load({ force: true })">加载数据</button>
      </div>
    </template>

    <StaffingEditor v-model:open="editorOpen" />
  </div>
</template>

<script setup lang="ts">
// 员工管理页（旧 js/pages/employees.js 的视图层重组；数据编排全部在 employeesStore）
// 布局契约：顶部区块 = .page-section（自然高度）；表格 = .page-primary（填满剩余高度）；
//           分页+图例 = .page-footer（钉底）。重绘由响应式完成——旧版 scrollTop 补偿不再需要。
// 本页的主表地板比契约默认值高（.emp-page，见 employees.css）：顶部卡片展开时不让主表压回 240px。
// 岗位分布基准 / 分配建议 默认收起到只剩标题行（store.benchBodyOpen / sugOpen），把高度让给主表。
import { computed, onMounted, ref, watch } from 'vue';
import { useEmployeesStore } from '../lib/stores/employees';
import type { ApiErrorKind } from '../lib/core/config';
import type { ApiError } from '../lib/core/api';
import { CONFIG } from '../lib/core/config';
import EmployeesTable from './employees/EmployeesTable.vue';
import Pager from '../components/Pager.vue';
import StaffingPanel from './employees/StaffingPanel.vue';
import StaffingBenchmarkCard from './employees/StaffingBenchmarkCard.vue';
import SuggestionsCard from './employees/SuggestionsCard.vue';
import DiffCard from './employees/DiffCard.vue';
import EmployeesFilterBar from './employees/EmployeesFilterBar.vue';
import EmployeeDetail from './employees/EmployeeDetail.vue';
import StaffingEditor from './employees/StaffingEditor.vue';
import { COLS, COL_TIPS, PAGE_SIZE, type EmpRow } from '../lib/employees';
import { useAppStore } from '../lib/stores/app';

const st = useEmployeesStore();
const app = useAppStore();
const editorOpen = ref(false);

function onRowClick(r: EmpRow) { void st.toggleRow(r.id); }

/** 分页绑定（页码越界钳制在 pagedRows 内完成） */
const pageModel = computed({
  get: () => st.page,
  set: (v: number) => { st.page = v; },
});

// 进页首载 / 驻留超时回前台静默刷新（旧 onShow，需求 §8.7）
onMounted(() => {
  if (!st.data && !st.loading) void st.load();
  else if (st.data && Date.now() - st.updatedTs > CONFIG.AUTO_REFRESH_ON_SHOW_MS) void st.refresh();
});

// 错误类型 → 文案（旧 renderBanner kindText 表）。error 可能是 ApiError（带 kind）也可能是普通
// Error（IndexedDB/解析等非 API 路径）——kind 取不到时回退 message。
const kindText = computed(() => {
  const e = st.error;
  if (!e) return '';
  const map: Partial<Record<ApiErrorKind, string>> = {
    NO_KEY: '未配置 API key，请先到设置页配置 Full Access key',
    BAD_KEY: 'API key 无效，请到设置页重新配置',
    NO_ACCESS: '当前 key 无权查看该公司员工数据，请确认使用矿业公司 Director 账号的 Full Access key',
    RATE: 'API 限速退避中',
    NETWORK: '网络异常或超时：api.torn.com 直连较慢（本机实测约 5.5 秒/次）；若持续失败请检查网络或代理',
  };
  const kind = (e as Partial<ApiError>).kind;
  return (kind ? map[kind] : undefined) || e.message;
});

// 非矿业公司提示（旧 renderTypeBanner）
const typeBanner = computed(() => {
  const typeId = Number(st.data?.typeId) || null;
  if (!typeId || typeId === 38) return '';
  return `当前公司类型（ID ${typeId}）不在支持范围（v1 仅矿业公司），岗位表已按通用逻辑展示。`;
});

// 当前页切片（页码越界只做读侧钳制：computed 内禁止改状态，越界页码由筛选 watch 与本处钳制兜底）
const pagedRows = computed(() => {
  const all = st.filtered;
  if (!all.length) return [];
  const page = Math.min(st.page, st.pages);
  return st.pages > 1 ? all.slice((page - 1) * PAGE_SIZE, page * PAGE_SIZE) : all;
});

// 筛选变化回到第 1 页（旧各筛选动作行为）
watch(() => [st.filters.q, st.filters.red, st.diffOn], () => { st.page = 1; });
</script>
