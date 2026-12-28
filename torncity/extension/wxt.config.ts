import { defineConfig } from 'wxt';
import { pwaBuildDone } from './scripts/pwa-build';

// manifest 生成规则：沿用旧 manifest.json 的全部语义字段
// （name/description/version 来自 package.json；icons 走 public/icon/{16,48,128}.png 自动接线）
export default defineConfig({
  modules: ['@wxt-dev/module-vue'],
  // 关闭 auto-imports：WXT API 一律显式 `import ... from '#imports'`——对 TS 检查与 AI 协作更稳（方案 Stage 决策）
  imports: false,
  manifest: {
    // 内容脚本（隔离世界）+ MV3 service worker：声明下限，避免旧浏览器上静默降级
    //（v0.6.31 起不再有 world:'MAIN' 脚本，但保留 111 下限以免旧内核上新 API 失败）
    minimum_chrome_version: '111',
    name: 'Torn 工作台',
    description: 'Torn City 工作台：公司经营数据分析（员工/经营数据/仪表盘），只读官方 API',
    // alarms：仅用于经营数据每日定时采集（18:25/19:30 UTC 触发只读官方 API，需求 §4）
    //         + 备份模块每周自动备份兜底闹钟（docs/common/备份模块-需求文档.md §6）
    // downloads：仅用于把备份 JSON 写入浏览器下载目录（本地文件落盘，无网络请求面）——需求文档 §3
    // notifications：监视模块的系统提醒（docs/监视/需求文档.md §6.5；只做本地提示，不触达游戏）
    // clipboardWrite + offscreen：点扫货通知跳 bazaar 时把命中物品名写进剪贴板（SW 无 DOM，走 offscreen document）
    // 2026-12-03 权限收窄（审核 C3）：去掉 tabs——它给的是「读所有标签页 URL/标题」，实际只需要
    //   www.torn.com 一个域；改用 host_permissions 满足 tabs.query({url}) 与 tabs.sendMessage。
    permissions: ['storage', 'alarms', 'downloads', 'notifications', 'clipboardWrite', 'offscreen'],
    // host_permissions：官方 API + www.torn.com（仅用于帮派战看板「私聊」定位标签页并转发一条消息；
    //   内容脚本 matches 也需要它。ffscouter.com 仍按需授权，见 lib/faction-war/ffPermission.ts）
    // weav3r.dev：扫货模块只读其官方公开 API（docs/weav3r/技术文档-扫货.md §9 合规面；轮询自压 ≥60s）
    // tornsy.com：股票模块只读 Tornsy 公开日线（免费无 key、CORS *；串行 ≥300ms、24h 缓存，docs/股票/技术文档.md §3.2 / §9）
    // api.lzpt.io：NPC Loot 模块只读 Loot Rangers 排期与 NPC 状态（公开只读、无 key、CORS *；docs/npc-loot/需求文档.md §0.1 / 技术文档.md §3.1 / §7）
    host_permissions: ['https://api.torn.com/*', 'https://www.torn.com/*', 'https://weav3r.dev/*', 'https://tornsy.com/*', 'https://api.lzpt.io/*'],
    // optional_host_permissions：ffscouter.com（阅兵，点按钮时申请）+ WebDAV 云备份按用户配置的网盘 origin
    //   动态申请（chrome.permissions.request，配置保存时弹授权确认）——manifest 不预授权任意域，保持最小权限
    optional_host_permissions: ['https://ffscouter.com/*', 'https://torn-oracle.duckdns.org/*', 'https://*/*', 'http://*/*'],
    action: { default_title: 'Torn 工作台' },
  },
  // PWA 构建（`wxt build --mode pwa -e popup`）：产物定稿后补 Web 清单 / Service Worker / 图标并改写入口页。
  // 其它 mode 下钩子直接返回，扩展构建不受影响（docs/common/PWA-技术文档.md §4）
  hooks: { 'build:done': pwaBuildDone },
});
