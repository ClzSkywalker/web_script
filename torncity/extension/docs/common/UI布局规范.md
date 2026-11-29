# Torn 工作台 · UI 布局规范

> 版本 v0.2（2026-11-29） · 状态：**骨架已立，随实现演进补充** · 实现依据：`lib/ui/tableShell.ts`、`components/DataTable.vue`、`entrypoints/popup/style/layout.css`（移动端档）

本文档是跨页面 UI 布局的「契约」：算法层（tableShell.ts）与组件层（DataTable.vue）都以此为准。代码注释中引用本文时，路径为 `docs/common/UI布局规范.md`。

## 1. 表格规范（定宽列表格）

### 1.1 核心原则

- **零 DOM 测量、零 resize 监听**——列宽是常量，窗口缩放只触发容器滚动，永不改变表格内部布局
- 表格总宽 = 各列设计列宽之和（常量）：窗口更宽时留白，更窄时容器横向滚动
- 使用 `table-layout: fixed` + `<colgroup>`（每列渲染为 `<col w=设计列宽>`），保证列宽恒定

### 1.2 冻结列（sticky）

- 最多一列冻结；sticky 偏移 = 其前置定宽列之和（常量，无测量）
- 通过内联 CSS 变量 `--sticky-left` 实现 `position: sticky`

### 1.3 分层

| 层 | 位置 | 职责 |
|---|---|---|
| 算法层 | `lib/ui/tableShell.ts` | 输入 `TableCol[]`（key/label/w/group/sticky/cls）→ 输出 colgroup、ths、总宽、stickyLeft、内联样式 |
| 组件层 | `components/DataTable.vue` | 使用 tableShell 渲染；表头排序（sortKey/sortDir）、表头释义（tips）、行插槽 |

### 1.4 约定

- 表头分组底色用固定色板类：`g-basic / g-ws / g-eff / g-act / g-ext`
- 数字单元格附加类 `num`：右对齐 + 表格数字字体

## 2. 待补充

- 弹层 / 卡片 / 表单的布局契约（有实现后回写）

### 2.1 帮派战目标看板布局契约（v0.5 实例，2026-11-29）

`views/FactionWarView.vue` 按标准三段骨架落地（`.page-section` 顶部区块 / `.page-primary` 表格 /
`.page-footer` 分页+图例），作为"过滤工具条 + 定宽表格"类页面的第二个实例：

- 表格走 **算法层直用**形态（`lib/ui/tableShell` + `table.emp`，FinanceTable 同款），不经过
  DataTable 组件——DataTable 仍为员工域专用组件（EmpRow 强类型）；单元格由
  `lib/faction-war/columns.ts` 的 `render()` 输出受控 HTML（esc 纪律同 §1）
- 冻结列 = 在线徽标列（首列，w=64）；9 列总宽 970px，popup 宽度不足由 `.tbl-wrap` 横向滚动
- 操作列「私聊」为 `data-chat` **事件委托**按钮（tbody 级监听，非逐行绑定），渲染输出无 href 的
  `<a class="tgt-chat">`；过滤栏数字输入遵循 SettingsView 数值输入既有观感（inline width）

## 3. 移动端适配契约（2026-11-29 定稿）

> 背景：扩展将上架 Chrome/Edge 商店；手机端通过支持扩展的移动浏览器（Lemur / Mises / Quetta / Edge Android 等基于 Chromium 的 fork）加载同一份 MV3 包使用。**后续所有 UI 开发必须同时满足本节约束**；桌面端窗口拉窄同样受益。

### 3.1 断点（字面量常量；媒体查询不能用 CSS 变量，注释文档化于 tokens.css）

| 断点 | 行为 | 实现位置 |
|---|---|---|
| ≤960px | 侧栏收窄为图标列 | `layout.css`（既有） |
| <780px | popup 780×600 钳制放开 → 铺满窗口 | `layout.css`（is-popup 覆盖块） |
| ≤719px | 移动端档：导航保持左侧图标栏、顶栏两行、触控目标加大 | `layout.css` / `ui.css` / `dashboard.css` |

> **导航决策（2026-11-29 修订）**：移动端导航**保持左侧图标栏**，否决底部 tab——tab 未来会陆续增加到十几个，
> 底部栏放不下；纵向侧栏靠 `overflow-y` 滚动可无限扩展（tab 条目行高 ≥44px，超出视口即内部滚动）。
> 演进路径预留：当 tab 数量多到图标辨识度不足时，升级为 ☰ 抽屉式侧栏（overlay + 文字标签，DOM 不变、纯状态切换）。

### 3.2 不变量（§1 与布局原语在移动端原样生效）

- **零测量契约不变**：移动端适配只用纯 CSS 媒体查询，禁止 JS 测宽 / resize 监听
- **定宽表格不缩放**：窄屏由 `.tbl-wrap` 横向滚动（触屏原生滑动手势），冻结列 sticky 照常生效
- `.content` 仍是唯一纵向滚动容器；整页不允许出现横向滚动条（`body` 移动档 `min-width: 0` 已放开）

### 3.3 新增 UI 的强制要求

1. **触控目标**：侧栏导航条目行高 ≥44px（移动档已实现）；普通按钮/输入移动档 ≥40px（`.btn` / `input.in` 已统一处理，新控件沿用即自动获得）
2. **禁止仅 hover 承载信息**：触屏无 hover——表头释义（`.th-q` title）、岗位说明（`.pos-info` title）在手机上不可触发（**存量待办**：tap 切换 popover）；新增信息一律自带可视展示或点击展开
3. **浮层宽度必须钳制**：任何弹窗/下拉带 `max-width` 约束（modal `min(560px,92vw)`，AppModal 的 width 属性统一再钳 `92vw`；下拉参照 PosDropdown `420px + max-width:90vw`）
4. **栅格用 auto-fit/minmax**（参照 `.dash-two` minmax(300px,1fr)）；确需固定列数（`.dash-kpis`）必须补 ≤719px 覆盖块
5. **顶栏**：flex-wrap 两行策略已定（信息行 `order:3; flex-basis:100%`），新增 topbar 元素自动继承；toast 移动档在底部横贯（`env(safe-area-inset-bottom)` 兜底）
6. **侧栏导航**：新增页面路由必须提供 `nav-ico` 图标（≤960px 与移动端仅显示图标，桌面 ≥960px 显示图标+文字）——图标选择需可区分；tab 显著增多后按 §3.1 演进路径升级抽屉

### 3.4 测试约定

- 每次交付 UI 变更，至少在 **390×844（手机竖屏）** 与 **800×900（窄桌面全屏）** 两档截图走查
- 本地预览：`npm run build` → `node scripts/serve.mjs`（浏览器无扩展环境，key 走 localStorage 回退）→ DevTools 设备模拟
