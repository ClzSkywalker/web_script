# Weav3r favorites 核心接口 · 浏览器扩展接入文档

> **状态：仅调研归档，禁止实现（review 2026-12-08）。** 本文描述的是逆向 Next.js Server Action +
> 搬运 Cookie / 监听 Cookie 恢复会话 / 有写副作用的收藏接口那条路，属于根目录 `AGENTS.md` 红线口径
> （模拟客户端操作、非官方接口爬取）覆盖的灰色地带。当前扫货实现走的是 weav3r **官方公开 API**
> （见 [需求文档-扫货.md](需求文档-扫货.md) / [技术文档-扫货.md](技术文档-扫货.md)），不使用本文任何方案；
> 本文保留仅作历史调研记录，若未来要动它必须先按 AGENTS.md 流程重新过红线评估并拿到用户确认。
>
> 约定：`<...>` 表示需替换的动态值；`[实测]` = 来自真实样本；`[推断]` = 来自客户端行为，首次接入抓包核对一次；不要硬编码任何 ID。
>
> **本文以一个核心接口为中心**：`POST /favorites` 传商品 ID 列表、返回对应数据。其余接口均为它服务（发现 ID、探活、恢复会话、验证凭证）。

---

## 0. 接口总览

| 角色 | 方法 | 路径 | 作用 |
|---|---|---|---|
| **核心** | POST | `/favorites` | 传 ID 列表，返回对应行情数据 |
| 服务 | GET | `/api/version` | 探测部署指纹，判断核心接口的动作 ID 是否过期 |
| 服务 | GET | `/api/auth/me` | 探活登录态 |
| 服务 | GET | `/favorites`（HTML） | 收集 JS 资源地址，用于发现动作 ID |
| 服务 | GET | `/_next/static/chunks/<file>.js` | 提取动作 ID |
| 服务 | GET | `/favorites`（`text/x-component`，无参） | 读取当前服务端收藏列表（只读） |
| 服务 | POST | `/login` | 登录换取 `session_id`（扩展场景可改为打开登录页） |

---

## 1. 核心接口：POST /favorites（传 ID 列表）

### 1.1 请求

```bash
curl 'https://weav3r.dev/favorites' \
  -X POST \
  -H 'accept: text/x-component' \
  -H 'content-type: text/plain;charset=UTF-8' \
  -H 'next-action: <动作ID>' \
  -H 'origin: https://weav3r.dev' \
  -H 'referer: https://weav3r.dev/favorites' \
  -H 'user-agent: <浏览器真实 UA>' \
  -b '<浏览器 Cookie>' \
  --data-raw '[[385,260,903,263,617,272,264,271,267,277,282,276,186,187,215,261,618,273,258,266,268,269,281,274,384,533,555,532,554,530,553,987,986,985,206,36,527,310,35,210,39,37,209,38,541,552,542,638,551,531,550,818,283,370,364,1080,1079,1082,1083,1078,1081,367,366,369,1029,817]]'
```

请求体 `[实测]`：外层数组 = 参数列表；内层数组 = 商品 ID（正整数）列表。上例为真实抓包样本（66 个 ID）。

### 1.2 响应

```
HTTP/1.1 200 OK
Content-Type: text/x-component
```

响应体是 React Flight 流（不是 JSON），携带传入 ID 对应的行情聚合数据。精确字段需抓一次成功响应确认。

### 1.3 失败响应

| 状态 | 特征 | 含义 | 处理 |
|---|---|---|---|
| 403 | HTML 挑战页 / `Cf-Mitigated: challenge` | Cloudflare 拦截 | 第 5 节弹验证流程 |
| 404 | `Missing action` / `UnrecognizedActionError` | 动作 ID 过期 | 第 2.1 节重新发现 |
| 302 | 跳 `/login` | 掉登录 | 第 2.3 节恢复会话 |
| 429 | — | 限流 | 按 `Retry-After` 退避 |

### 1.4 ⚠️ 写副作用（必读）

从站点客户端逻辑核实 `[推断]`：浏览器打开 favorites 页时会**自动**以"当前收藏列表"为参数调用本接口，服务端会**把传入的列表保存为该账号的收藏**，然后返回对应数据。因此：

- **传入的 ID 列表 = 调用后账号的收藏列表**。传与当前收藏不同的列表，账号收藏会被改写。
- 两种使用策略：
  - **策略 A（以读为目的）**：先用第 2.4 节的只读接口取当前收藏列表，再原样传回——数据拿到、收藏不变。
  - **策略 B（接受同步）**：直接传想要的 ID 列表，接受"收藏被更新为该列表"的副作用。
- 该动作幂等：同一列表重复传结果相同。**列表没变化就不要重复调用**。

---

## 2. 服务接口（为核心接口服务）

### 2.1 动作 ID 获取（`next-action` 头）

动作 ID 部署时生成，40–42 位十六进制。步骤：

1. `GET /favorites`（带 Cookie），从 HTML 提取所有 JS 地址：`/_next/static/chunks/<xxx>.js`；
2. 逐个 GET 这些 JS；
3. 在 JS 文本中匹配：`createServerReference)("<ID>", ..., "<动作名称>")`；
4. 识别核心动作：名称含 `syncUserFavoritesList` 或 `saveUserFavoritesList` 且参数为数组的收藏类动作（本地镜像样本 ID：`404ae76b1e8b0fc8b3c3408a5c197187ed2f6addf4` / `4088117c2519ddd2327972d4fc65a19df43de92c14`，仅示格式，实际以线上提取为准）；
5. `/login` 页面的动作 ID 需单独从 `/login` 页面的 JS 中提取。

**过期自愈**：核心接口返回 404 `Missing action` → 清缓存重跑步骤 1–4。

**辅助判据**：`GET /api/version` 返回 `{"buildId": "<字符串>"}` `[实测]`。缓存 buildId，调用前比对；变化则强制重新发现 ID（比等 404 更省请求）。

### 2.2 Cookie 获取

| Cookie | 必需性 | 获取方法 |
|---|---|---|
| `session_id` | 是 | 登录后服务端 `Set-Cookie` 下发；扩展场景由浏览器自动管理 |
| `cf_clearance` | 是（触发验证时） | 浏览器完成 Cloudflare 验证后自动写入；扩展场景无需手动搬运 |
| `w3b_sess` | 建议 | 固定 `1` |
| `cc_id` | 可选 | UUID v4，生成一次长期复用 |

**扩展场景的重要简化**：扩展从浏览器发起请求时，浏览器**自动附带**目标域的全部 Cookie（含 HttpOnly），无需读取、导出或拼接。只有非扩展环境（独立后端）才需要手动搬运 Cookie。

### 2.3 会话探活与恢复

探活：

```bash
curl 'https://weav3r.dev/api/auth/me' \
  -H 'accept: application/json, text/plain, */*' \
  -b '<浏览器 Cookie>'
```

响应 `[实测]`：`{"user": {...}}` 已登录 / `{"unavailable": true}` 临时故障 / `{}` 匿名。

恢复：扩展场景**不自动登录**——检测到匿名时 `chrome.tabs.create({url:'https://weav3r.dev/login'})` 打开登录页，由用户用 Torn API key 手动登录（可选：把 key 存 `chrome.storage` 后自动填充）。登录完成后监听 Cookie 变化（见第 5 节）恢复队列。

### 2.4 读取当前收藏（只读，供策略 A 使用）

```bash
curl 'https://weav3r.dev/favorites' \
  -X POST \
  -H 'accept: text/x-component' \
  -H 'content-type: text/plain;charset=UTF-8' \
  -H 'next-action: <读取动作ID：名称含 fetchUserFavoritesList，无参数>' \
  -H 'origin: https://weav3r.dev' \
  -H 'referer: https://weav3r.dev/favorites' \
  -H 'user-agent: <浏览器真实 UA>' \
  -b '<浏览器 Cookie>' \
  --data-raw '[]'
```

响应同为 Flight 流。该动作无副作用。

---

## 3. 浏览器扩展接入方案（Manifest V3）

### 3.1 为什么扩展可行（纯前端不行的问题全部消失）

| 障碍 | 扩展中的状态 |
|---|---|
| CORS / 预检 | 声明 `host_permissions` 后，扩展 fetch 不受 CORS 约束 |
| CORP | 扩展请求不受该头限制 |
| Cloudflare 边缘拦截 | 请求来自真实浏览器，UA/TLS 指纹天然一致，且自动带上已通过的 `cf_clearance` |
| Cookie 不可脚本化 | 浏览器自动附带，无需 JS 读取 |

### 3.2 manifest 要点

```json
{
  "manifest_version": 3,
  "host_permissions": ["https://weav3r.dev/*"],
  "permissions": ["cookies", "alarms", "tabs", "storage"],
  "background": { "service_worker": "background.js" }
}
```

- `cookies`：用于监听 `cf_clearance` 变化（第 5 节验证完成检测）；
- `alarms`：MV3 的 service worker 会休眠，定时任务必须用它；
- `storage`：持久化任务队列与缓存（SW 休眠后状态不丢）。

### 3.3 请求执行：两种通道

**通道 1（主）：service worker 直接 fetch**

```js
// background.js
const resp = await fetch('https://weav3r.dev/favorites', {
  method: 'POST',
  credentials: 'include',          // 必须显式 include 才会带 Cookie
  headers: {
    'accept': 'text/x-component',
    'content-type': 'text/plain;charset=UTF-8',
    'next-action': actionId,
    'origin': 'https://weav3r.dev',
    'referer': 'https://weav3r.dev/favorites'
  },
  body: JSON.stringify([idList])   // [[385,260,...]]
});
```

要点：
- `credentials: 'include'` 必须写，否则 Cookie 不附带；
- UA 不需要也不能手动设置——用浏览器自己的，保证与 `cf_clearance` 一致；
- ⚠️ `[需实测]`：service worker 发起的跨域 fetch 对 `SameSite=Lax` Cookie 的附带行为存在浏览器版本差异。若实测发现 Cookie 未附带（表现为一直被当作匿名/触发验证），改用通道 2。

**通道 2（兜底）：content script 同源执行**

在已打开的 weav3r.dev 标签页里注入 content script，由它在页面上下文发同源请求：

```js
// content script 内，天然 same-origin，Cookie 全附带
const resp = await fetch('/favorites', { method: 'POST', /* 同上请求头 */ });
```

特点：Cookie/SameSite/UA 全部天然正确，零配置；缺点是依赖站点标签页打开。推荐组合：**SW 调度 + 已有标签页时走通道 2，无标签页时 SW fetch 兜底**。

### 3.4 service worker 休眠处理

MV3 的 SW 空闲约 30 秒后休眠。要求：

- 任务队列、上次结果、动作 ID 缓存全部写 `chrome.storage.local`，SW 唤醒后恢复状态；
- 定时取数用 `chrome.alarms.create('fetch-favorites', { periodInMinutes: N })`，不要用 `setInterval`；
- 长流程（如等待用户完成验证）不能依赖 SW 常驻，用 storage 状态机 + alarms 轮询推进。

---

## 4. 请求流程（扩展场景）

```
alarms 触发 / 用户操作
        │
① GET /api/version → buildId 比对缓存
        ├─ 变化 → ② GET /favorites(HTML) → ③ GET JS 资源 → ④ 提取动作 ID → 更新缓存
        └─ 未变 ─────────────────────┐
                                     ▼
⑤ GET /api/auth/me → 登录态
        ├─ 已登录 ─────────────────┐
        ├─ unavailable → 下轮再试   │
        └─ 匿名 → 打开登录 tab，    │
            等 Cookie 变化后重探 ───┤
                                     ▼
⑥ POST /favorites（核心接口）
        ├─ 200 → 解析 Flight 流 → 结果写 storage → 通知前端页面
        ├─ 404 → 重新发现 ID → 重试一次
        ├─ 429 → 按 Retry-After 推迟
        ├─ 302 → 走 ⑤ 匿名分支
        └─ 403 → 第 5 节弹验证流程
```

调用节奏：全量 ID 单次调用拿全量数据；**列表无变化不调用**；两次调用最小间隔建议 ≥30–60 秒。

---

## 5. 403 → Cloudflare 验证弹窗处理（扩展核心流程）

### 5.1 识别

核心接口返回 `403`，且满足任一：

- 响应头含 `Cf-Mitigated: challenge`（扩展 fetch 可读响应头）；
- 响应 `content-type` 为 `text/html`（本应返回 `text/x-component`）；
- 响应体是 HTML 挑战页。

### 5.2 处理流程

```
核心接口 403
        │
① 暂停任务队列，storage 置状态 state='awaiting-verification'
        │
② 弹出验证窗口（真实 tab/窗口，用户可见）
   chrome.windows.create({
     url: 'https://weav3r.dev/favorites',
     type: 'popup', width: 480, height: 640
   })
   → Cloudflare 托管挑战通常由页面 JS 几秒内自动完成；
     交互式挑战（勾选框）由用户手动点击。
        │
③ 检测验证完成（两种方式，推荐 A）
   A. chrome.cookies.onChanged 监听 weav3r.dev 的 cf_clearance
      被写入/更新 → 视为验证通过（精确、事件驱动）
   B. 兜底轮询：alarms 每 3–5 秒发一次 GET /api/version，
      返回 200 JSON 即通过；设总超时（建议 5 分钟）
        │
④ 通过后：state='ready' → 恢复队列 → 原请求重试（仅一次）
   失败/超时 → chrome.notifications 通知用户，停止本批次（不硬重试）
        │
⑤ 验证窗口可保留供用户确认，或提示后关闭
```

### 5.3 实现约束（易错点）

1. **不要**在 service worker 里 fetch 挑战页并试图解析——挑战靠浏览器执行 JS 通过，SW 里没有 DOM 环境；
2. **不要**用 iframe 内嵌挑战页——挑战页 CSP（`frame-src` 仅允许 challenges.cloudflare.com）会阻止嵌入；
3. **不要**自动重试 403——验证未完成前重试只会刷新挑战状态、延长等待甚至触发更严格的拦截；
4. 验证必须发生在**用户可见的真实 tab/窗口**中，扩展无法替代用户完成交互式挑战；
5. `cf_clearance` 与 `session_id` 由浏览器统一管理，验证通过后自动生效，**无需任何手动搬运**。

### 5.4 降低 403 触发频率

- 列表无变化不调用（幂等接口的重复调用是纯风险）；
- 单次全量调用，避免拆成高频小请求；
- 保持浏览器环境稳定（同一浏览器配置文件，避免频繁换 UA/代理）；
- 请求间隔拉长，跟随人工使用节奏。

---

## 6. 长期运行保障

| 机制 | 做法 |
|---|---|
| 动作 ID 生命周期 | buildId 探测 + 404 自愈重新发现；ID 缓存存 `chrome.storage` |
| 会话生命周期 | 每批次前探活 `/api/auth/me`；匿名 → 打开登录页由用户恢复 |
| 验证生命周期 | Cookie 由浏览器管理；403 → 弹窗流程，`cookies.onChanged` 事件驱动恢复 |
| 限流 | 429 按 `Retry-After` 推迟；连续失败即停并通知，不无限重试 |
| SW 休眠 | 状态全部持久化到 storage；定时用 alarms，不用 setInterval |
| 数据缓存 | 上次成功结果 + 时间戳存 storage；列表未变直接用缓存 |
| 可观测性 | 每次失效与恢复写日志（扩展本地），便于排查"为什么又被 403" |

---

## 7. 注意事项

- **写副作用**：核心接口会把传入 ID 列表保存为账号收藏（第 1.4 节），选好策略 A/B。
- **凭证安全**：`session_id`、Torn API key 等同账号凭证；存 `chrome.storage` 时注意扩展数据未加密，不要把 key 写进代码或日志。
- **UA 一致性**：扩展场景用浏览器真实 UA，天然一致；不要在请求里覆盖 UA 头。
- **响应解析**：`text/x-component` 是 Flight 流不是 JSON；可在 content script 里让页面自身消费，或抓一次成功响应确认字段结构后自行解析。
- **待实测项**：① SW fetch 对 `SameSite=Lax` Cookie 的附带行为（决定通道 1 是否可用）；② 核心接口响应字段结构；③ `/login` 页动作 ID 的提取。
