// 入口：DB 初始化 → Pinia + vue-router + 全局样式（布局契约 CSS 从旧 style.css 分包迁入）
import { createApp } from 'vue';
import { createPinia } from 'pinia';
import { browser } from '#imports';
import App from './App.vue';
import { router } from './router';
import { DB } from '../../lib/core/db';
import { useAppStore } from '../../lib/stores/app';
import { loadCatalog } from '../../lib/catalog';
import { loadLogCatalog } from '../../lib/economy';
import { loadDisplayTimezone } from '../../lib/app/displayTimezone';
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
  const pinia = createPinia();
  // 与旧 app.js 一致：先开 IndexedDB（getSetting 等操作依赖），失败不阻塞渲染。
  // 但失败**必须让界面知道**：DB 打不开时每一次 getSetting/put 都抛「IndexedDB 未初始化」，
  // 采集、设置、备份全在空转；此前只 log.error，用户看到的只是「凭据框变空了」，
  // 会误判成配置丢失（2026-12-12 Edge 159 升级后的真实事故）。
  try {
    await DB.init();
  } catch (e) {
    log.error('DB 初始化失败', e);
    useAppStore(pinia).setDbError((e as Error)?.message || String(e));
  }
  // 展示时区在首帧前注入：晚一步会让整页先按北京渲染再跳成用户时区。
  // 只读展示配置，不动任何归属日计算（Torn 日 UTC 00:00 切，见 lib/utils/date.ts）。
  await loadDisplayTimezone();
  // 固定信息表（物品/股票/商店名字与图片，520KB JSON）：**不阻塞首帧**。
  // 查询函数内部读 catalogVersion，装载完成后依赖名称的 computed / 渲染自动重算；
  // 未就绪期间名称退化为 #id，这是设计好的降级（见 lib/catalog/store.ts 的 catalogVersion 注释）。
  void loadCatalog();
  // 日志索引（官方 229 类别 / 1174 类型）不同：它决定日志的**解析结果**而不只是显示，
  // 后置会让首屏已解析的条目进未识别池且不会自动修正，所以必须就绪后再 mount。
  // 只有 40KB，成本可忽略（审核 R3 已把它从首屏 JS 移到 JSON）。
  await loadLogCatalog();
  createApp(App).use(pinia).use(router).mount('#app');
})();
