<template>
  <header class="topbar">
    <div class="brand"><img class="brand-ico" src="/icon/128.png" alt=""><b>Torn 工作台</b></div>
    <div class="top-mid">
      <span class="dim" :class="{ hidden: !app.companyLine }">{{ app.companyLine }}</span>
      <span v-if="backup.overdue" class="badge b-yellow" title="已超过提醒阈值未自动备份" style="cursor:pointer" @click="router.push('/settings')">待备份</span>
      <span class="badge" :class="app.keyConfigured ? 'b-green' : 'b-gray'" title="API key 状态">
        {{ app.keyConfigured ? 'key 已配置' : '未配置' }}
      </span>
      <span class="dim" title="近 60 秒 API 用量（限速 100/分，弹窗与后台共享计数）">{{ app.apiUsage }}/100</span>
      <span v-if="app.rateWait" class="badge b-yellow" title="官方 API 返回限速（错误码 5），正在自动退避重试">
        限速 · {{ app.rateWait.sec }}s 后重试
      </span>
      <span class="dim">{{ app.updatedAt }}</span>
    </div>
    <div class="top-right">
      <button class="btn" title="强制刷新数据" :disabled="refreshing" @click="onRefresh">⟳ 刷新</button>
      <button class="btn" title="在新标签页打开" @click="openFull">⛶ 全屏</button>
      <button class="btn" title="设置" @click="router.push('/settings')">⚙</button>
    </div>
  </header>

  <div class="layout">
    <nav class="sidebar">
      <RouterLink to="/dashboard" class="nav-item" active-class="active"><span class="nav-ico">🏠</span><span class="nav-txt">仪表盘</span></RouterLink>
      <RouterLink to="/employees" class="nav-item" active-class="active"><span class="nav-ico">👷</span><span class="nav-txt">员工管理</span></RouterLink>
      <RouterLink to="/finance" class="nav-item" active-class="active"><span class="nav-ico">📊</span><span class="nav-txt">经营数据</span></RouterLink>
      <RouterLink to="/targets" class="nav-item" active-class="active"><span class="nav-ico">⚔️</span><span class="nav-txt">帮派战</span></RouterLink>
      <RouterLink to="/training" class="nav-item" active-class="active"><span class="nav-ico">🏋️</span><span class="nav-txt">训练规划</span></RouterLink>
      <RouterLink to="/economy" class="nav-item" active-class="active"><span class="nav-ico">💰</span><span class="nav-txt">经济收益</span></RouterLink>
      <RouterLink to="/industry" class="nav-item" active-class="active"><span class="nav-ico">🏭</span><span class="nav-txt">行业分析</span></RouterLink>
      <RouterLink to="/settings" class="nav-item" active-class="active"><span class="nav-ico">⚙</span><span class="nav-txt">设置</span></RouterLink>
    </nav>
    <main class="content">
      <ToastHost />
      <RouterView />
    </main>
  </div>
</template>

<script setup lang="ts">
// AppShell：顶栏 + 侧栏 + 路由出口。替代旧 index.html + app.js + ui/router.js。
// 模式类与旧版一致：?mode=full → body.is-full；扩展弹窗环境 → html.is-popup（780×600 钳制）；本地预览两者皆非。
import { computed, onBeforeUnmount, onMounted } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import { browser } from '#imports';
import { useAppStore } from '../../lib/stores/app';
import { useDashboardStore } from '../../lib/stores/dashboard';
import { useEmployeesStore } from '../../lib/stores/employees';
import { useFinanceStore } from '../../lib/stores/finance';
import { useFactionWarStore } from '../../lib/stores/factionWar';
import { useTrainingStore } from '../../lib/stores/training';
import { useEconomyStore } from '../../lib/stores/economy';
import { useIndustryStore } from '../../lib/stores/industry';
import { useBackupStore } from '../../lib/stores/backup';
import { API } from '../../lib/core/api';
import ToastHost from '../../components/ToastHost.vue';

const app = useAppStore();
const route = useRoute();
const router = useRouter();
const dashboard = useDashboardStore();
const employees = useEmployeesStore();
const finance = useFinanceStore();
const factionWar = useFactionWarStore();
const training = useTrainingStore();
const economy = useEconomyStore();
const industry = useIndustryStore();
const backup = useBackupStore();

const refreshing = computed(() =>
  (route.name === 'employees' && employees.loading)
  || (route.name === 'dashboard' && dashboard.loading)
  || (route.name === 'targets' && factionWar.loading)
  || (route.name === 'training' && training.loading)
  || (route.name === 'economy' && economy.loading)
  || ((route.name === 'industry' || route.name === 'industryDetail') && industry.loading));

let usageTimer: ReturnType<typeof setInterval> | undefined;

onMounted(async () => {
  // 模式类（与 public/popup-boot.js 同源）：无 mode=full 即弹窗模式
  const isFull = new URLSearchParams(location.search).get('mode') === 'full';
  if (isFull) document.body.classList.add('is-full');
  // 与 public/popup-boot.js 同一判定：无 mode=full 即弹窗（boot 脚本已在首帧前加过 class，此处幂等兜底）
  if (!isFull) document.documentElement.classList.add('is-popup');

  app.hookRateLimit();                 // 全局限速横幅（各页共用，不再只挂员工页）

  // key 检查：无 key 强制去设置页（与旧 app.js 一致）
  const hasKey = !!(await API.getKey());
  app.setKeyBadge(hasKey);
  if (!hasKey) void router.replace('/settings');

  // 备份补漏（24h 节流，静默）+ 顶栏待备份提醒
  void backup.pageCatchup();

  // 顶栏 API 用量（1s）
  usageTimer = setInterval(() => app.refreshUsage(), 1000);
});
onBeforeUnmount(() => clearInterval(usageTimer));

function onRefresh() {
  // 旧版 Router.refresh()：仪表盘强刷公司数据；员工页重新拉数据；经营数据页重读本地+尝试补采；
  // 帮派战页强刷成员列表（保留已有 BS/FF）；设置页重绘（响应式下为 no-op）
  if (route.name === 'dashboard') void dashboard.refresh();
  else if (route.name === 'employees') void employees.refresh();
  else if (route.name === 'finance') void finance.refresh();
  else if (route.name === 'targets') void factionWar.refresh();
  else if (route.name === 'training') void training.refresh();
}

function openFull() {
  try {
    if (browser?.runtime?.getURL) {
      void browser.tabs.create({ url: browser.runtime.getURL('/popup.html?mode=full') });
      return;
    }
  } catch (_) { /* 非扩展环境走下方 fallback */ }
  const sep = location.href.includes('?') ? '&' : '?';
  window.open(location.href + sep + 'mode=full', '_blank');
}
</script>
