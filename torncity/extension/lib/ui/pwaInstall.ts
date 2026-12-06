// PWA 安装提示的纯逻辑（Node 可测，禁 DOM/chrome/network）——仅 PWA 构建使用，见 docs/common/PWA-技术文档.md §4.6
//
// 为什么要做（2026-12-05 实测 + Chromium 源码 components/webapps/browser/installable/installable_evaluator.cc）：
// 「可安装」要求页面是安全内容——localhost / 127.0.0.1 直接算；其它地址（含局域网 IP）看页面的安全等级，且必须正好是 SECURE
// （components/security_state/core/security_state.cc 的 IsSslCertificateValid）。证书不被设备信任时，哪怕点过「继续前往」，
// 页面也不是安全页面：浏览器不派发 beforeinstallprompt，菜单里只有「添加到主屏幕」（快捷方式，不是安装）。
// 加上安卓 Chrome 本来就没有页面内的安装按钮，用户看到的就是「像普通网站」。PwaInstallBanner.vue 据此给一键安装或对应的指引。
//
// 与构建脚本约定：beforeinstallprompt 在应用启动早期就派发（本机实测 load 后 60–370ms，早于 Vue 挂载），
// 组件里再 addEventListener 就错过了，所以由 <head> 里的同步脚本（scripts/pwa-model.ts 的 INSTALL_CAPTURE_SCRIPT）接住，
// 按下面的名字存在 window 上；组件挂载后来取，之后再来事件靠 CustomEvent 通知。两处各写一份名字，tests/pwa-install.test.ts 对账。

/** 最近一次的安装提示事件；prompt() 用过一次就作废，浏览器之后会再派发并覆盖它 */
export const INSTALL_PROMPT_GLOBAL = '__TCM_INSTALL_PROMPT__';
/** 浏览器派发过 appinstalled */
export const INSTALLED_FLAG = '__TCM_INSTALLED__';
export const INSTALLABLE_EVENT = 'torn-wb:installable';
export const INSTALLED_EVENT = 'torn-wb:installed';

/** 只用到的方法；不用 lib.dom 的 BeforeInstallPromptEvent，免得受 TS 版本的类型差异影响 */
export interface InstallPromptEvent extends Event {
  prompt(): Promise<void>;
  readonly userChoice: Promise<{ outcome: string }>;
}

export interface InstallPromptWindow {
  [key: string]: unknown;
  addEventListener(type: string, listener: EventListenerOrEventListenerObject): void;
  removeEventListener(type: string, listener: EventListenerOrEventListenerObject): void;
}

/** 从 window 上取捕获到的安装提示事件（没有就 null） */
export function readInstallPrompt(win: InstallPromptWindow): InstallPromptEvent | null {
  const event = win[INSTALL_PROMPT_GLOBAL];
  return event && typeof (event as InstallPromptEvent).prompt === 'function' ? (event as InstallPromptEvent) : null;
}

/** 浏览器派发过 appinstalled（同一个标签页里装完，display-mode 不会变） */
export function readAppInstalled(win: InstallPromptWindow): boolean {
  return win[INSTALLED_FLAG] === true;
}

// ── 状态判定 ──

/** installed：已在独立窗口里运行（或刚装完）；ready：浏览器判定可安装，能给一键安装；pending：还在等浏览器判定；blocked：等不到 */
export type PwaInstallStatus = 'installed' | 'ready' | 'pending' | 'blocked';

/**
 * 自页面加载起最多等这么久再下「装不了」的结论：Service Worker 装完 + 内核判定在局域网里通常 1–2 秒，
 * 手机上留足余量；这段时间里什么都不显示，免得每次打开都先闪一下提示条。
 */
export const PWA_INSTALL_WAIT_MS = 10_000;

export interface PwaInstallEnv {
  /** 已以独立窗口方式运行（manifest 的 display: standalone），或 iOS 的 navigator.standalone */
  standalone: boolean;
  /** 浏览器派发过 appinstalled */
  appInstalled: boolean;
  /** 捕获到 beforeinstallprompt（= 内核判定可安装） */
  promptCaptured: boolean;
  /** 自页面加载起经过的毫秒数（performance.now()） */
  elapsedMs: number;
}

export function classifyPwaInstall(env: PwaInstallEnv): PwaInstallStatus {
  if (env.standalone || env.appInstalled) return 'installed';
  if (env.promptCaptured) return 'ready';
  return env.elapsedMs >= PWA_INSTALL_WAIT_MS ? 'blocked' : 'pending';
}

// ── 文案 ──

export interface PwaInstallHint {
  title: string;
  body: string;
}

/** 根证书下载通道的默认端口（scripts/serve-pwa.mjs 的 --cert-port；启动时会打印完整地址） */
export const CERT_CHANNEL_PORT = 8080;

const LOCAL_HOST = /^(?:localhost|127\.0\.0\.1|\[::1\])$/;

/**
 * 提示条文案。blocked 时按原因分三种——顺序就是排查顺序：
 * 明文 http（非安全上下文，装不了）→ localhost（证书不参与判定，只可能是装过了 / 内置浏览器）→ 局域网地址（最常见是根证书没被信任）。
 */
export function pwaInstallHint(status: 'ready' | 'blocked', env: { secureContext: boolean; hostname: string }): PwaInstallHint {
  if (status === 'ready') {
    return {
      title: '把工作台装到桌面',
      body: '装好后有自己的图标，电脑不在线也能离线打开。',
    };
  }
  if (!env.secureContext) {
    return {
      title: '当前地址无法安装应用',
      body: '浏览器只允许在 https 地址（或本机 localhost）上安装。请打开电脑上伺服脚本打印的「手机打开」https 地址。',
    };
  }
  if (LOCAL_HOST.test(env.hostname)) {
    return {
      title: '浏览器没有提供「安装应用」',
      body: '可能是已经装过（请从桌面图标启动），或当前是微信等 App 的内置浏览器（请点右上角，在系统浏览器中打开）。',
    };
  }
  // 地址故意不带协议头：这只是给人看的提示，不是请求面；写全了会被合规扫描（tests/compliance.scan.test.ts）当成新 URL
  return {
    title: '浏览器没有提供「安装应用」',
    body: `最常见的原因是根证书没有被这台设备信任（之前点过「继续前往」也算）。请先用手机浏览器打开电脑上打印的「手机装根证书」地址`
      + `（默认是 ${env.hostname}:${CERT_CHANNEL_PORT}，在地址栏直接输入即可）安装根证书，彻底关闭浏览器后再打开本页。`
      + '也可能是已经装过（请从桌面图标启动），或当前是微信等 App 的内置浏览器（请点右上角，在系统浏览器中打开）。',
  };
}

// ── 点了「安装」却没装完 ──
// 为什么做（2026-12-05 真机，安卓版 Edge + 小米澎湃 OS，用户验证）：安装框正常弹出，点「安装」后系统直接把人带到浏览器的
// 「应用信息」页，桌面没有图标，放开「桌面快捷方式」权限后才装上。页面读不到系统权限，也没法替用户开——只能从
// 「浏览器受理了却迟迟不派发 appinstalled」反推，给出处置路径。
// 依据：Microsoft Q&A「我无法在手机上的 Edge 浏览器添加网页至桌面」（2025-08，同症状）。

/**
 * 点了「安装」、浏览器也受理了之后，最多等这么久；还没派发 appinstalled 就按「卡在系统权限」给指引。
 * 真机上受理后几秒内就装完；万一只是装得慢，appinstalled 一到指引会自动收起。
 */
export const PWA_INSTALL_STUCK_MS = 15_000;

const ANDROID_UA = /\bAndroid\b/i;

/** 这条指引针对的是手机系统的「桌面快捷方式」权限，只有安卓有；桌面浏览器不存在这个问题 */
export function isAndroidBrowser(userAgent: string): boolean {
  return ANDROID_UA.test(userAgent);
}

export interface PwaInstallStuckEnv {
  /** 安卓浏览器 */
  android: boolean;
  /** 用户在原生安装框里点了「安装」（不是取消），浏览器已受理 */
  accepted: boolean;
  /** 浏览器派发过 appinstalled */
  appInstalled: boolean;
  /** 自用户点了「安装」起经过的毫秒数 */
  elapsedMs: number;
}

/** 是否该给「没装完」的指引：安卓上点了「安装」、过了宽限期还没装完 */
export function shouldHintInstallStuck(env: PwaInstallStuckEnv): boolean {
  return env.android && env.accepted && !env.appInstalled && env.elapsedMs >= PWA_INSTALL_STUCK_MS;
}

/**
 * 「没装完」的指引。先说最可能的原因，再给权限路径，最后是下一步动作。
 * 路径是小米 / 红米（澎湃 OS / MIUI）的叫法；其它国产系统在浏览器的应用信息里找同名的权限即可。
 */
export function pwaInstallStuckHint(): PwaInstallHint {
  return {
    title: '安装还没有完成',
    body: '桌面没有出现图标的话，多半是手机系统不允许浏览器创建桌面快捷方式（小米、红米等默认如此，点「安装」后会被带到浏览器的「应用信息」页）。'
      + '长按桌面上的浏览器图标 → 应用信息 → 权限管理 → 桌面快捷方式 → 始终允许，再回到这里重新安装（按钮是「刷新页面」时先刷新）。',
  };
}

/**
 * 页面上这份安装事件是不是已经用过。一个事件只能调一次 prompt()，浏览器没派发新事件之前再调也不会弹安装框。
 * 桌面版 Edge 158 在安装框关闭后会立刻再派发一个（本机实测 2026-12-05）；没有再派发的浏览器要等页面重新加载。
 * 所以用过的那个不能再当「安装到桌面」的入口，按钮换成「刷新页面」。
 */
export function isInstallPromptSpent(current: InstallPromptEvent | null, lastUsed: InstallPromptEvent | null): boolean {
  return lastUsed !== null && current === lastUsed;
}
