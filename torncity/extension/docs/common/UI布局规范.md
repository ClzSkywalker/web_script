# Torn 工作台 · UI 布局规范

> 版本 v0.6（2026-12-06） · 状态：**骨架已立，随实现演进补充** · 实现依据：`lib/ui/tableShell.ts`、`components/ShellTable.vue`、`views/employees/EmployeesTable.vue`、`entrypoints/popup/style/employees.css`（表格公共层 + 移动档堆叠表）、`entrypoints/popup/style/layout.css`（移动端档/抽屉导航/侧栏）、`lib/ui/nav.ts` + `components/NavIcon.vue`（侧栏导航）、`lib/ui/taptip.ts`（TapTip 释义浮层）

本文档是跨页面 UI 布局的「契约」：算法层（tableShell.ts）与组件层（EmployeesTable.vue）都以此为准。代码注释中引用本文时，路径为 `docs/common/UI布局规范.md`。

## 1. 表格规范（定宽列表格）

### 1.1 核心原则

- **零 DOM 测量、零 resize 监听**——列宽是常量，窗口缩放只触发容器滚动，永不改变表格内部布局
- **宽度策略（v0.7.4 修订）**：`min-width = Σ设计列宽`（常量下界）+ `width: 100%`——容器更宽时按比例填满、
  **不留右侧空白**；容器更窄时停在 min-width 并由 `.tbl-wrap` 横向滚动。仍然是纯常量，不测量
- 使用 `table-layout: fixed` + `<colgroup>`（每列渲染为 `<col w=设计列宽>`）：列宽按比例恒定缩放，永不撑破布局

### 1.2 冻结列（sticky）

- 最多一列冻结；sticky 偏移 = 其前置定宽列之和（常量，无测量）
- 通过内联 CSS 变量 `--sticky-left` 实现 `position: sticky`

### 1.3 分层

| 层 | 位置 | 职责 |
|---|---|---|
| 算法层 | `lib/ui/tableShell.ts` | 输入 `TableCol[]`（key/label/w/group/sticky/cls）→ 输出 colgroup、ths、总宽、stickyLeft、内联样式；`sortable:false` 产出不可点的静态表头 |
| 组件层（通用） | `components/ShellTable.vue` | **默认入口**：渲染 tableShell 结果，`@sort` 冒泡（`.th-q` 不触发）、`@body-click` 事件委托；`bare` 去掉外框与最小高度（嵌卡片内的表用） |
| 组件层（特例） | `views/employees/EmployeesTable.vue` | 员工域专用（EmpRow 强类型）：行展开详情、`#th` 具名插槽、列 `render()` 出受控 HTML，故不进 `components/`（v0.5.19） |

### 1.4 约定

- 表头分组色标类：`g-basic / g-ws / g-eff / g-act / g-ext` —— 每个 g-x 定义 `--gc`（顶部 2px 色条）与分组色文字。
  规则**必须写成 `table.emp th.g-x`**（权重 0,1,2）：裸 `th.g-x` 是 0,1,1，会被通用的 `table.emp th` 压掉，
  表现为只有色条、文字还是灰的
- 数字单元格附加类 `num`：右对齐 + 表格数字字体
- **表头与列内容同侧对齐**（v0.15.9）：`tableShell` 把列的 `cls` 一并写到 `<th>`，CSS 只加
  `table.emp th { text-align:left }` + `table.emp th.num { text-align:right }`。浏览器默认 `th` 居中，
  而 `width:100%` 会把宽列拉开——数字贴在列右边缘、表头浮在列中间，读起来就是「字段与数据没对上」
  （帮派战看板 9 列在 1695px 宽的窗口里最明显：状态/出院/最后行动/BS/FF 被拉成 125–327px，错位肉眼可见）。
  **新增数值列只加 `cls:'num'`，表头自动跟着右对齐**——别再单独写表头对齐类
- **表头不再用整块饱和底色**（v0.7.4）：底色统一 `#191d22`，分组信息靠 2px 色条 + 分组色文字表达，视觉焦点回到数据
- **静态表**（只读、无排序）用 `tableShell(cols, { sortable: false })`：th 不带 `data-key`、「点击排序」提示与箭头，
  游标恢复默认；`?` 释义照常可用

### 1.5 复用清单（v0.7.4：全站统一）

新增业务表格**一律**走 `ShellTable`，不要手写 `<table class="emp">`：

| 位置 | 形态 | 说明 |
|---|---|---|
| `views/industry/CrossTable.vue` · `finance/FinanceTable.vue` · `faction-war/TargetsTable.vue` · `economy/EconItemsTable.vue` · `economy/EconCashTable.vue` | ShellTable（排序表） | `@sort` → 页面 store（`lib/ui/triSort` 三态） |
| `views/industry/StarDistTable.vue` · `ThresholdTable.vue` · `CompanyRefTables.vue`（岗位/特殊能力）· `employees/SuggestionsCard.vue` · `employees/DiffCard.vue` | ShellTable `bare`（静态表） | 嵌在 `.ind-card` / `.card` 内，无外框；`sortable:false` |
| `views/employees/EmployeesTable.vue` | tableShell + 自有 thead | **特例**：行展开、`#th` 插槽、域内列渲染 |
| `views/TrainingView.vue` `.gp-table` | 自有样式 | **特例**：健身房选择器（焦点列/未解锁徽标/行选中态），与数据表语义不同 |

## 2. 待补充

- 弹层 / 卡片 / 表单的布局契约（有实现后回写）

### 2.1 帮派战目标看板布局契约（v0.5 实例，2026-11-29）

`views/FactionWarView.vue` 按标准三段骨架落地（`.page-section` 顶部区块 / `.page-primary` 表格 /
`.page-footer` 分页+图例），作为"过滤工具条 + 定宽表格"类页面的第二个实例：

- 表格走 **算法层直用**形态（`lib/ui/tableShell` + `table.emp`，FinanceTable 同款），不经过
  DataTable 组件——员工表格 `EmployeesTable` 仍是员工域专用组件（EmpRow 强类型），故不在 `components/`；单元格由
  `lib/faction-war/columns.ts` 的 `render()` 输出受控 HTML（esc 纪律同 §1）
- 冻结列 = 在线徽标列（首列，w=64）；9 列总宽 970px，popup 宽度不足由 `.tbl-wrap` 横向滚动
- 操作列「私聊」为 `data-chat` **事件委托**按钮（tbody 级监听，非逐行绑定），渲染输出无 href 的
  `<a class="tgt-chat">`；过滤栏数字输入遵循 SettingsView 数值输入既有观感（inline width）

### 2.2 训练规划页布局契约（v0.5.13 实例，2026-11-29）

`views/TrainingView.vue` 是「结论优先」类页面的首个实例，作为后续同类页面的骨架参考：

- **单列/双列**：popup（780px，内容 ~620px）恒单列；`@media (min-width: 1000px)` 转两栏
  `grid-template-columns: minmax(320px, 1fr) minmax(340px, 1.05fr)`（零 JS 测量，纯 CSS 媒体查询）
- **列内间距**：`.tr-col { display:grid; gap:10px; align-content:start }`；卡片自身 `margin-bottom:0`，
  间距只由 grid 的 gap 决定，避免与全局 `.card` 的 10px 外边距叠加
- **信息层级**：一屏只有一处 hero（22px 天数），次层 15–17px（单次增益 / 花费 / 四维天数），
  正文 13px，11px 只用于徽标与折叠区内容
- **重心标记**：四维行用 `最快`（金）/`+N%`（加成）/`本馆不可练`（黄）三枚徽标表达差异，不用图表
- **折叠区**：`更多数据` 用 `<details>` 承载快照表与口径；高阶参数用页内 `<details class="adv">`，
  保证「所有影响结果的输入都在主视图可见」

### 2.3 经济收益页布局契约（v0.6.9 实例，2026-11-30）

`views/EconomyView.vue` 是「定宽大表 + 辅助读数」类页面的基准：修的是「表格右侧大屏空白 / 侧栏无限长 / 各区块高度不一」。

- **页面限宽 1274**：`.econ-page{max-width:1274px;margin:0 auto}`。**宽度上限由最宽的那张表决定**（§1.1），
  不是视觉偏好：物品明细·逐笔 9 列合计 830px → 账本列 `minmax(0,878px)`（830 + 卡片/表格边框 4 + 卡片内距 16
  + 表内竖条 10 + 页面滚动条 10 + 8px 余量），侧栏 `minmax(300px,1fr)` 仍拿到 300~386px
- **账本列必须比表格宽出「两条滚动条槽」**（v0.10.6）：`min-width = Σ设计列宽` 与容器可用宽正好相等时，
  表内竖条一出现就吃掉 10px，可用宽跌破 min-width，**横条随之冒出来**——「明明宽度够却有滑条」的根因；
  `.content` 自己的页面滚动条还会再吃 10px，所以预算里两条槽都要提前让出来。v0.10.5 的按日表 818 / 830
  挤在 704 的账本里，就是这条被踩穿的现场（底部横条 + 右端「累计变动」整列被裁）
- **各 tab 的列宽合计只要 ≤ 账本可用宽**（v0.10.6 放宽 v0.6.25 的「必须恰好相等」）：`width:100%` 会把每张表
  都拉伸到同一条右边缘，所以 830 / 818 / 744 / 700 的差不会露馅；只有容器比该表 min-width 更窄时才各自横滚。
  **余量交给可伸缩的条形列**——占比列做成满列轨道条（`.econ-pct-track` 槽 + 按占比伸缩的填充 + 右端百分比），
  列变宽条形跟着长，而不是把表格撑在卡片左半边。实测边界：视口 ≥1366px 五张表全部零横条，更窄的窗口
  （账本可用宽真的不够 830）才横滚
- **表高上限是固定像素，不是视口比例**（v0.10.7）：`.econ-ledger .tbl-wrap{max-height:620px}`、
  `.econ-flow .tbl-wrap{max-height:550px}`（后两张明细卡里多了筛选条 + 分页条，补上这 70px 两张卡总高才一致）。
  表比上限矮就按内容高度（**不留白**），超过才表内滚。**不用 `52vh/46vh` 的理由**：视口比例会与侧栏打架——
  卡片被侧栏拉高而表停在 52vh，卡片下半截空着、右侧却有竖条，就是「右侧滚动条 + 底部空白」的成因。
  垂直空间真的不够时（≤1023px 单列档）才退回 `46vh`，手机上 620px 会把页面拉成长卷。
  侧栏末卡 `flex:1` 让脚注沉底，两列底边自然对齐
- **长列表不进窄栏**：日志明细这类「可无限长」的内容一律放主列底部 `<details>`，默认收起、
  展开后内部 `max-height:40vh` 滚动——页面高度只由主表格决定。窄屏（≤1023px 单列）保留
  `.econ-ledger .tbl-wrap{max-height:46vh}`：单列时卡片没有侧栏可等高，不限高会把手机上的页面拉成一条长卷
- **常驻配置收进折叠**：口径（身份 / 分成 / 委托人 / 赌场）改一次用很久，收进工具条 chip + 页内 `<details>`，
  标题保留一行摘要，避免「入口消失」
- **卡片间距单一来源**：`.econ-side > .card{margin-bottom:0}`，间距只由 grid/flex 的 gap 决定（同 §2.2 的教训）
- 断点：`<1024px` 单列（账本在上、侧栏转 `auto-fit minmax(260px,1fr)` 横排）；`<720px` 侧栏回单列、结论带 2 列
- **卡片内 tab 增多时的规则（v0.7.34）**：账本卡 tab 由 2 个增至 5 个（物品账 / 现金账 / 收支构成 ‖ 物品明细 / 现金明细）。
  tab 行 `overflow-x: auto`，条目 `flex: 0 0 auto`；≤719px 隐藏 tab 行右侧的计数摘要，让 5 个标签自己横滚。
  **新增 tab 一律遵守这条**——卡片不因 tab 变多而把页面撑出横向滚动（§3.2 不变量）。
- **卡内图表区**（收支构成）：`.econ-comp` 自身 `overflow:auto` + `grid` 2 列（≤719px 单列），
  单元格高度由内容决定、不参与页面高度计算；**长列表**（交易明细）沿用「表格自己滚」：`.tbl-wrap` `max-height:46vh`，
  分页条始终在表格下方而不是随内容无限下坠

### 2.4 员工管理页布局契约（v0.16.3 实例，2026-12-05）

`views/EmployeesView.vue` 同样是三段骨架，但顶部区块多（编制面板 / 岗位分布基准 / 分配建议 / 结算前后对比 / 筛选条），
修的是「主表被顶部卡片一路压到 240px 地板、只剩 6 行」（[需求 §8.11](../员工管理/需求文档.md)）。

- **主表地板按页抬高，不动全局契约**：页面根节点加 `emp-page`，由 `.emp-page > .page-primary { min-height: 700px }`
  覆盖（`employees.css`；700px = 表头 + 22 整行 + 横向滚动条，行高按线上实测的 29px；数是用户定的——先按 400px
  交付，看过后要 700px）。帮派战等页面的顶部区块矮，240px 够用——全局抬高只会让
  它们在矮窗口里多滚动。**地板用固定像素，不用视口比例**：视口越矮越需要保住行数，`vh` 恰恰在矮窗口里跟着缩
  （与 §2.3「表高上限用固定像素」是同一个取舍，只是方向相反）
- **占高度的大卡片默认收起，收起后只剩标题行**：岗位分布基准、分配建议各收成一行（宽屏 48px）。**标题行必须自带结论**
  ——基准卡给一句话状态（「共识编制 N 人 · X 处差异」/「尚未调研」/「调研未成功」），建议卡的「N 条变更 · 总效能 …」
  徽标本来就是结论——沿用 §2.3「收进折叠、标题保留一行摘要，避免入口消失」。折叠走按钮 + `v-show`，不发请求、不重算；
  调研进行中的进度与「中断」留在标题行，收起了也停得掉
- **折叠卡的标题行**：`.card.is-folded > .panel-title` 收掉标题行自带的下边距（卡片 = 一行标题 + 内距）；可折叠的基准卡
  `.card.is-foldable > .panel-title` 排成 flex 行，状态与按钮靠右。同页三张折叠卡（结算前后对比 / 分配建议 / 基准）的
  按钮都落在右边缘，靠的是同一套「flex 行 + `flex:1` 占位」，不是各卡自己调宽度——新增折叠卡照这个写
- **共用卡片的折叠做成可选能力**：基准卡被员工页与行业详情页共用，`foldable` 只有员工页传（那边没有主表要让高度）。
  改共用卡片的行为时先看另一处宿主要不要跟着变，不要就做成开关，别让两处一起变

## 3. 移动端适配契约（2026-11-29 定稿）

> 背景：扩展将上架 Chrome/Edge 商店；手机端通过支持扩展的移动浏览器（Lemur / Mises / Quetta / Edge Android 等基于 Chromium 的 fork）加载同一份 MV3 包使用。**后续所有 UI 开发必须同时满足本节约束**；桌面端窗口拉窄同样受益。

### 3.1 断点（字面量常量；媒体查询不能用 CSS 变量，注释文档化于 tokens.css）

| 断点 | 行为 | 实现位置 |
|---|---|---|
| ≤960px | 侧栏收窄为图标列 | `layout.css`（既有） |
| <780px | popup 780×600 钳制放开 → 铺满窗口 | `layout.css`（is-popup 覆盖块） |
| ≤719px | 移动端档：抽屉导航、顶栏两行、触控目标加大、表格按 §6 分型接管 | `layout.css` / `ui.css` / `employees.css` |

> **导航决策（2026-11-29 定，2026-12-06 演进落地）**：≤719px 已升级为**抽屉式侧栏**（§3.1 预留的方案）——
> `layout.css`「抽屉导航」块 + `App.vue` 的 `navOpen` 状态：同一个 `.sidebar`，手机档变 240px overlay 并恢复
> 文字标签与分组标题（图标辨识度不足是升级动因）；顶栏左侧 ☰ 打开，选页 / 点遮罩自动收起。
> DOM 不变、纯状态切换，零 JS 测量；桌面与 720–960 窄窗口仍是常驻图标列。
> 底部 tab 仍被否决：tab 会到十几个，纵向侧栏可无限扩展。

### 3.2 不变量（§1 与布局原语在移动端原样生效）

- **零测量契约不变**：移动端适配只用纯 CSS 媒体查询，禁止 JS 测宽 / resize 监听
- **定宽表格不缩放**：窄屏由 `.tbl-wrap` 横向滚动（触屏原生滑动手势），冻结列 sticky 照常生效
- `.content` 仍是唯一的**页面级**纵向滚动容器；整页不允许出现横向滚动条（`body` 移动档 `min-width: 0` 已放开）。
  列表可以在自己的有界盒子里滚（§7），但那个盒子必须自己带 `max-height`——不许靠父级 flex 供高，
  也不许把纵向 `overscroll-behavior` 设成 `contain`

### 3.3 新增 UI 的强制要求

1. **触控目标**：侧栏导航条目行高 ≥44px（移动档已实现）；普通按钮/输入移动档 ≥40px（`.btn` / `input.in` 已统一处理，新控件沿用即自动获得）。**输入字号 16px**（2026-12-06 起）：iOS 上聚焦 <16px 的输入会自动放大页面
2. **禁止仅 hover 承载信息**：触屏无 hover——**字段释义用 TapTip**（`lib/ui/taptip.ts`，2026-12-06 落地）：元素写 `data-tip="…"`，点按出浮层；`tableShell` 的表头 `?` 已自动接线（`data-tip` + `title` 双写）。**存量待办**：帮派战/员工筛选条的口径 title、顶栏徽标 title、单元格省略号全文仍走 hover（筛选拟随 G5 筛选抽屉改造一并处理）；新增信息一律自带可视展示或点击展开。`:hover` 微交互（按钮/行/卡片浮起）必须包进 `@media (hover: hover)`
3. **浮层宽度必须钳制**：任何弹窗/下拉带 `max-width` 约束（modal `min(560px,92vw)`，AppModal 的 width 属性统一再钳 `92vw`；下拉参照 PosDropdown `420px + max-width:90vw`）。**modal ≤719px 自动变底部 sheet**（`ui.css`：贴底全宽 + 顶部圆角 + safe-area 兜底），调用方无需分叉
4. **栅格用 auto-fit/minmax**（参照 `.dash-two` minmax(300px,1fr)）；确需固定列数（`.dash-kpis`）必须补 ≤719px 覆盖块
5. **顶栏**：flex-wrap 两行策略已定（信息行 `order:3; flex-basis:100%`），新增 topbar 元素自动继承；toast 移动档在底部横贯（`env(safe-area-inset-bottom)` 兜底）
6. **侧栏导航**：新增页面 = 往 `lib/ui/nav.ts` 的 `NAV_GROUPS` 里加一条（`to` / `label` / `icon`）+ 在 `components/NavIcon.vue` 的 `ICON_PATHS` 里补一条 16px 图标（桌面 >960px 显示图标+文字；≤960 图标列；≤719 抽屉内显示图标+文字）——图标形状必须可区分；**不再使用 emoji**（§5）
7. **表格移动档先分型**（§6，2026-12-06 起）：新增表格必须先判定「记录型 / 比较型」，记录型给列声明 `m` 并在 `.tbl-wrap` 加 `.tbl-stack`，比较型保持横滚 + 冻结关键列——别把桌面表格原样塞给手机
8. **viewport meta 是前提**：`entrypoints/popup/index.html` 已带 viewport（2026-12-06），PWA 构建检测到已有就不再注入（`pwa-model.ts`，verify-pwa 按「恰好 1 个」断言）。没有它，本节全部移动档媒体查询在手机上不会生效

### 3.4 测试约定

- 每次交付 UI 变更，至少在 **390×844（手机竖屏）** 与 **800×900（窄桌面全屏）** 两档截图走查
- 本地预览：`npm run build` → `node scripts/serve.mjs`（浏览器无扩展环境，key 走 localStorage 回退）→ DevTools 设备模拟

## 4. 内部滚动条皮肤（v0.6.25 定稿）

> 背景：原生滚动条（Windows 15px 灰槽 + 上下箭头）在暗色卡片上非常扎眼——经济收益页一张屏里同时露出账本竖条、账本横条、侧栏竖条三条灰带。改为全站一套皮肤，不再逐页写。

- **唯一来源**：`entrypoints/popup/style/scrollbar.css`（`index.css` 里紧跟 `base.css` 引入）。颜色与槽宽只从 tokens 取：`--c-sb-size` / `--c-sb-thumb` / `--c-sb-thumb-hover` / `--c-sb-thumb-active`，页面 CSS 一律不再自带滚动条样式
- **视觉**：10px 槽、透明轨道（露出卡片/行底色）、滑块圆角内缩 2px 悬浮、悬停与拖动提亮；**无箭头按钮**、corner 透明
- **只走 `::-webkit-scrollbar`**：扩展只发 `chrome-mv3`（Chrome / Edge / 手机端 Chromium fork 全覆盖）。**禁止同时写 `scrollbar-width` / `scrollbar-color`**——Chromium 一旦看到标准属性就整段忽略 `::-webkit-scrollbar` 规则，槽退回 15px 原生（v0.6.25 实测踩过）
- **不改布局**：皮肤只改槽的绘制，容器可用宽只是少 10px（`.tbl-wrap` 仍按定宽契约横滚），不参与列宽计算
- 任何 `overflow: auto/scroll` 容器自动获得，无需额外 class；新增页面不必也不应再写滚动条样式

## 5. 侧栏导航契约（v0.7.15 定稿）

> 背景：v0.7.14 的侧栏是九项平铺 + 八个彩色 emoji + 一个文字符号 `⚙`，Windows 上齿轮与 emoji 完全不是一套视觉语言（emoji 是彩色位图，各自留白还不同，16px 栏位里根本对不齐）；同时公司线（员工/挖人/经营/行业）、个人线（帮派战/训练/经济收益）、设置混在一列里，加页只会更糊。

- **数据唯一来源**：`lib/ui/nav.ts` 的 `NAV_GROUPS`（分组 + 条目）与 `NAV_SETTINGS`（沉底项）。模板（`entrypoints/popup/App.vue`）只做 `v-for` 渲染，增页/调组改这一处
- **图标**：`components/NavIcon.vue` 内联 SVG（24×24 视图盒、纯 stroke、`stroke: currentColor`、`stroke-width: 1.6`），渲染尺寸 16px。**不引图标库、不用 emoji**——扩展开箱即用不能依赖外部字体，而 emoji 的字形由系统字体决定，跨平台不可控
- **分组标题**：10px / `letter-spacing: .12em` / `#5f6772` / 组前 14px 内距。分组是有语义的（公司 / 个人），不是装饰，所以窄屏也不丢
- **条目**：高 32px、圆角 6px、左右 inset 6px、图标—文字 gap 9px；未选中 `#9aa2ac`，图标 `opacity: .85`
- **选中态**：浅底 `#272d34` + 白字白图标 + **2×14px 圆头红条（绝对定位）**。红色只承担「你在这里」这一个语义——旧版 3px 左边框是布局的一部分，会把整列内容往右挤 3px，现在它不再占位
- **设置沉底**：`.nav-bottom { margin-top: auto }` + 顶部 1px 分隔线。业务页再多也不会把设置顶到列表中间
- **窄屏（≤960px，46px 图标列）**：隐藏文字与分组标题，**分组改由细线分隔**（`.nav-grp + .nav-grp` 的上边框）——十个 tab 也不至于退化成一串无意义的图形；移动档（≤719px）条目内距 13px 保证 ≥44px 触控目标
- **侧栏宽度**：140px（`body.is-full` 150px）；文字最长 4 字，16px 图标 + 9px 间距足够，不需要再宽

## 6. 表格移动档分型（2026-12-06 定稿）

> 背景：§3 契约解决了「手机上不破版」（横滚、触控目标、viewport），但没回答「哪张表该怎么在手机上呈现」。
> 业界调研（SAP Fiori pop-in / Shopify Polaris 窄屏列表 / Salesforce SLDS stacked / AntD Vue 列优先级，
> 详见 `docs/common/移动端适配方案清单.md`）的共识：**按移动端任务给每张表选型**，而不是机械缩放或一律横滚。
> 交互原型：`tmp/2026-12-06-mobile-proto/mobile-proto.html`（三型可切换演示）。

### 6.1 分型判定（新增表格第一步）

| 表型 | 判定标准 | 移动端任务 | 采用模式 |
|---|---|---|---|
| **记录型** | 用户逐行浏览、定位单条记录后操作/查看详情 | 找到那条记录 | **卡片列表**（帮派战目标，G4 待实施）或 **pop-in 堆叠**（员工表，已实施） |
| **比较型** | 跨行跨列比较数值（每日财务、价格矩阵） | 对比数值 | **保持横滚** + 冻结关键列（首列须带背景与阴影提示）；列多时给次要列声明 `m:'hide'` |
| **混合** | 以行为主、偶尔要看次要字段 | 扫描 + 偶尔深入 | **pop-in 堆叠** + 行展开详情 |

### 6.2 列级声明（算法层：`lib/ui/tableShell.ts`）

- `TableCol.m?: 'stay' | 'popin' | 'hide'`（不声明 = stay，桌面行为完全不变）
- `stay`：主行保留——**只留给识别与决策列**（身份列 + 1~3 个决策字段），其余一律下沉或隐藏
- `popin`：≤719px 下沉为「标签/值对」，标签来自 `data-label`（= 列标题，`::before` 读出，纯 CSS 零测量）
- `hide`：手机隐藏。**隐藏必须可找回**：列信息必须在行展开详情 / 详情抽屉中可见（员工表：详情卡覆盖全部 hide 列）
- 组件层接线：`tableShell.mobileTdClass(c)` 输出 `m-stay` / `m-hide` 到 td 的 class；popin 列调用方再写
  `:data-label="c.m === 'popin' ? c.label : undefined"`。容器 `.tbl-wrap` 加 `.tbl-stack` 类启用堆叠布局

### 6.3 堆叠布局（CSS 层：`employees.css`「移动档堆叠表」块）

- 生效条件：≤719px 且 `.tbl-stack`——thead 隐藏、**table 退为 block 盒**、tr 变 2 列 Grid、stay 列按
  per-key 排版、popin 下沉、hide 隐藏
- **table 必须 display:block**（2026-12-06 走查抓到）：Grid 行留在 table 格式上下文里会被塞进
  第一列的匿名单元格（帮派战 870px 表实测整卡只有 64px 宽）——display:block 一刀切掉列分配
- per-key 排版用 `td[data-td-key=…]` 定位（组件层往 td 写 `data-td-key="c.key"`），**规则必须带
  m-stay/m-popin 类前缀**压过基础块（权重教训见 employees.css / targets.css 注释：`.tbl-stack > table.emp td`
  是 0,2,2、`.m-stay::before` 是 0,3,2、`.m-popin{order}` 是 0,3,2——per-key 全部要 ≥ 对应值）
- 徽标不收缩：`.tbl-stack td .badge { flex-shrink: 0; white-space: nowrap }`（窄格里会被压成逐字竖排）
- 行展开详情（`tr.detail-row td`）与分组标题行（`tr.grp-row td`）各自 `grid-column: 1/-1` 独占整行
- **首例**：员工表（`lib/employees/columns.ts` 26 列已标注；stay = 岗位/名字/总/风险）、
  帮派战目标表（`lib/faction-war/columns.ts` 9 列；stay = 名字/在线/操作，操作行 私聊/打 变整行按钮）
- 已知缺口（后续迭代）：堆叠档排序控件（thead 隐藏后无排序入口）；CSS 顺序契约——页面级 `table.emp td`
  覆盖块必须排在 `.tbl-stack` 块之前（同权重规则后写者赢，见 employees.css 注释）

### 6.4 待实施（按 `移动端适配方案清单.md` §2.3 顺序）

- ~~G4 卡片列表（帮派战目标）~~ **已实施（2026-12-06，同日 v2 紧凑化）**：`.tbl-stack` Grid 变形 +
  targets.css per-key。**v2（一屏只看得到 2 张的反馈）**：3 列网格 `minmax(0,1fr) auto auto` 把 6 行压成
  4 行（名字|在线|Lv / 状态|最后行动 / BS|FF / 按钮 36px）——隐藏列必须有找回入口：出院列紧凑档隐藏，
  点卡片展开补行（`tr.expanded`，Grid 按 order+grid-column 自动落位，`▾` 提示在操作行尾）。
  非方形 3 列卡排版要点：右列都是 `auto` 定宽右对齐（`justify-self: end`），主列吃剩余宽度
- ~~G5 筛选抽屉（帮派战）~~ **已实施（2026-12-06，同日 G5+ 地区入抽屉）**：`TargetsFilterBar` 双 DOM +
  CSS 断点切换——桌面工具条（`.fw-desk`）原样，≤719 显示 `.fw-mob` 筛选行（按钮带激活数徽标 + 搜索 +
  导出）+ 可移除 chips（区间文案 ≥x/≤x/x~y，点 × 清两端）+ AppModal 底部抽屉（控件直接绑 store
  无草稿态，重置只清 filters）。**地区分布条（RegionStats）桌面保留、≤719 隐藏，入口收敛到抽屉
  「地区」区**（同一 `filters.region` 字段、同源 regionStats 数据带人数）；表格图例拆 `.fw-legend-help`
  移动档隐藏（长帮助文字省 ~90px，「N 人」计数保留；`.page-footer` 是共享原语不能整块藏）。
  **新页面照此模式抄**：双 DOM + `.fw-desk/.fw-mob` 类名
- G9 补充：横滚表格右缘阴影提示（原型已验证 background-attachment / 外层遮罩两种做法）
- 候选：堆叠档排序控件（thead 隐藏后无排序入口）；帮派战「目标看板」面板（帮派选择+阅兵按钮群）移动档收纳

## 7. 列表高度与滚动契约（v0.18 定稿）

> 背景：用户反馈「很多列表组件不支持上下滑动，手机上很难用」。查下来不是漏写 `overflow`，
> 而是**高度的来源错了**——`.tbl-wrap` 曾经靠 `flex: 1 1 auto` 从祖先 `.page-primary` 借高度，
> 祖先链断一环（`.page-shell` / `.card` / 块级 `.deals`）列表就无界：自己不滚，而
> `overscroll-behavior: contain` 又把滚不动容器上的手势一起吞掉 → **列表不滚、页面也不滚**。
> 同一种错在扫货页、物品价格页（v0.17.13「鼠标放在数据列表中没法上下翻动」）、行业两页、
> 员工两张折叠卡上各犯过一次，每次都是单页打补丁。本节把「高度自带」定为唯一模型。

### 7.1 唯一模型：容器自己声明高度

```css
/* employees.css 公共层 */
.tbl-wrap { overflow: auto; max-height: var(--list-max-h);
  overscroll-behavior-x: contain; overscroll-behavior-y: auto; }
/* tokens.css */
--list-max-h:    clamp(240px, 62dvh, 720px);   /* 主列表 */
--list-max-h-sm: clamp(160px, 32dvh, 320px);   /* 卡内小列表 */
```

- **`max-height` 而不是 `height`**：内容矮就按内容高（不留白），超了才内部滚
- **不写 `flex`**：高度不再从父级借，`.page-primary` 链路断不断都影响不到列表
- **`dvh` 而不是 `vh`**：手机地址栏伸缩时 `vh` 会跳，`dvh` 不会
- **`overscroll-behavior` 必须拆轴**：x 留 `contain`（表内横滚不抢浏览器右滑返回手势），
  y 改 `auto`（纵向永远允许链到 `.content`，不制造手势黑洞）
- `.tbl-bare`（嵌在卡片 / `.scroll-box` 里的小表）额外 `max-height: none`——
  外层已经限过，再套一层就是嵌套滚动，手指落在表上动不了

### 7.2 为什么不用「页面滚 + sticky 表头」

GitHub / Linear / Notion 的表是「页面滚 + `position: sticky` 表头」，只有一个滚动容器，最省事。
**本项目用不了**：`overflow-x: auto` 会把 `overflow-y` 一并变成 `auto`，该容器一旦成为 scroll
container，`sticky` 表头就只相对**它自己的 scrollport** 定位——容器不纵向滚动，表头跟着页面滚走。
**宽表 + 横滚 + sticky 表头三者绑死**，这是 CSS 的硬约束，不是实现选择。所以定宽宽表只能走
「单容器 + 显式高度」，与 AG Grid / Element Plus `height` / AntD `scroll={{ y }}` 同一条路。

### 7.3 不引入虚拟滚动

`PAGE_SIZE = 25`，物品价格 1000+ 条也分页，扫货列表有 `LIST_VIEW_LIMIT`。虚拟滚动要测容器高度，
与 §3.2「零测量」契约相冲，收益为 0。真出现不翻页的千行表再上（TanStack Virtual），
形态仍是 7.1 的单容器 + sticky 表头。

### 7.4 机器闸门（防复发）

`scripts/check-list-scroll.mjs`（`npm run check:scroll`，已进 `npm run check`）三条硬规则：

| # | 规则 | 为什么 |
|---|---|---|
| R1 | `.tbl-wrap` 不许 `flex: <grow≠0>` / `height: 100%` | 那是退回「靠父级供高」的旧模型，死区会原样复发 |
| R2 | `.tbl-wrap` / `.scroll-box` 的 `max-height` 只许 `var(--list-max-h)` | 禁止再出现 620 / 550 / 46vh / 24vh 这类逐页数字 |
| R3 | `overscroll-behavior` 只许拆轴写，纵向不许 `contain` | 简写会把纵向锁死；`.content`（根滚动容器）例外 |

### 7.5 迁移记录（v0.18）

- `employees.css`：`.tbl-wrap` 去掉 `flex`/`min-height`，改 `max-height` + 拆轴；`.tbl-bare` 加 `max-height: none`
- 撤销 `.emp-page > .page-primary { min-height: 700px }`（桌面）与 `440px`（≤719px）两处地板：
  表不再随父级高低变化，地板只剩「表封顶后留一条空带」的副作用
- `layout.css`：`.scroll-box` 从 `--scroll-cap: 24vh`（手机约 200px，井底）换成 `--list-max-h`；
  `--scroll-cap` 删除。`.page-primary` 语义收窄为「非列表型主区」（图表 / 看板）
- 清掉魔法数字：`economy.css` 620/550/46vh、`watch.css` `calc(100vh - 330px)`、`dashboard.css` 150px、
  `TrainingView` 288/200px、`LockedItemsView` 300px/46vh、`ConfigSyncPanel` 260px、
  `SettingsView` 320/400px、`StaffingEditor` 46vh、`ItemPricesView` 的 `:deep(.tbl-wrap)` flex 覆盖
- `deals.css`：删掉单页补丁 `.deals > .tbl-wrap { overscroll-behavior-y: auto }`（已全站生效）
- `headhunt/ResultTable.vue`：空态由 `table.emp { height: 100% }` 改 `.tbl-wrap { min-height: 220px }`
- `industry/CrossTable.vue`：外层去掉 `.tbl-wrap`（ShellTable 自己就渲染一个）——套两层＝两个滚动容器，
  外层 `max-height` 与内容等高、永远滚不动，只是多一圈边框（390/780 两档走查抓到的）

**实机核对结论（390×844 / 780×600，2026-12-13）**：`.tbl-wrap` 高度 = 62dvh（523 / 372），
`scrollHeight 1395 > clientHeight 511` 内部滚动生效，表头 sticky 生效，`overscroll-behavior-y: auto`，
`.content` 仍可整页滚动；行业页 39 行表在手机上横竖双向都能滑。
