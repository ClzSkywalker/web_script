// 独立标签页入口：公司查询（WXT 从 entrypoints/company/index.html 生成 company.html）
// 与 popup 共用同一套 API key / 统一限速闸门 / IndexedDB / 公共缓存；只是没有侧栏与顶栏那一堆模块。
import { createApp } from 'vue';
import { createPinia } from 'pinia';
import { browser } from '#imports';
import App from './App.vue';
import { router } from './router';
import { DB } from '../../lib/core/db';
import { loadDisplayTimezone } from '../../lib/app/displayTimezone';
import { loadCatalog } from '../../lib/catalog';
import { logger } from '../../lib/core/log';
import '../popup/style/index.css';

const log = logger('company-tab');

// 独立页恒按全屏形态渲染（不是 action popup，不能套 780×600 钳制）
document.body.classList.add('is-full');

// 与 popup 的 backup-ui-full 同口径：页面存活期间后台延迟备份落盘，避免下载打断页面
try {
  if (browser?.runtime?.id) browser.runtime.connect({ name: 'backup-ui-full' });
} catch { /* 本地预览无扩展 API，跳过 */ }

void (async () => {
  const pinia = createPinia();
  try {
    await DB.init();
  } catch (e) {
    log.error('DB 初始化失败', e);
  }
  await loadDisplayTimezone();
  void loadCatalog();
  createApp(App).use(pinia).use(router).mount('#app');
})();
