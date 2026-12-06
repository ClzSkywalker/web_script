<template>
  <div v-if="hint" class="pwa-install" role="status">
    <div class="pwa-install-text"><b>{{ hint.title }}</b>{{ hint.body }}</div>
    <div class="pwa-install-actions">
      <button v-if="canInstall" class="btn btn-pri" :disabled="prompting" @click="install">
        {{ prompting ? '正在调起安装…' : '安装到桌面' }}
      </button>
      <button v-else-if="needReload" class="btn btn-pri" @click="reload">刷新页面</button>
      <button class="btn" @click="dismiss">知道了</button>
    </div>
  </div>
</template>

<script setup lang="ts">
// 安装提示条（仅 PWA 构建：App.vue 里用编译期常量 IS_PWA 控制挂载，扩展构建里整段不存在）。
// 安卓 Chrome 没有页面内的安装按钮，证书不被信任时连菜单里的「安装应用」都没有——用户看到的只是「一个普通网站」。
// 这里在能装时给一键安装，装不了时说明原因与修法。判定与文案是纯函数（lib/ui/pwaInstall.ts）；
// beforeinstallprompt 由入口页 head 里的同步脚本捕获（它派发得比 Vue 挂载还早），这里只取用。
import { computed, onBeforeUnmount, onMounted, ref } from 'vue';
import {
  INSTALLED_EVENT, INSTALLABLE_EVENT, PWA_INSTALL_STUCK_MS, classifyPwaInstall, isAndroidBrowser, isInstallPromptSpent,
  pwaInstallHint, pwaInstallStuckHint, readAppInstalled, readInstallPrompt, shouldHintInstallStuck,
  type InstallPromptEvent, type InstallPromptWindow, type PwaInstallStatus,
} from '../lib/ui/pwaInstall';

const status = ref<PwaInstallStatus>('pending');
const prompting = ref(false);
/** 点「知道了」后本次不再显示；只在内存里，重新打开页面会再提示（没装之前这条信息一直有效） */
const dismissed = ref(false);
/** 最近一次调过 prompt() 且浏览器受理了的安装事件。不放 ref：ref 会把事件对象包成响应式代理，就没法按同一性比较了 */
let acceptedEvent: InstallPromptEvent | null = null;
/** 用户点了「安装」且浏览器受理的时刻（performance.now()）；没点过、或用户已收起「没装完」的指引时为 null */
const acceptedAt = ref<number | null>(null);
/** 页面上这份安装事件已经用过，浏览器没有再派发新的（再点「安装到桌面」不会弹安装框） */
const spent = ref(false);
/** 点了「安装」却迟迟没装完（仅安卓）：提示条换成处置指引 */
const stuck = ref(false);

const runtime = window as unknown as InstallPromptWindow;
function refresh(): void {
  status.value = classifyPwaInstall({
    standalone: window.matchMedia('(display-mode: standalone)').matches || (navigator as { standalone?: boolean }).standalone === true,
    appInstalled: readAppInstalled(runtime),
    promptCaptured: !!readInstallPrompt(runtime),
    elapsedMs: performance.now(),
  });
  const current = readInstallPrompt(runtime);
  spent.value = isInstallPromptSpent(current, acceptedEvent);
  const since = acceptedAt.value;
  stuck.value = since !== null && shouldHintInstallStuck({
    android: isAndroidBrowser(navigator.userAgent),
    accepted: true,
    appInstalled: readAppInstalled(runtime),
    elapsedMs: performance.now() - since,
  });
}

const hint = computed(() => {
  if (status.value === 'pending' || status.value === 'installed') return null;
  if (stuck.value) return pwaInstallStuckHint();
  if (dismissed.value) return null;
  return pwaInstallHint(status.value, { secureContext: window.isSecureContext, hostname: location.hostname });
});

/** 「安装到桌面」按钮：浏览器判定可安装，且手上这份安装事件还没用过 */
const canInstall = computed(() => status.value === 'ready' && !spent.value);
/** 「刷新页面」按钮：事件用过且浏览器没再派发（重新加载才会再给） */
const needReload = computed(() => status.value === 'ready' && spent.value);

let poll: ReturnType<typeof setInterval> | undefined;
let stuckTimer: ReturnType<typeof setTimeout> | undefined;
onMounted(() => {
  refresh();
  runtime.addEventListener(INSTALLABLE_EVENT, refresh);
  runtime.addEventListener(INSTALLED_EVENT, refresh);
  // 结论没出来之前每秒看一次（事件错过、Service Worker 装得慢都靠它兜底）；有了结论就停
  poll = setInterval(() => {
    if (status.value === 'pending') refresh();
  }, 1000);
});
onBeforeUnmount(() => {
  runtime.removeEventListener(INSTALLABLE_EVENT, refresh);
  runtime.removeEventListener(INSTALLED_EVENT, refresh);
  if (poll) clearInterval(poll);
  if (stuckTimer) clearTimeout(stuckTimer);
});

/** 一键安装：调起浏览器原生安装框。按钮的点击就是它要求的用户手势，所以必须在这里直接调 prompt() */
async function install(): Promise<void> {
  const event = readInstallPrompt(runtime);
  if (!event) { refresh(); return; }
  prompting.value = true;
  try {
    await event.prompt();
    acceptedEvent = event;
    const choice = await event.userChoice.catch(() => null);
    if (choice && choice.outcome === 'accepted') {
      dismissed.value = true;   // 装好了当前标签页不会变成独立窗口，直接收起
      // 浏览器受理了：过一段宽限期再看一眼，还没装完就把提示条换成处置指引
      const now = performance.now();
      acceptedAt.value = now;
      if (stuckTimer) clearTimeout(stuckTimer);
      stuckTimer = setTimeout(() => { stuckTimer = undefined; refresh(); }, PWA_INSTALL_STUCK_MS);
    }
  } catch {
    // 个别浏览器在事件失效后抛异常（已装过、被浏览器自己消费）：按现状重新判定即可
  } finally {
    prompting.value = false;
    refresh();
  }
}

/** 点「知道了」：本次不再显示。「没装完」的指引会盖过收起状态，所以把它一起清掉 */
function dismiss(): void {
  dismissed.value = true;
  acceptedAt.value = null;
  refresh();
}

function reload(): void {
  location.reload();
}
</script>

<style scoped>
.pwa-install { flex-shrink: 0; display: flex; align-items: center; flex-wrap: wrap; gap: 6px 12px; padding: 8px 12px;
  background: #1b1f3a; border-bottom: 1px solid #3b4390; color: #dfe3ff; font-size: 12px; line-height: 1.7; }
.pwa-install-text { flex: 1 1 240px; min-width: 0; }
.pwa-install-text b { color: #fff; margin-right: 8px; }
.pwa-install-actions { display: flex; gap: 8px; margin-left: auto; }
.pwa-install-actions .btn { white-space: nowrap; }
</style>
