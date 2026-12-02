import { defineConfig } from 'wxt';

// manifest 生成规则：沿用旧 manifest.json 的全部语义字段
// （name/description/version 来自 package.json；icons 走 public/icon/{16,48,128}.png 自动接线）
export default defineConfig({
  modules: ['@wxt-dev/module-vue'],
  // 关闭 auto-imports：WXT API 一律显式 `import ... from '#imports'`——对 TS 检查与 AI 协作更稳（方案 Stage 决策）
  imports: false,
  manifest: {
    // world:'MAIN' 内容脚本需要 Chrome 111+；同时声明下限，避免旧浏览器上静默降级
    minimum_chrome_version: '111',
    name: 'Torn 工作台',
    description: 'Torn City 工作台：公司经营数据分析（员工/经营数据/仪表盘），只读官方 API',
    // alarms：仅用于经营数据每日定时采集（18:25/19:30 UTC 触发只读官方 API，需求 §4）
    //         + 备份模块每周自动备份兜底闹钟（docs/common/备份模块-需求文档.md §6）
    // downloads：仅用于把备份 JSON 写入浏览器下载目录（本地文件落盘，无网络请求面）——需求文档 §3
    // tabs：仅用于帮派战看板「私聊」定位 torn.com 标签页并转发消息（tabs.query 按 url 匹配 + tabs.sendMessage）；
    //       不读取页面内容，不做任何自动化（需求 docs/帮派战目标看板/需求文档.md 红线边界）
    // notifications：监视模块的系统提醒（docs/监视/需求文档.md §6.5；只做本地提示，不触达游戏）
    permissions: ['storage', 'alarms', 'downloads', 'tabs', 'notifications'],
    // host_permissions 只留官方 API：ffscouter.com 改为按需授权（点「阅兵」时申请），
    //   不用帮派战功能的用户不该默认具备「把 Torn key 发给第三方」的能力（见 lib/faction-war/ffPermission.ts）
    host_permissions: ['https://api.torn.com/*'],
    // optional_host_permissions：ffscouter.com（阅兵，点按钮时申请）+ WebDAV 云备份按用户配置的网盘 origin
    //   动态申请（chrome.permissions.request，配置保存时弹授权确认）——manifest 不预授权任意域，保持最小权限
    optional_host_permissions: ['https://ffscouter.com/*', 'https://*/*', 'http://*/*'],
    action: { default_title: 'Torn 工作台' },
  },
});
