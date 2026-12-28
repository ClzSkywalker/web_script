# bazaar 捡漏侧栏 · 技术文档

> 版本 v0.11 · 2026-12-08 起 · 状态：**P0 已实现（v0.17.8）**，v0.10 点商品名预填页面搜索框、v0.11 新增「清空搜索框」按钮（SD-5）
> 需求：[需求文档-bazaar侧栏](需求文档-bazaar侧栏.md) · 复用：[扫货技术文档](技术文档-扫货.md) 的 `threshold.ts` / `deals_items` / catalog

## 1. 文件清单

```
entrypoints/bazaar-assist.content.ts   隔离世界内容脚本：监听 tt-fetch → 累积 → 请求评定 → Shadow DOM 侧栏 → 点名字预填页面搜索框 + 复制
lib/deals/bazaarAssist.ts              纯函数：parseBazaarDetail / accumulateRows / poolBase / evaluateBazaarRows（登记 PURE_LAYER_FILES）
lib/deals/bazaarEval.ts                IO 层：SW 内读 IndexedDB settings + deals_items + catalog，调纯函数评定
lib/deals/index.ts                     barrel 导出以上两个模块
background.ts                          onMessage 增 MSG_BAZAAR_EVAL 分支（与 backup 消息共用监听器）
tests/deals.bazaar-assist.test.ts      纯函数单测（解析 / 分页 / 两类判定）
```

## 2. 数据流

```
Torn bazaar 页（main world）
  └─ dispatch window CustomEvent 'tt-fetch' {detail:{page:'bazaar', json}}
       ↓ 被动监听（隔离世界，window + document 双挂，按 detail 引用去重）
  parseBazaarDetail → BazaarFeed{info?, rows, start}
       ↓ accumulateRows（合并累积：同 bazaarID 后到覆盖、旧行保留；换店由 ownerId 判定清空）
  rows: BazaarRow[]  ── 250ms 防抖 ──> runtime.sendMessage(MSG_BAZAAR_EVAL, rows)
                                          ↓ SW
                              DB.init + getSetting('deals.settings') + DB.getAll('deals_items')
                              + loadCatalog()（页面 sell 为 N/A 时兜底）
                                          ↓
                              evaluateBazaarRows(rows, poolMap, settings, A.minProfit)
                                          ↓ BazaarDeal[]（按总利润降序）
  侧栏 render：点商品名预填页面搜索框 + 复制剪贴板（Clipboard API → textarea execCommand 回退）；底部「清空搜索框」按钮写空值
```

**为什么走 SW**：内容脚本运行在 torn.com 源，IndexedDB 属扩展源，读不到；评定统一在 SW 做，顺便保持「内容脚本零网络请求」。

## 3. 关键决策

| # | 决策 | 理由 |
|---|---|---|
| A1 | 数据源 = 页面 `tt-fetch` 事件，不抓 DOM、不发 ajax | 探针实测 JSON 已含 itemID/price/amount/sell；比 DOM 选择器稳、比自发请求合规（零流量） |
| A2 | 全程隔离世界，不引入 MAIN world 脚本 | 审核 C1 约束（v0.6.31 起无 MAIN world）；window 作为 EventTarget 跨世界共享，`tt-fetch` 与 `postMessage`/message 同理可监听 |
| A3 | 配置 A 基准优先用页面 `sell` | 页面价是即时的，catalog 是生成日快照；N/A 时回退 catalog，边界明确 |
| A4 | 池内物品不叠加 NPC 判定 | 同一挂单行出现两次会让用户误以为是两笔机会 |
| A8 | **判定单位 = 同名物品的全部挂单合计**（对齐扫货主模块 D21） | 不可堆叠物品只能一件一条上架：5 条 $120 利润的单条都不达标，合计 $600 才是真实收益。逐条判定会漏掉用户最想要的机会。先 `groupBazaarRows` 按 itemId 分组 → `aggregateRows` 合计 → `evaluateGroup` 判定；池外 NPC 同口径（`sell × 合计数量 − Σ(price × qty)`，含亏本行）。UI 显示最低单价 × 合计数量 + 挂单条数 |
| A9 | **锁定商品（`isBlockedForBuying`）直接排除**（2026-12-08 用户实机反馈） | 1 元店里带锁图标的商品花 $1 买的是**抽奖资格**而非物品本身（样本：`Cannabis` price=1 / sell=10000 / `isBlockedForBuying:true` / `percentage:-100`，界面显示锁 + 100.00%），按 `sell − price` 算出 +$9,999 纯属虚高。解析层记 `BazaarRow.blocked`，判定层**在合计之前**过滤掉（锁定行不贡献数量与成本），侧栏 meta 显示「跳过 N 件锁定」，空态明确说明。诊断按钮 ⓘ 导出前 3 条原始 JSON 用于定位字段 |
| A10 | **挂单行 `sell` 不是 NPC 回收价**（2026-12-08 用户两次实机反馈后修正到位） | 先发现 `Bottle of Pumpkin Brew` 页面 `Sell:N/A` 却显示 +$3,000（当时是 catalog 兜底补 `sell=0`）；删除兜底后又发现 `Box of Medical Supplies` 挂单行 `sell=300000`、详情 `Sell:N/A`、catalog `sellPrice=null`，仍虚报 +$8,507。**结论：挂单行的 `sell` 字段根本不是回收价**，不能作为任一方向的兜底源。最终修法：回收价唯一权威源 = catalog 官方 shops 派生价，后台经 `catalogSell` 字段注入，判定层只读它；挂单行 `sell` 降级为仅诊断导出 |
| A11 | **价格体系从底层分离**（2026-12-08 用户架构要求） | 用户指出「两套价格体系底层就该分开、不互相兜底，业务层才处理关系」。新增 `lib/deals/prices.ts`：品牌类型 `RecycleValue`/`MarketValue` + 并列 `PriceBook`；构造器只认自己的值、`null` 是权威信号；`threshold.pickBase` 成为唯一体系选择点；poller 两套报价各自归位回写；`lastKnownBase` 降为 deprecated 仅迁移读。规范与自动护栏见 [价格体系-分层规范.md](价格体系-分层规范.md) |
| A12 | **合并覆盖累积，换店按 ownerId 清空**（2026-12-09 用户实机反馈） | 进店扫到 3~4 个便宜货后，搜索其中一个并买完，列表只剩当前搜索命中——根因是搜索请求同样以 `start=0` 开批，旧逻辑把「start=0」当换店信号清空了全店累积。而 `tt-fetch` detail 只有响应 JSON，**无法区分搜索与进店/翻页**。修法：`start=0` 不再清空，`accumulateRows` 改为合并累积（同 `bazaarID` 后到覆盖=卖家改价/重上以最新为准，其余旧行保留）；换店清空改按 `getBazaarContent` 的 `ownerId` 变化判定（纯函数 `storeSwitched`）。买完/撤单的旧行在下次搜到该商品前不会消失，属快照类工具固有局限，脚注已明示 |
| A5 | 池外下限取配置 A 的 `minProfit` | 与用户已配置的「最低收益额」联动，避免大额百分比门槛刷屏；无需新增设置项 |
| A6 | Shadow DOM + 内联 CSS | 不依赖 Torn 类名（本轮探针未抓到 bazaar DOM，也不需要），避免样式互相污染 |
| A7 | 零新增权限 / 零新增网络 | `host_permissions` 已含 `www.torn.com`，`clipboardWrite` 已有；不新增 weav3r / Torn 请求 |
| A13 | **点商品名预填 / 清空页面搜索框（SD-5，2026-12-27 用户要求）** | 共用 `findBazaarSearchInput` + `setBazaarSearchValue`：仅写 bazaar 搜索框的 value（`HTMLInputElement.prototype.value` 原生 setter + 派发 `input` / `change`，React 受控输入可感知），读回校验后 `focus({preventScroll:true})` 光标置尾/置 0；**不按回车、不点放大镜、不提交表单、不发请求**，搜索与购买仍由用户手动完成。侧栏底部常驻「清空搜索框」按钮（`clearBazaarSearchInput` 写空值，反馈「✓ 已清空 / 未找到搜索框」）。搜索框定位不锁单一 Torn 类名：收集可见 text/search 输入框（placeholder/aria/name/class 含 search 或 bazaar），按「精确 `search...` 占位 + bazaar 语义 + 位于 bazaar 容器」打分，站点 header/nav 内扣分排除，取最高分；找不到则降级（填名时仅复制、清空时提示未找到）。风险与边界登记 SD-5 |

## 4. 事件契约（实测，2026-12-08）

```ts
// getBazaarContent
{ page:'bazaar', json:{ totalQuantity:141, name:'Antarctica',
    owner:{userId:4046030, playername:'Articunite'}, infobox:{...}, state:{...} } }

// getBazaarItems（分页，start=0/60/120，limit=60）
{ page:'bazaar', json:{ start:0, ID:4046030, list:[{
    bazaarID:120093381, armoryID:0, itemID:1084, amount:1, timestamp:1796737020,
    price:1, sell:75, cost:0, name:'Credit Card', type2:'Tools', aan:'A',
    percentage:-100, isBlockedForBuying:true, ... }] } }

// 锁定商品标志：isBlockedForBuying === true（$1 抽奖、不可直接购买）
// percentage 为负数（如 -100）对应界面显示的 100.00% 中奖概率，本身不作判据
```

解析归一化为 `BazaarRow{bazaarId, itemId, name, price, qty, sell, timestamp}`；`sell <= 0` → `null`。detail 为字符串 JSON 时也兼容（探针 `safe()` 会把 detail 序列化）。

## 5. 存储与权限

- **不新增任何表 / 索引 / 权限**：只读 `settings.deals.settings`、`deals_items`、`public/data/catalog/*.json`。
- **不写任何扩展数据**：本功能不落库、不进备份、不进云同步。
- `manifest` 不变；WXT 按 `*.content.ts` 约定自动注册内容脚本（与 `torn-chat-bridge.content.ts` 同机制，matches 收窄到 `bazaar.php*`）。

## 6. 测试

| 层 | 手段 |
|---|---|
| 解析 | `parseBazaarDetail`：getBazaarItems / getBazaarContent / 非 bazaar 页 / 字符串 detail / 脏行过滤 / sell=0→null |
| 分页 | `accumulateRows`：start=0 合并不清空（搜索场景锚点）/ 同 bazaarID 后到覆盖 / 去重 / 无 ID 行保留；`storeSwitched`：换店判定 + ownerId 未知不动 |
| 判定 | `evaluateBazaarRows`：池内 A（页面 sell）/ 池内 B（缓存 source 匹配）/ 基准缺失 / 池外 NPC / 利润下限 / 降序 / 失效物品落回池外；**不可堆叠合计** ×5（单条不达标合计达标 / 池外合计 / 合计含亏本行 / 分组 lowest+timestamp / 不同物品不合并）；**锁定商品** ×3（字段解析 / 截图锚点 Cannabis +$9,999 不进列表 / 混合挂单只算可买部分） |
| 全量 | `npm run check`（compile + lint + 1219 测试）全绿；价格体系专项护栏 `tests/deals.prices.test.ts` ×11（跨体系零兜底 + 源码扫描 + 回收价来源核对） |
| 实机 | 待在真实 bazaar 页核对：侧栏出现、分页累积、点名复制、Network 零新增请求；`ui-check.mjs` 不适用（它测扩展构建产物页面，不测第三方页注入） |

## 7. 已知限制

1. `tt-fetch` 是 Torn 内部事件名与 payload，可能随站点改版变化；解析集中在 `parseBazaarDetail`，4 秒诊断提示会明确告知，退路是重新用探针抓 DOM（需求 R1）。
2. 侧栏只读当前已加载的分页；用户不滚动就不会拿到后续商品（不主动发请求，刻意如此）。
3. 配置 B 基准来自扫货缓存，刚入池物品首轮无缓存 → 本次不展示（需求 R4）。
4. 页面 `sell` 是单件 NPC 回收价，与 catalog 的「各店收购价最高者」口径可能有细微差异；已明示来源。
5. 本次构建验证受沙箱批量删除保护拦截（WXT 清理旧 `.output` 目录触发，非代码问题）；内容脚本入口由 WXT 的 `*.content.ts` 约定保证，本地运行 `npm run build` 可确认 manifest 新增条目。
6. **累积为快照语义（A12）**：买完 / 卖家撤单的挂单行在下次搜到该商品前不会从列表消失（响应里没有它的行就无法覆盖），脚注已明示「下单前以页面实际为准」；换店（ownerId 变化）时才整体清空。

## 8. 修订记录

| 版本 | 日期 | 修订 |
|---|---|---|
| v0.1 | 2026-12-08 | 初稿：tt-fetch 事件数据源、隔离世界侧栏、池内/池外 hybrid 判定、零新增权限与请求 |
| v0.2 | 2026-12-08 | **不可堆叠物品合计修复**（用户实机反馈：一件一条上架的好货没进列表）：原实现对每行挂单单独判定，单条利润不达门槛就丢弃；改为先按 `itemId` 分组（bazaar 页只有一个卖家 = 扫货主模块 D21 的「物品 × 卖家」单位），复用 `aggregateRows` / `evaluateGroup` 按合计判定，池外 NPC 同口径。UI 行显示「最低单价 × 合计数量 · N条」。回归 ×5，`npm run check` 全绿（81 文件 / 1203 测试）。同期工作区出现另一路并发改动 `firstSeen.ts`，顺手补登记进 PURE_LAYER_FILES 以恢复纯函数层护栏 |
| v0.3 | 2026-12-08 | **锁定（$1 抽奖）商品排除**（用户实机反馈：带锁图标的商品被当成 $1 捡漏）：用户经探针 + 侧栏 ⓘ 诊断按钮导出原始字段，确认判据 `isBlockedForBuying === true`（样本 Cannabis price=1 / sell=10000 / percentage=-100，界面显示锁 + 100.00%，原虚报 +$9,999）。解析层记 `BazaarRow.blocked`，判定层在合计前过滤（锁定行不贡献数量/成本），侧栏 meta 显示「跳过 N 件锁定」、空态明确说明。新增 ⓘ 诊断导出按钮（复制前 3 条原始 JSON，本地剪贴板）。回归 ×3，`npm run check` 全绿（81 文件 / 1206 测试） |
| v0.4 | 2026-12-08 | **`Sell: N/A` 不再用 catalog 兜底**（用户实机截图反馈：Bottle of Pumpkin Brew 详情 Sell:N/A 却显示 +$3,000）：根因是 `bazaarEval.ts` 把 `sell=0` 当缺失、用 catalog 快照 $40,000 填充，而快照价可能是幽灵价/过期价（扫货 O1 教训）。删除兜底，`sell:null` 直接跳过，池内 A 也显示「基准待补」不产机会。回归 ×1（截图锚点），`npm run check` 全绿（81 文件 / 1207 测试） |
| v0.5 | 2026-12-08 | **价格体系底层分离（架构返工）**（用户「两套体系底层就分开、业务层才处理关系」）：新增 `lib/deals/prices.ts`（品牌类型 `RecycleValue`/`MarketValue`、并列 `PriceBook`、构造器只认自己的值、`null` 为权威信号）；`threshold.pickBase` 改为唯一体系选择点；`estimateBase` 改从 `priceBook` 选、旧 `lastKnownBase` 经 `legacyBaseToBook` 迁移；poller 两套报价各自归位回写；`bazaarAssist` 页面 sell 归回收价体系、缓存市场价归市场价体系；`bazaarEval` 不再 import catalog。新增规范 `docs/weav3r/价格体系-分层规范.md`（铁律 + 接入流程）与结构性护栏 `tests/deals.prices.test.ts`（源码扫描禁跨体系 `??`）。`npm run check` 全绿（82 文件 / 1215 测试） |
| v0.6 | 2026-12-08 | **挂单行 sell 不是回收价：回收价统一 catalog**（用户截图反馈「Box of Medical Supplies 怎么还是显示官方回收」）：该物品详情 `Sell:N/A`、catalog `sellPrice=null`，但挂单行 `sell=300000` 被当回收价算出 +$8,507。修正：`BazaarRow` 加 `catalogSell`（后台从 `catalogItemSellPrice` 注入，唯一权威源），判定层 `poolBase`/`officialRecycleValue` 只读它；挂单行 `sell` 降级为仅诊断导出；`RecycleSource` 收窄为 `'catalog'`（类型层面禁止 bazaar-page）；`baseSource` 去掉 `'page-sell'`。回归 ×2（Box 锚点 + Shark Fin 锚点），护栏 ×2（来源核对），`npm run check` 全绿（82 文件 / 1219 测试）。规范文档同步补充「同名不等于同源」铁律 |
| v0.7 | 2026-12-09 | **合并覆盖累积：搜索/买完不再弄丢其他便宜货**（用户实机反馈「搜完一个便宜货后列表只剩它，想看其他便宜货得清空关键词重扫全店」）：根因是搜索请求同样以 `start=0` 开批，旧逻辑把 start=0 当换店信号清空全店累积；而 `tt-fetch` detail 只有响应 JSON、无法区分搜索与翻页。修法（决策 A12）：`accumulateRows` 改合并累积——同 `bazaarID` 后到覆盖（卖家改价/重上以最新为准）、旧行保留；换店清空改按 `getBazaarContent` 的 `ownerId` 变化判定（新增纯函数 `storeSwitched`）；`BazaarFeed` 删 `reset` 字段；脚注补快照语义说明。回归 ×5（合并锚点 / 后到覆盖 / 去重 / 无 ID 行）+ 换店判定 ×2，`npm run check` 全绿 |
| v0.8 | 2026-12-22 | **新增「最高价卖点」字段**（用户「巴扎商品页的浮动弹窗……增加字段，展示在哪个地方卖是最高价」）：① `CountrySell` / `ShopSellLike` 加 `shop`，`buildBasis` 每国取最高时记下店名，`basisIn` 返回 `{ value, country, shop }`；② `bazaarEval` 改为与扫货配置 A 同源——`loadFreshSellBasis`（价格池 6h `sellShops`）优先、`buildCatalogBasis` 兜底，按 `recoveryCountries` 白名单取最高并注入每行 `bestRecycle`（basis 无该物品数据时回落 catalog 主城价 + `shopSell` 店名）；③ `BazaarDeal` 加 `baseCountry / baseShop`（配置 B 为 null），侧栏行新增第二行 `最高价：中文国名 · 店名 $基准价`，徽章/次行 title 带地点；④ 护栏 `tests/deals.prices.test.ts` 改为锁 `bestRecycle?.value ?? g.catalogSell`（仍禁 `g.sell`）。回归 ×4（池内/池外地点、配置 B 无地点、组内合并） |
| v0.9 | 2026-12-23 | **侧栏行内展示利润率**（用户「bazaar捡漏 这里需要展示利润点」）：利润列由仅显示绝对利润 `+$X` 改为 `+$X · Y.Y%`（`BazaarDeal.pct`，此前只在悬停 title 里可见），title 同步标注「全买利润与利润率」；利润列 `min-width` 76→104px 适配新宽度。判定逻辑与数据结构不变 |
| v0.10 | 2026-12-27 | **点商品名预填页面搜索框**（用户「点击的时候自动把我点击的物品名称输入到搜索框」）：`entrypoints/bazaar-assist.content.ts` 新增 `findBazaarSearchInput` / `fillBazaarSearchInput`（SD-5：原生 setter + input/change，只写值并聚焦，不提交/不点击/不发请求），点击行按钮时同时填搜索框 + 复制剪贴板，按钮反馈 `✓ 已填入 / ✓ 已复制 / 填入/复制失败`，foot 与 title 文案同步。文档登记 SD-5（`AGENTS.md` + `docs/common/安全设计决策基线.md`） |
| v0.11 | 2026-12-27 | **新增「清空搜索框」按钮**（用户「还需要增加一个按钮，清理搜索框，把里面的搜索词删掉」）：抽出 `setBazaarSearchValue` / `focusSearchInput`，新增 `clearBazaarSearchInput`（写空值 + input/change + 聚焦光标置 0，不提交搜索）；侧栏底部常驻 `.tci-foot-btn` 按钮，反馈 `✓ 已清空 / 未找到搜索框`。需求 F3.7 / 验收 #4、SD-5 边界同步 |
