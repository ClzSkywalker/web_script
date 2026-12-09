# bazaar 捡漏侧栏 · 需求文档

> 版本 v0.1 · 2026-12-08 · 状态：**P0 已实现（v0.17.8）**，待实机核对
> 上游：[AGENTS.md](../../../../AGENTS.md)（红线评估）、[扫货需求文档](需求文档-扫货.md)（复用物品池/阈值）、[通用行为探针调研流程](../../../../docs/通用行为探针-调研流程.md)

## 0. 摘要

用户反馈：扫到某人 bazaar 里的便宜货后，还要回后台逐个复制名字、回页面搜索，流程繁琐。方案：**打开任意玩家 bazaar 页时，页面右侧出现一个列表，标出该页的便宜商品；点商品名直接复制名字，用户自己在页面搜索与购买**。

扩展只做「发现 + 复制」，不搜索、不下单、不模拟任何游戏内操作。

## 1. 红线评估（按 AGENTS.md 先行）

| 项 | 判定 | 说明 |
|---|---|---|
| 被动监听页面自有事件 | ✅ 安全 | 监听 Torn bazaar 页自身 dispatch 的 `tt-fetch` CustomEvent，只读、零请求、零注入，风险等同查看 DevTools |
| 只读扩展本地数据 | ✅ 安全 | 物品池 / 阈值 / catalog 均来自扩展自己存的数据，经 SW 读取，不碰游戏站接口 |
| 点名写剪贴板 | ✅ 安全 | 纯本地写；沿用扫货 v0.11/v0.12 已审定的复制口径 |
| 仅增强显示 | ✅ 安全 | 搜索、比价后的判断、购买全部由用户手动完成 |
| 自动搜索 / 自动购买 / 模拟点击 | ⛔ 不做 | 明确排除，架构上不留口子 |
| 新增权限 / 域名 / 请求 | ✅ 无 | `www.torn.com` host 权限与 `clipboardWrite` 均已声明；不新增 weav3r 或 Torn 请求 |
| MAIN world 脚本 | ⛔ 不引入 | 遵守审核 C1「v0.6.31 起不再有 MAIN 世界脚本」，全程隔离世界实现 |

**结论：方案在允许范围内，可以开发。**

## 2. 调研结论（2026-12-08 探针实测）

用户按通用探针（实际命中 `torn` 预设）在 `bazaar.php?userId=4046030#/` 抓回 L1 报告。关键发现：

1. **商品数据以结构化 JSON 暴露在 `tt-fetch` 事件里**，无需抓 DOM 选择器：
   `window.dispatchEvent(new CustomEvent('tt-fetch', {detail:{page:'bazaar', json:…}}))`。
   - `getBazaarContent` → `{totalQuantity, name, owner:{userId,playername}, infobox, state}`
   - `getBazaarItems` → `{start, ID, list:[{bazaarID, itemID, name, price, amount, sell, cost, timestamp, …}]}`
   - **`itemID` 直接给出**，省掉「名称→ID」映射；**`sell` 是页面给出的官方 NPC 回收价**（比 catalog 快照新鲜）。
2. **分页**：`start=0/60/120`、`limit=60`，滚动加载；`searchname=` 是页面自己的搜索参数。`start=0` 只是「一次新查询批次」（进店/翻页/搜索都会触发，响应层面无法区分），侧栏**合并累积不清空**——搜索/买完一个便宜货后其他便宜货仍要可见；换店按 `getBazaarContent` 的 `ownerId` 变化清空（2026-12-09 修订，技术文档 A12）。
3. 报告未抓到 bazaar 区 DOM 快照（预设只挂了 `#chatRoot`），但本方案不依赖 DOM 选择器，故无需第二轮调研。

## 3. 功能需求

### F1 侧栏注入（P0）
1. 仅在 `www.torn.com/bazaar.php*` 注入；`document_start` 时机，Shadow DOM 隔离样式，不污染 Torn 页面。
2. 常驻右侧，可折叠 / 关闭；关闭后本次页面不再重建（刷新页面恢复）。
3. 头部显示卖家名与已扫描件数；无命中时显示明确空态，不显示误导性全量列表。

### F2 数据采集（P0）
1. 被动监听 `window` 与 `document` 上的 `tt-fetch`，按 detail 对象引用去重（双保险，同一事件只处理一次）。
2. 只认 `detail.page === 'bazaar'`；解析 `getBazaarContent` 元信息与 `getBazaarItems` 商品行。
3. 按 `bazaarID` 合并累积（同 ID 后到覆盖，旧行保留）；换店按 `ownerId` 变化清空；过滤无 itemID / 无价格 / 无数量的脏行；`sell ≤ 0` 归一化为 null（游戏内 Sell: N/A）。
4. 250ms 防抖后向 SW 请求评定；评定在途时合并为一次重评，不并发。
5. 4 秒内未捕获任何事件 → 侧栏显示「事件通道变更」提示，不静默空白。

### F3 判定口径（P0，hybrid 两段）
1. **先排除锁定商品**：`isBlockedForBuying === true` 的商品带锁图标，花 $1 买的是抽奖资格而非物品本身（界面显示 `100.00%` 概率），利润按 `sell − price` 算是虚高。这类商品在分组合计**之前**剔除，不贡献数量与成本；侧栏 meta 显示「跳过 N 件锁定」。
1. **官方回收价只认 catalog 官方 shops 派生价**（`catalogItemSellPrice`），由后台注入 `catalogSell`。**bazaar 挂单行的 `sell` 字段不是 NPC 回收价**，禁止参与任何判定（实测 Box of Medical Supplies 挂单行 $300,000、详情 `Sell:N/A`、catalog=null，曾虚报 +$8,507）。`catalogSell=null`（不可回收）的物品无论池内外都不产机会，不用任何值补位。
2. **判定单位 = 同名物品的全部挂单合计**（D21，与扫货主模块一致）：不可堆叠物品只能一件一条上架，逐条判定会漏掉「单条不赚、全买合计赚」的机会。bazaar 页只有一个卖家，按 `itemId` 分组即等价于「物品 × 卖家」。
2. **池内物品**（在扫货物品池内且未失效）：走该物品归属配置的展示门槛，与扫货页同口径——全买总利润 = `基准 × 合计数量 − Σ(挂单价 × 数量)`，$/ % 任一满足且 ≥ 最低收益额。基准：配置 A 用页面实时 `sell`；配置 B 用 weav3r 缓存 `lastKnownBase`（source 必须匹配，缺失则本次不判定）。
3. **池外物品**：合计利润 = `页面 sell × 合计数量 − Σ(挂单价 × 数量)`（含亏本行），≥ 配置 A 的 `minProfit` → 标「NPC回收」。`sell` 为 null 跳过。
4. 池内物品只走配置口径，不叠加 NPC 判定（同一物品不出现两次）；结果按总利润降序。
5. 每行显示：商品名（点击复制）、最低单价 × 合计数量（附挂单条数）、总利润、归属徽章；徽章 title 给基准价、来源与点位。

## 4. 明确不做

- ❌ 自动在 bazaar 页搜索框填名字、自动点击商品、自动购买
- ❌ 自己发 `bazaar.php` 的 ajax 请求（只读页面已收到的事件，不制造流量）
- ❌ 抓取 Torn 页面 React 内部状态 / fiber / 请求 token
- ❌ MAIN world 内容脚本（审核 C1）
- ❌ 任何系统通知（侧栏是被动展示，不打扰）

## 5. 已知风险 / 待实机核对

| # | 风险 | 处理 |
|---|---|---|
| R1 | `tt-fetch` 是 Torn 内部事件，可能随站点改版改名或改 payload | 4s 诊断提示；解析层集中在 `parseBazaarDetail`，改版只改一处。若通道彻底变化，退路是重新用探针抓 DOM 选择器（第二轮调研） |
| R2 | 隔离世界能否稳定读到页面 CustomEvent 的 `detail` 对象 | 按标准机制实现（window 作为 EventTarget 跨世界共享，与 `postMessage`/message 同理），需实机核对确认；已加 `null` 与字符串 JSON 双兼容 |
| R3 | 页面 `sell` 与 catalog `sellPrice` 口径可能有细微差异 | 页面 `sell` 优先（更新鲜），仅当其为 N/A 时用 catalog 兜底；徽章 title 明示基准来源 |
| R4 | 配置 B 缓存基准缺失时池内物品不展示 | 与扫货页粗筛降级一致；用户打开扫货页跑一轮后有缓存即恢复 |

## 6. 验收标准

1. 打开有挂单的 bazaar 页，侧栏出现且逐页累积商品数增长（start 0→60→120）。
2. 在扫货池配置一件该页物品 → 侧栏按配置门槛标「配置A/B」；池外低于 NPC 回收价的标「NPC回收」。
3. 点商品名 → 剪贴板得到准确名字，toast 式反馈「✓ 已复制」，页面搜索框无自动填充。
4. 全程浏览器 DevTools Network 无任何由本功能发出的新请求。
5. `npm run check` 全绿；实机核对脚本零异常。
