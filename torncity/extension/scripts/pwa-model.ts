// PWA 构建的纯函数层：入口页改写、Web 清单、预缓存过滤、Service Worker 注册脚本。
// 有文件读写的编排放在 scripts/pwa-build.ts；这里不做 IO，便于单测（tests/pwa-build.test.ts）。
// 只在 `wxt build --mode pwa` 的 build:done 钩子里被用到，扩展构建完全不经过这里。
// 设计与依据见 docs/common/PWA-技术文档.md §4。

/** 状态栏与启动画面的底色，取 entrypoints/popup/style/tokens.css 的 --c-bg */
export const PWA_THEME_COLOR = '#121417';

/** 入口页文件名（扩展构建与 PWA 构建相同：WXT 构建后把 entrypoints/popup/index.html 搬到产物根） */
export const PWA_ENTRY_HTML = 'popup.html';

/** PWA 构建在产物里新增的文件：Web 清单、Service Worker 注册脚本、Service Worker 本身 */
export const PWA_MANIFEST_FILE = 'manifest.webmanifest';
export const PWA_REGISTER_FILE = 'pwa-register.js';
export const PWA_SW_FILE = 'sw.js';

/** 图标在产物里的目录；源文件在 torncity/extension/pwa/icons/（不放 public/，免得被带进扩展包） */
export const PWA_ICON_DIR = 'icon';

/** 参与预缓存的扩展名；Workbox 的 globPatterns 与校验脚本的「应缓存集合」都由它算出 */
export const PRECACHE_EXTENSIONS: readonly string[] = ['js', 'css', 'html', 'json', 'svg', 'png', 'webmanifest'];

/**
 * 产物里不进预缓存的文件（相对产物根）：
 * - manifest.json 是扩展清单，浏览器不读；
 * - sw.js 是 Service Worker 自身；
 * - popup-boot.js 是弹窗尺寸钳制脚本，PWA 入口页改写后已不引用。
 */
export const PRECACHE_EXCLUDED_FILES: readonly string[] = ['manifest.json', PWA_SW_FILE, 'popup-boot.js'];

export interface PwaIcon {
  file: string;
  sizes: string;
  purpose: 'any' | 'maskable';
}

/** 图标清单：file 同时是源文件名（pwa/icons/）与产物内文件名（icon/） */
export const PWA_ICONS: readonly PwaIcon[] = [
  { file: 'pwa-192.png', sizes: '192x192', purpose: 'any' },
  { file: 'pwa-512.png', sizes: '512x512', purpose: 'any' },
  { file: 'pwa-maskable-512.png', sizes: '512x512', purpose: 'maskable' },
];

/** 由扩展名表拼出 Workbox 的 globPatterns（单条：任意深度的目录 + 大括号列出的扩展名） */
export function precacheGlobPattern(): string {
  return `**/*.{${PRECACHE_EXTENSIONS.join(',')}}`;
}

/** 产物内的相对路径（正反斜杠都认）是否应进预缓存 */
export function isPrecacheCandidate(relPath: string): boolean {
  const normalized = relPath.split(/[\\/]+/).join('/');
  if (PRECACHE_EXCLUDED_FILES.includes(normalized)) return false;
  const dot = normalized.lastIndexOf('.');
  const ext = dot < 0 ? '' : normalized.slice(dot + 1).toLowerCase();
  return PRECACHE_EXTENSIONS.includes(ext);
}

export interface PwaAppInfo {
  name: string;
  description?: string;
}

/** Web 应用清单。start_url 指向入口页本身、scope 覆盖整个站点，Service Worker 的导航回退也是入口页 */
export function buildWebManifest(app: PwaAppInfo) {
  return {
    name: app.name,
    short_name: app.name,
    description: app.description,
    lang: 'zh-CN',
    start_url: `/${PWA_ENTRY_HTML}`,
    scope: '/',
    display: 'standalone',
    background_color: PWA_THEME_COLOR,
    theme_color: PWA_THEME_COLOR,
    icons: PWA_ICONS.map((icon) => ({
      src: `/${PWA_ICON_DIR}/${icon.file}`,
      sizes: icon.sizes,
      type: 'image/png',
      purpose: icon.purpose,
    })),
  };
}

/** 入口页 <head> 里追加的标签：移动端视口、状态栏配色、添加到主屏幕后以全屏方式显示、站点图标、Web 清单、SW 注册脚本 */
const HEAD_TAGS: readonly string[] = [
  '<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">',
  `<meta name="theme-color" content="${PWA_THEME_COLOR}">`,
  '<meta name="mobile-web-app-capable" content="yes">',
  // 不声明图标时浏览器会自动去请求 /favicon.ico（产物里没有 → 一条 404 报错）；主屏幕图标用的是清单里的
  `<link rel="icon" href="/${PWA_ICON_DIR}/128.png" sizes="128x128" type="image/png">`,
  `<link rel="manifest" href="/${PWA_MANIFEST_FILE}">`,
  `<script src="/${PWA_REGISTER_FILE}"></script>`,
];

/**
 * 入口页里的弹窗尺寸钳制脚本，连同紧挨在它前面的说明注释一起匹配。
 * 注释体不允许跨过 `-->`：否则正则会从前一个注释一路吃到钳制脚本，把中间的标签一起删掉。
 */
const POPUP_BOOT_BLOCK = /[ \t]*(?:<!--(?:(?!-->)[\s\S])*-->\s*)?<script src="\/popup-boot\.js"><\/script>\r?\n?/;

/**
 * 把扩展弹窗的入口页改写成 PWA 入口页：去掉尺寸钳制脚本，补上 HEAD_TAGS。
 * 只动产物里的副本；源文件 entrypoints/popup/index.html 保持不变（弹窗的 CSP 规约测试照常成立）。
 * 入口页结构变了（找不到钳制脚本或 </head>）就直接抛错，不生成一个缺标签的页面。
 */
export function patchPopupHtml(html: string): string {
  if (!html.includes('</head>')) {
    throw new Error(`${PWA_ENTRY_HTML} 里找不到 </head>，无法插入 PWA 标签`);
  }
  if (!POPUP_BOOT_BLOCK.test(html)) {
    throw new Error(`${PWA_ENTRY_HTML} 里找不到弹窗尺寸钳制脚本（/popup-boot.js），入口页结构可能已变`);
  }
  const withoutBoot = html.replace(POPUP_BOOT_BLOCK, '');
  // 源页已带 viewport meta（2026-12-06 起为移动端契约的一部分，见 entrypoints/popup/index.html）就不再注入，
  // 否则产物出现重复 meta；verify-pwa.mjs 按「恰好 1 个」断言兜底
  const tags = html.includes('name="viewport"')
    ? HEAD_TAGS.filter((tag) => !tag.includes('name="viewport"'))
    : HEAD_TAGS;
  return withoutBoot.replace('</head>', `${tags.join('\n    ')}\n  </head>`);
}

/**
 * 与运行时约定的事件名 / window 属性名。运行时那份在 lib/ui/pwaInstall.ts（安装提示条），两处必须一致，
 * tests/pwa-install.test.ts 对账。这里不 import lib：构建脚本是独立的一层（verify-pwa.mjs 等工具靠 Node 直接加载本文件）。
 */
export const INSTALL_PROMPT_GLOBAL = '__TCM_INSTALL_PROMPT__';
export const INSTALLED_FLAG = '__TCM_INSTALLED__';
export const INSTALLABLE_EVENT = 'torn-wb:installable';
export const INSTALLED_EVENT = 'torn-wb:installed';

/**
 * 写进产物 pwa-register.js 的第一段：捕获浏览器的安装提示事件，交给安装提示条（components/PwaInstallBanner.vue）。
 * - beforeinstallprompt 在应用启动早期就派发（本机实测 load 后 60–370ms），早于 Vue 挂载——组件里再 addEventListener 就错过了，
 *   所以必须在 head 的同步脚本里接住，存到 window 上；之后再来事件用 CustomEvent 通知组件。
 * - 始终留最新的一次：prompt() 用过一次事件就作废，用户没装的话浏览器之后会再派发。
 * - 不调用 preventDefault：不拦浏览器自己的安装提示。
 */
export const INSTALL_CAPTURE_SCRIPT = `(function () {
  'use strict';
  if (typeof window.addEventListener !== 'function') return;
  window.addEventListener('beforeinstallprompt', function (e) {
    window.${INSTALL_PROMPT_GLOBAL} = e;
    window.dispatchEvent(new CustomEvent('${INSTALLABLE_EVENT}'));
  });
  window.addEventListener('appinstalled', function () {
    window.${INSTALL_PROMPT_GLOBAL} = null;
    window.${INSTALLED_FLAG} = true;
    window.dispatchEvent(new CustomEvent('${INSTALLED_EVENT}'));
  });
})();
`;

/**
 * 写进产物 pwa-register.js 的脚本（经典脚本，入口页 head 里引用）= 安装提示事件捕获 + Service Worker 注册。
 * Service Worker 注册：
 * - 等 load 再注册，不跟首屏资源抢带宽；
 * - 每次打开都主动查一次更新：浏览器默认约 24 小时才检查 sw.js，而这里希望「连上电脑打开就是新版」；
 * - 页面原本已受控时，新版本接管后整页重载一次，让界面和 Service Worker 的缓存版本一致。
 *   首次安装的页面不受控，不加这个监听，所以不会被重载。
 */
export const REGISTER_SCRIPT = `// 由 scripts/pwa-build.ts 在 PWA 构建时生成；要改请改源文件，不要改这一份。
${INSTALL_CAPTURE_SCRIPT}(function () {
  'use strict';
  if (!('serviceWorker' in navigator)) return;
  var controlled = !!navigator.serviceWorker.controller;
  if (controlled) {
    var reloading = false;
    navigator.serviceWorker.addEventListener('controllerchange', function () {
      if (reloading) return;
      reloading = true;
      location.reload();
    });
  }
  window.addEventListener('load', function () {
    navigator.serviceWorker.register('/sw.js', { scope: '/' })
      .then(function (reg) { return reg.update(); })
      .catch(function (err) {
        console.warn('[PWA] Service Worker 注册/更新失败（电脑不在线时会这样，继续用已缓存的版本）', err);
      });
  });
})();
`;
