# web_script · 自定义 Web 脚本与扩展总仓库

管理个人定制的浏览器用户脚本（ScriptCat / Tampermonkey）与浏览器扩展。按目标站点建子文件夹，未来多站点的多个扩展/脚本都在此开发。用户脚本统一放 `<站点>/scripts/`：`local/` 放我们自己做的（含本地维护的 fork 与修复版），`online/` 放互联网上的油猴脚本原件。

## 文档体系（两大类，两级存放）

- **一类 · 跨项目公共**：[docs/](docs/README.md) —— 项目总览、API 规范、探针流程、工程约定
- **二类 · 具体项目**：文档跟随项目，放 `<项目>/docs/`，内分 `common/`（项目内公共）与各业务文件夹；文件平铺，通过文件名区分业务/技术文档

新项目初始化、新文档归属、维护机制，见 [docs/README.md](docs/README.md) 的「定位三问」。

## 项目清单

完整清单（含脚本存放路径与已删除项）见 [docs/项目总览.md](docs/项目总览.md)：

| 项目 | 类型 | 说明 |
|---|---|---|
| [Torn 工作台](torncity/extension/) | 浏览器扩展 | WXT + Vue 3 + TS，矿业公司「员工管理」为首个业务模块 |
| [TornChat](torncity/scripts/local/TornChat.js) | 用户脚本 · 本地维护 | 聊天翻译 + 悬浮可停靠聊天窗（v3.1.4） |
| [Torn 玩家列表私聊按钮](torncity/scripts/local/Torn%20玩家列表私聊按钮.js) | 用户脚本 · 本地维护 | 玩家列表行内「私聊」按钮，直达原生 DM 窗口（v0.3.2；2026-12-10 迁入 `scripts/local/`） |
| [Crime Morale 本地修复版](torncity/scripts/local/Crime%20Morale%20修复版.js) | 用户脚本 · 本地维护 | 犯罪页 Morale / 诈骗提示增强，适配 2026-12 前端重编译（v1.4.15-fix.2；基于 tobytorn 的 MIT 脚本，原件在 `scripts/online/`） |
| [通用行为探针](torncity/scripts/local/universal-probe.user.js) | 公共工具 | 开发站点脚本前的标准只读调研工具 |
| Torn 用户脚本 | local / online | `torncity/scripts/local/` 自研或本地维护；`torncity/scripts/online/` 互联网脚本原件（只读参考） |

## 安装 / 更新（用户脚本）

1. ScriptCat → 新建脚本 → 粘贴对应 js 文件全文 → 保存
2. 更新：用新版全文覆盖保存，刷新目标页面生效

## AI 协作规范

见 [AGENTS.md](AGENTS.md)（TornCity 红线评估为强制流程）。
