// 入口：DB 初始化 → Pinia + vue-router + 全局样式（布局契约 CSS 从旧 style.css 分包迁入）
import { createApp } from 'vue';
import { createPinia } from 'pinia';
import { browser } from '#imports';
import App from './App.vue';
import { router } from './router';
import { DB } from '../../lib/core/db';
import { loadCatalog } from '../../lib/catalog';
import { loadLogCatalog } from '../../lib/economy';
import './style/index.css';
import { logger } from '../../lib/core/log';

const log = logger('app');

// 弹窗存活报备（2026-11-29「点图标弹窗闪退」最终修复）：下载 UI（下载气泡/下载栏）会抢焦点
// 顶掉 action popup——即使下载由后台 SW 发起也一样。弹窗经此端口向 SW 报备存活，SW 在弹窗
// 存活期间延迟一切备份落盘，弹窗关闭（端口自动断开）后再执行；下载从此不可能与弹窗抢焦点。
// 端口名自己声明模式：只有 action popup 用 'backup-ui'（纳入门控），全屏标签页用 'backup-ui-full'
//（不受下载影响，SW 直接忽略）——不再让 SW 用 sender.url 反推页面模式。
try {
  if ((browser as { runtime?: { id?: string } } | undefined)?.runtime?.id) {
    const isFull = new URLSearchParams(location.search).get('mode') === 'full';
    browser.runtime.connect({ name: isFull ? 'backup-ui-full' : 'backup-ui' });
  }
} catch { /* 非扩展环境（localhost 预览）无 SW，跳过 */ }

void (async () => {
  // 与旧 app.js 一致：先开 IndexedDB（getSetting 等操作依赖），失败不阻塞渲染
  try { await DB.init(); } catch (e) { log.error('DB 初始化失败', e); }
  // 固定信息表（物品/股票/商店名字与图片）：本地 JSON，一次读取常驻内存；失败只退化为 #id
  await loadCatalog();
  // 日志索引表（官方 229 类别 / 1174 类型，审核 R3 从首屏 JS 移到 JSON）：同样一次读取常驻内存；
  // 失败只让「官方索引兜底」降级，条目进未识别池
  await loadLogCatalog();
  createApp(App).use(createPinia()).use(router).mount('#app');
})();
