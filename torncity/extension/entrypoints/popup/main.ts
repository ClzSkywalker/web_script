// 入口：DB 初始化 → Pinia + vue-router + 全局样式（布局契约 CSS 从旧 style.css 分包迁入）
import { createApp } from 'vue';
import { createPinia } from 'pinia';
import { browser } from '#imports';
import App from './App.vue';
import { router } from './router';
import { DB } from '../../lib/core/db';
import './style/index.css';

// 弹窗存活报备（2026-11-29「点图标弹窗闪退」最终修复）：下载 UI（下载气泡/下载栏）会抢焦点
// 顶掉 action popup——即使下载由后台 SW 发起也一样。弹窗经此端口向 SW 报备存活，SW 在弹窗
// 存活期间延迟一切备份落盘，弹窗关闭（端口自动断开）后再执行；下载从此不可能与弹窗抢焦点。
// SW 侧按 port.sender.tab 区分：弹窗无 tab、全屏标签页（mode=full）有 → 后者不纳入门控。
try {
  if ((browser as { runtime?: { id?: string } } | undefined)?.runtime?.id) {
    browser.runtime.connect({ name: 'backup-ui' });
  }
} catch { /* 非扩展环境（localhost 预览）无 SW，跳过 */ }

void (async () => {
  // 与旧 app.js 一致：先开 IndexedDB（getSetting 等操作依赖），失败不阻塞渲染
  try { await DB.init(); } catch (e) { console.error('[app] DB 初始化失败', e); }
  createApp(App).use(createPinia()).use(router).mount('#app');
})();
