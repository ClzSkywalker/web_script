<template>
  <header class="topbar">
    <button class="nav-toggle" title="打开导航" @click="navOpen = true">☰</button>
    <div class="brand"><img class="brand-ico" src="/icon/128.png" alt=""><b>Torn 工作台</b></div>
    <div class="top-mid">
      <span class="dim" :class="{ hidden: !app.companyLine }">{{ app.companyLine }}</span>
      <span v-if="backup.overdue" class="badge b-yellow" title="已超过提醒阈值未自动备份" style="cursor:pointer" @click="router.push('/settings')">待备份</span>
      <span v-if="backup.conflictCount" class="badge b-yellow" title="跨设备同步冲突待裁决" style="cursor:pointer" @click="router.push('/settings')">冲突 {{ backup.conflictCount }}</span>
      <span class="badge" :class="app.keyConfigured ? 'b-green' : 'b-gray'" title="API key 状态">
        {{ app.keyConfigured ? 'key 已配置' : '未配置' }}
      </span>
      <span
        class="dim"
        :class="{ warn: app.apiUsage >= rateCap }"
        :title="`近 60 秒真实请求数（弹窗与后台共享计数）。本扩展自压到 ${rateCap}/分，另 ${RATE_LIMIT_PER_MIN - rateCap} 次留给同账号其它工具；扫描时会稳定停在这个上限，说明正在按上限跑，不是卡住`"
      >{{ app.apiUsage }}/{{ rateCap }}</span>
      <span v-if="app.rateWait" class="badge b-yellow" title="官方 API 返回限速（错误码 5），正在自动退避重试">
        限速 · {{ app.rateWait.sec }}s 后重试
      </span>
      <span v-if="overview.stale" class="dim" title="已先显示上次的数据，正在向官方接口同步最新值">同步中…</span>
      <span v-else class="dim">{{ app.updatedAt }}</span>
    </div>
    <div class="top-right">
      <button class="btn" title="拉取当日官方日志（经济流水等）：按覆盖表只补缺口，无缺口不发请求" :disabled="logBusy" @click="onPullLogs">{{ logBusy ? '⇣ 拉取中…' : '⇣ 拉日志' }}</button>
      <button class="btn" title="立即执行一次云备份（WebDAV；未配置会提示）" :disabled="backup.running" @click="onCloudSync">{{ backup.running ? '☁ 同步中…' : '☁ 云同步' }}</button>
      <button class="btn" title="刷新当前页面的数据（向官方接口重新拉取本页数据）" :disabled="refreshing" @click="onRefresh">{{ refreshing ? '⟳ 同步中…' : '⟳ 更新数据' }}</button>
      <button v-if="!IS_PWA" class="btn tb-full" title="在新标签页打开" @click="openFull">⛶ 全屏</button>
      <button v-if="!IS_PWA" class="btn" title="独立标签页：按公司 ID 查询详情" @click="openCompanyLookup">公司查询</button>
      <button class="btn" title="设置" @click="router.push('/settings')">⚙</button>
    </div>
  </header>

  <!-- 本地数据库打不开（2026-12-12 Edge 159 升级事故）：不提示的话用户只会看到一堆空框 -->
  <div v-if="app.dbError" class="db-alert" role="alert">
    <b>本地数据库打不开</b>
    <span class="db-alert-txt">
      数据读写全部失败，<b>本次采集与设置都不会保存</b>（{{ app.dbError }}）。凭据不受影响，仍在本地。
      先彻底退出浏览器（任务管理器结束全部进程）再重开；仍失败就按设置页顶部的重建步骤处理。
    </span>
    <button class="btn" :disabled="dbRetrying" @click="retryDb">{{ dbRetrying ? '重试中…' : '重试连接' }}</button>
  </div>

  <PwaInstallBanner v-if="IS_PWA" />

  <div class="layout">
    <!-- 移动端抽屉导航（规范 §3.1）：同一个 .sidebar，≤719px 变 overlay 抽屉（layout.css），
         点遮罩/选中页面后收起。桌面与 720–960 窄窗口仍是常驻图标列 -->
    <div class="nav-scrim" :class="{ on: navOpen }" @click="navOpen = false"></div>
    <nav class="sidebar" :class="{ open: navOpen }">
      <div v-for="g in NAV_GROUPS" :key="g.title" class="nav-grp">
        <div class="nav-grp-t">{{ g.title }}</div>
        <RouterLink v-for="it in g.items" :key="it.to" :to="it.to" class="nav-item" active-class="active"
          @click="navOpen = false">
          <NavIcon :name="it.icon" /><span class="nav-txt">{{ it.label }}</span>
          <span v-if="it.to === '/watch' && watchHits > 0" class="nav-badge" :title="`${watchHits} 个目标当前符合监视条件`">{{ watchHits }}</span>
        </RouterLink>
      </div>
      <div class="nav-bottom">
        <RouterLink :to="NAV_SETTINGS.to" class="nav-item" active-class="active" @click="navOpen = false">
          <NavIcon :name="NAV_SETTINGS.icon" /><span class="nav-txt">{{ NAV_SETTINGS.label }}</span>
        </RouterLink>
      </div>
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
// PWA 构建（wxt build --mode pwa，docs/common/PWA-技术文档.md）没有弹窗形态，恒为全屏。
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import { browser } from '#imports';
import { useAppStore } from '../../lib/stores/app';
import { CONFIG } from '../../lib/core/config';
import { useDashboardStore } from '../../lib/stores/dashboard';
import { useOverviewStore } from '../../lib/stores/overview';
import { useEmployeesStore } from '../../lib/stores/employees';
import { useFinanceStore } from '../../lib/stores/finance';
import { useFactionWarStore } from '../../lib/stores/factionWar';
import { useTrainingStore } from '../../lib/stores/training';
import { useEconomyStore } from '../../lib/stores/economy';
import { useIndustryStore } from '../../lib/stores/industry';
import { useBackupStore } from '../../lib/stores/backup';
import { API } from '../../lib/core/api';
import { adoptCredentials, mirrorCredentials } from '../../lib/app/credentialsBackup';
import { triggerAlarmScanNow } from '../../lib/app/alarm';
import { poke as logHubPoke, refresh as logHubRefresh, getLogHubStatus } from '../../lib/loghub';
import { toast } from '../../components/toast';
import { NAV_GROUPS, NAV_SETTINGS } from '../../lib/ui/nav';
import { DB, getSetting } from '../../lib/core/db';
import { useWatchStore } from '../../lib/stores/watch';
import { useBountyStore } from '../../lib/stores/bounty';
import { useNpcLootStore } from '../../lib/stores/npcLoot';
import { initTapTip } from '../../lib/ui/taptip';
import ToastHost from '../../components/ToastHost.vue';
import NavIcon from '../../components/NavIcon.vue';
import PwaInstallBanner from '../../components/PwaInstallBanner.vue';

const app = useAppStore();
/** 侧栏「监视」徽标：轮询那一拍会把命中数写进 settings.watch.stats，这里只读，10s 对一次 */
const watchStore = useWatchStore();          // 只读，不 init：监视页自己会初始化并轮询
const bountyStore = useBountyStore();        // 只读，不 init：悬赏页自己会初始化
const npcLootStore = useNpcLootStore();      // 只读，不 init：NPC Loot 页自己会初始化
const watchHitsDb = ref(0);
/** 监视页开着时用 store 的实时值（改规则立即生效）；在别的页面就读后台写下的快照 */
const watchHits = computed(() => (watchStore.targets.length ? watchStore.hits : watchHitsDb.value));
let watchHitsTimer: ReturnType<typeof setInterval> | undefined;
async function refreshWatchHits() {
  try {
    const s = await getSetting<{ hits: number }>('watch.stats');
    watchHitsDb.value = Math.max(0, s?.hits ?? 0);
  } catch { /* 读不到就当 0 */ }
}
const route = useRoute();
const router = useRouter();
/** 移动端抽屉导航开关（≤719px，layout.css「抽屉导航」块）：选页/点遮罩后收起 */
const navOpen = ref(false);
watch(() => route.fullPath, () => { navOpen.value = false; });
/** 顶栏用量分母用自压上限（60），不是官方 100：其余额度留给同账号其它工具 */
const rateCap = CONFIG.RATE_LIMIT_SHARED_CAP;
const RATE_LIMIT_PER_MIN = CONFIG.RATE_LIMIT_PER_MIN;
const dashboard = useDashboardStore();
const overview = useOverviewStore();
const employees = useEmployeesStore();
const finance = useFinanceStore();
const factionWar = useFactionWarStore();
// 打开插件即请后台立刻扫一次提醒数据：刷新 alarm.live 实时快照（overview 状态卡 / 飞花站位条秒上屏靠它），
// 顺带唤醒 SW；提醒全关 / 无 key 时后台自行 no-op（非扩展环境 chromeApi 为 null 同样静默）
void triggerAlarmScanNow();
const training = useTrainingStore();
const economy = useEconomyStore();
const industry = useIndustryStore();
const backup = useBackupStore();

const refreshing = computed(() =>
  (route.name === 'employees' && employees.loading)
  || (route.name === 'overview' && (overview.loading || overview.refreshing))   // refresh 期置 refreshing，此前未消费 → 按钮无忙碌反馈（2026-12-07 修复）
  || (route.name === 'companyDashboard' && dashboard.loading)
  || (route.name === 'targets' && factionWar.loading)
  || (route.name === 'training' && training.loading)
  || (route.name === 'economy' && economy.loading)
  || (route.name === 'bounties' && bountyStore.loading)
  || (route.name === 'npcLoot' && npcLootStore.refreshing)
  || ((route.name === 'industry' || route.name === 'industryDetail') && industry.loading));

/** PWA 构建标识：扩展构建里是编译期常量 false，整段分支被裁掉，不产生代码 */
const IS_PWA = import.meta.env.MODE === 'pwa';

let usageTimer: ReturnType<typeof setInterval> | undefined;

onMounted(async () => {
  // 模式类（与 public/popup-boot.js 同源）：无 mode=full 即弹窗模式；PWA 构建恒为全屏
  const isFull = IS_PWA || new URLSearchParams(location.search).get('mode') === 'full';
  if (isFull) document.body.classList.add('is-full');
  // 与 public/popup-boot.js 同一判定：无 mode=full 即弹窗（boot 脚本已在首帧前加过 class，此处幂等兜底）
  if (!isFull) document.documentElement.classList.add('is-popup');

  app.hookRateLimit();                 // 全局限速横幅（各页共用，不再只挂员工页）

  // TapTip（规范 §3.3-2）：data-tip 点击委托，触屏可看字段释义（表头 ? 等，桌面点击同样可用）
  initTapTip();

  // 凭据随备份走：先从备份补本机缺的，再把当前值镜像回去（用户 2026-12-04 定）
  await adoptCredentials();
  void mirrorCredentials();

  // key 检查：无 key 强制去设置页（与旧 app.js 一致）
  const hasKey = !!(await API.getKey());
  app.setKeyBadge(hasKey);
  if (!hasKey) void router.replace('/settings');

  // 日志公共模块：开页轻触发（docs/common/日志公共模块-技术方案.md §4）
  // 任何页面 onMounted 补当日缺口，10 分钟节流 + 无缺口 0 请求（D2）；无 key 静默跳过
  if (hasKey) void logHubPoke().catch(() => { /* poke 失败不打扰页面，lastError 已记录 */ });

  // 备份补漏（24h 节流，静默）+ 顶栏待备份提醒
  void backup.pageCatchup();

  // 顶栏 API 用量：4s 一次（此前 1s = 常驻每秒读一次 chrome.storage.session，全屏页开一整天是
  // 8.6 万次读 + 8.6 万次响应式更新；倒计时精度对顶栏这个用途没有意义，见审核 F1）
  usageTimer = setInterval(() => app.refreshUsage(), 4000);

  // 侧栏「监视」徽标（命中数）：进页面读一次，之后 10s 对一次
  void refreshWatchHits();
  watchHitsTimer = setInterval(() => void refreshWatchHits(), 10_000);
});
onBeforeUnmount(() => {
  clearInterval(usageTimer);
  if (watchHitsTimer) clearInterval(watchHitsTimer);
});

function onRefresh() {
  // 日志公共模块：任何页面的 ⟳ 都顺带补当日缺口（§4 触发面；与路由分支的补采同区间 → 单飞合并，不重复发）
  void logHubRefresh('manual').catch(() => { /* lastError 已记录 */ });
  // 旧版 Router.refresh()：仪表盘强刷公司数据；员工页重新拉数据；经营数据页重读本地+尝试补采；
  // 帮派战页强刷成员列表（保留已有 BS/FF）；设置页重绘（响应式下为 no-op）
  if (route.name === 'overview') void overview.refresh();
  else if (route.name === 'companyDashboard') void dashboard.refresh();
  else if (route.name === 'employees') void employees.refresh();
  else if (route.name === 'finance') void finance.refresh();
  else if (route.name === 'targets') void factionWar.refresh();
  else if (route.name === 'training') void training.refresh();
  else if (route.name === 'bounties') void bountyStore.refreshNow();
  else if (route.name === 'npcLoot') void npcLootStore.refreshManual();
}

/** 顶栏「拉日志」：只补当日日志缺口，与「更新数据」（页面数据）分开，语义单一。
 *  忙碌态本地 ref：loghub 的 syncing 是模块级非响应式字段，页面需要时自行接进来。 */
const logBusy = ref(false);
async function onPullLogs() {
  if (logBusy.value || getLogHubStatus().syncing) return;   // 单飞已在跑，按钮直接短路
  logBusy.value = true;
  try {
    const r = await logHubRefresh('manual');
    if (r.stopped) toast(`日志拉取：本轮新增 ${r.saved} 条，但未拉完（撞页数上限），可稍后再点一次`, 'warning', 6000);
    else if (r.saved > 0) toast(`日志拉取完成：新增 ${r.saved} 条（${r.pages} 页）`, 'success');
    // 分清「没发请求」与「发了请求但没新日志」：只要覆盖末端早于现在就会发 1 页，说成「未发请求」是假话
    else if (r.pages === 0) toast('日志已是最新：无缺口，未发请求', 'info');
    else toast(`日志已是最新：查了 ${r.pages} 页，无新日志`, 'info');
  } catch (e) {
    toast('日志拉取失败：' + (e as Error).message, 'error', 5000);
  } finally {
    logBusy.value = false;
  }
}

/** 顶栏「云同步」：即 backup.autoNow（WebDAV 启用 = 云备份；未配置如实提示去设置页） */
function onCloudSync() {
  void backup.autoNow();
}

// —— 本地数据库打不开时的「重试连接」 ——
// 成功 = 整页重载：各 store 的模块级缓存与已渲染的旧值都不会自己刷新，重载是最省事且正确的路径
const dbRetrying = ref(false);
async function retryDb(): Promise<void> {
  dbRetrying.value = true;
  try {
    await DB.init();
    app.setDbError(null);
    location.reload();
  } catch (e) {
    toast('仍然打不开：' + ((e as Error)?.message || String(e)) + '（按提示彻底退出浏览器再重开）', 'error', 8000);
  } finally {
    dbRetrying.value = false;
  }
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

/** 独立标签页「公司查询」：按 ID 看单家公司，不占工作台侧栏 */
function openCompanyLookup(): void {
  try {
    if (browser?.runtime?.getURL) {
      void browser.tabs.create({ url: browser.runtime.getURL('/company.html') });
      return;
    }
  } catch (_) { /* 非扩展环境走下方 fallback */ }
  window.open('/company.html', '_blank');
}
</script>
