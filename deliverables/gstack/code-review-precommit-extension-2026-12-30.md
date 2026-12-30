# 待提交代码高标准审查报告（Torn 工作台扩展 v0.23.10 → v0.23.24）

**日期**：2026-12-30
**场景**：代码审查 + 提交前门禁（Code Review / Pre-commit Gate）
**参与成员**：产品官（主审） + 安全卫士（OWASP+STRIDE + Torn 红线） + 质量门神（QA 构建与测试）
**审查范围**：`git status` 全部待提交改动 —— 43 个已跟踪修改文件（+1189/-2246）+ 15 个未跟踪新增文件（alarm 模块 7 个 ts + app/store、MoneyInput、jumpTargets、travelStatus、birds-ambience.ogg、alarm.model/travel.eta 测试、3 篇方案文档、4 个新用户脚本）+ 删除 `torncity/scripts/local/Crime Morale 修复版.js`。版本跨度 v0.23.10 → v0.23.23（代码注释已出现 v0.23.24）。

---

## 📌 TL;DR（执行摘要）

- 整体结论：**🔴 不通过（No-Go）** —— 不建议按当前工作树直接提交。
- 阻塞项 **3 个**：① `lib/core/db.ts` v16 迁移把 `rings` 建表嵌进 `giveaway_entry` 分支，**存量用户永远建不出 rings 表**（QA 已用 fake-indexeddb 实证）；② `views/overview/StatusStrip.vue:143/:199` 两个 TS 错误，`npm run compile` / `npm run check` 直接失败；③ `package.json` 版本仍是 0.23.9，版本记录已写到 v0.23.23 且 v0.23.24 改动无条目。
- 单测 / lint / 滚动契约 / wxt build / 4 个新脚本语法均绿（125 文件 1817 用例全过）；扩展侧新功能红线自查通过。
- 下一步：修完 3 个 P0 + 4 个 P1（deals 主路径特殊过滤漏判、alarm 快照缺域写 0、首次开启全员 fire-now、scanAlarms 并发）再提交；P2 清单可迭代。

---

## 🎯 核心结论卡片

| 项目 | 内容 |
|------|------|
| Go / No-Go | 🔴 No-Go（修完 P0+P1 可转 🟢 Go） |
| 严重度分布 | 🔴 3 / 🟠 7 / 🟡 12 / 🟢 优化 5（去重合并后） |
| 关键行动项 | 12 条（P0 3 条 / P1 7 条 / P2 2 条） |
| 门禁实测 | vitest 1817 ✅ / vue-tsc ❌ 2 错 / eslint ✅ / scroll 契约 ✅ / wxt build ✅ / node --check ×4 ✅ |
| 建议负责人 | 扩展作者（P0-1/P0-2 代码修复 + 迁移测试）、文档维护（P1 登记/死链/版本号） |

---

## 1. 各成员核心结论

### 🔍 产品官（代码质量与架构主审）
- 核心判断：**不建议直接提交**。架构分层与纯函数设计质量高（alarm 纯函数层入 `PURE_LAYER_FILES`、`parseTravelEta` 统一口径、`readyAction` 状态机有单测），但存在 2 个 🔴 与 4 个 🟠，其中 `db.ts` 迁移是存量用户功能全废级缺陷，`stores/deals.ts:380` 漏判导致特殊过滤在主路径失效。
- 关键建议：修 `db.ts` 嵌套 + 补 v15→v16 用例；修 StatusStrip 两个类型错误后重跑 `npm run check`；抽 `admitA` 单一实现；alarm 快照按域存 `undefined`；`readyAction` 首次只写基线不 fire；`scanAlarms` 加模块级单飞。

### 🛡️ 安全卫士（OWASP+STRIDE + Torn 红线）
- 核心判断：**扩展侧红线自查通过**（只读 `user/travel,cooldowns,bars`，1 分钟一跳≈1% 额度，走既有 API 限速；无新增 npm 依赖、无新增 manifest 权限、无 `externally_connectable`/`web_accessible_resources` 变更；全 diff 无 innerHTML/v-html/eval）。真正要处理的是合规登记与一个 DB 迁移缺陷（与主审同源）。
- 关键建议：本地破解助手属**灰区踩线但开关锁死**（`autoSendThresholdPref` 恒 0、`bindNativeAction` 直接 return false、上传路径短路、每次点击最多提交一次）——须补 **SD-6** 基线登记；4 个新脚本补来源登记（`online/cRaCked.js` 明确标「禁止安装，仅参考」）；`offscreen-copy.js` `audio:play` 校验 url 与 sender；`alarm.settings` 读侧过 `normalizeRingRef`。
- 交叉验证：本地破解助手仅只读 GET `pp-api.sokin.xyz`（无 key/身份/上传）；cRaCked 为 MIT 且本地副本保留署名（缺登记行）；7747 vs 7748 行差异仅为删 `@updateURL/@downloadURL` 两行。

### ✅ 质量门神（QA 测试与构建）
- 核心判断：**No-Go**。实测 `npm test` 125 文件 1817 用例全过（17.5s）、lint 0 错、scroll 契约过、wxt build 过（5.22 MB，ogg 已打包）、4 新脚本 `node --check` 全过；但 `npm run compile` 退 2（2 个 TS 错误），且自建 fake-indexeddb 探针实证 v15→v16 迁移 `has rings = false`、`DB.put(rings)` 抛 `NotFoundError`。`npm run check` 会在 compile 第一步就断。
- 关键建议：P0 修完并补 DB 迁移测试后转 Go；测试缺口按优先级补：DB 迁移 → alarm 副作用层（fire 幂等/并发/prune/playRing 降级）→ `travelStatus` → `MoneyInput.parse` 抽 lib；`giveaway.repo.test.ts:32` 版本断言从 `>=15` 改回精确值。

---

## 2. 综合审查发现（去重合并后按严重度排序）

| # | 严重度 | 类别 | 位置 | 问题描述 | 建议 | 来源成员 |
|---|--------|------|------|---------|------|---------|
| 1 | 🔴 | bug/迁移 | `torncity/extension/lib/core/db.ts:159-166` | v16 的 `rings` 建表块被嵌进 `if (!contains('giveaway_entry'))` 分支且缩进断裂；存量用户（v15 已有该表）升级时整块跳过 → `rings` 永不创建 → `saveUserRing` 抛 NotFoundError（UI 只显示「上传失败」），用户铃声静默回退（**全新安装 oldVersion 0 不受影响**，这也是 1817 用例全绿仍漏过的原因） | 把 `rings` 块移到 `giveaway_entry` 分支外，`ge.createIndex('by_task','taskId')` 恢复独立行；补 v15→v16 迁移测试（断言 `rings` 存在且 `by_task` 索引仍在） | 主审 + 安全卫士 + QA |
| 2 | 🔴 | bug/类型 | `torncity/extension/views/overview/StatusStrip.vue:143`、`:199` | TS7053：`CD_CAP_SEC[key]`（`CD_CAP_SEC` 只有 drug/booster，key 含 `'medical'`）；TS2322：`let mini: BarDef['mini'] = null`（可选属性不含 null）。`npm run compile` / `check` 失败；`版本记录.md` v0.23.23 声称 vue-tsc 全过与实际不符 | `const cap = key === 'medical' ? 0 : CD_CAP_SEC[key]`（或 `Partial<Record<...>>`）；`mini` 声明 `| null` 并把接口改为 `mini?: {...} | null` | 主审 + QA |
| 3 | 🔴 | 发布信息 | `torncity/extension/package.json`（version）、`docs/版本记录.md` | `package.json` 仍 0.23.9（构建产物 manifest 也是 0.23.9），版本记录已写到 v0.23.23；代码注释已出现 v0.23.24（`StatusStrip.vue:142`、`stores/overview.ts`）但无对应条目，且正是 v0.23.24 改动引入 #2 | bump 到 `0.23.24`（或合并为 0.24.0）并补 v0.23.24 版本记录条目；提交前重跑 `npm run check` | QA + 主审 |
| 4 | 🟠 | bug | `torncity/extension/lib/stores/deals.ts:380` | 页面扫描 `scanNow` 配置 A 准入漏 `|| !!i.special`（`poller.ts:610` 已加）→ 配置 A 且白名单无国回收的特殊物品（主用例 Xanax）在页面/主路径被过滤，特殊过滤只在后台路径生效 | 抽 `admitA(item, basis, wl)` 单一实现，或两处同步补 `|| !!i.special` | 主审 |
| 5 | 🟠 | bug/状态一致 | `lib/stores/overview.ts:106-142`、`lib/app/alarm.ts:225-243` | 关掉 CD/能量神经类提醒后 `buildLiveSnapshot` 的 `cds`/`bars` 为 undefined（首份快照为全零并保留）→ 盖到 `live` 后状态栏显示 CD「就绪」、能量「0/? 已满」，与真实相反 | 快照按域存 `undefined`（未扫）而非 0；`liveFromAlarmSnapshot` 遇 undefined 保留 `prev` 字段；或加 `scanned:{travel,cds,bars}` 标志 | 主审 |
| 6 | 🟠 | bug/体验 | `lib/app/alarm.ts:278-295`、`lib/core/alarm/model.ts:145-154` | `readyAction(null, x, readyNow=true)` 返回 `'fire-now'` → 首次点保存开启提醒时，此刻就绪的 CD/能量/神经（最多 5 项）立刻弹通知 + 循环响铃，无基线种子 | `existing == null && readyNow` 只写基线 `firedAt=now` 不 fire，仅「未就绪→就绪」翻转才响；补 `readyAction` 单测 | 主审 |
| 7 | 🟠 | 并发 | `lib/app/alarm.ts:192-247`、`lib/core/alarm/registry.ts:36-49` | `scanAlarms` 三路可并发（60s tick / `alarm:scan-now` 每次开弹窗 / `configureAlarmScan` 的 `void scanAlarms()`）；registry 读-改-写全量，并发丢更新 → 丢 `firedAt` 重复响、丢 travel 记录重排 | `scanAlarms` 加模块级 `inflight` 单飞 promise（参照 `overview.ts:gatesPromise`）；registry 写可叠 `core/locks.ts` | 主审 + QA |
| 8 | 🟠 | 合规/基线 | `torncity/scripts/local/Torn-Crime-破解助手.js:4784`（`placeSuggestedCharacter`）、`:5204/:5415/:5467` | 本地破解助手「点击建议字符 → 原生 setter + `_valueTracker` + `InputEvent` 提交一次猜测」属灰区踩线，用户已确认但**未登记进 `安全设计决策基线.md`**（AGENTS.md 强制要求新增取舍先登记）；基线只有 SD-1..SD-5 | 补 **SD-6**，写死边界约束：`autoSendThresholdPref` 恒 0（:228）、`bindNativeAction` return false（:4978）、上传双保险短路（:5989、:6783-6785）、移除 `@updateURL/@downloadURL`、每次点击最多提交一次 | 安全卫士 |
| 9 | 🟠 | 合规/登记 | `torncity/extension/docs/reference/第三方脚本来源.md` | 4 个新脚本（`local/Torn-Crime-破解助手.js`、`local/Torn-Crime-邮件诈骗.js`、`online/cRaCked.js`、`online/torn-crime-crack-helper.js`）全仓文档 0 命中，未登记来源/版本/借了什么；`online/cRaCked.js` 为踩线原件（默认自动提交阈值 + 上传 `pp-api.sokin.xyz` + `@updateURL`）却无禁装标注 | 补 4 行登记；两个 online 原件行内显式写「会自动化游戏操作/上传数据，禁止安装，仅参考」；`local` 两个写明改编点与只读第三方域名 | 安全卫士 + 主审 + QA |
| 10 | 🟠 | 文档/死链 | `README.md:21`、`docs/项目总览.md:12`、`docs/reference/第三方脚本来源.md:18` | 删除 `Crime Morale 修复版.js` 后 3 处仍指向旧路径（项目总览本次还把版本改成 fix.3 却没改路径，来源登记还是 fix.2）；新文件名 `Torn-Crime-邮件诈骗.js` 无人引用 | 三处改指 `torncity/scripts/local/Torn-Crime-邮件诈骗.js` 并同步 fix.3 | 安全卫士 + 主审 + QA |
| 11 | 🟡 | 健壮性 | `lib/core/alarm/runner.ts:11,19-27` | `activeNotif` 只在 SW 内存，SW 30s 空闲回收后丢失 → 下一个到点新开第二张通知卡（`requireInteraction` 旧卡还在），多闹钟合并仅在 SW 未回收窗口成立 | 把 `{id,title,message,count}` 落 `chrome.storage.session/local` 并启动读回 | 主审 |
| 12 | 🟡 | 性能 | `lib/core/alarm/ring.ts:42-47` | 用户铃声 3MB blob → data URL（base64 ≈4MB）每次响铃都塞进 `runtime.sendMessage` | 直接传 Blob（结构化克隆支持）或 offscreen `URL.createObjectURL`；注释补数值依据 | 主审 |
| 13 | 🟡 | 死代码/一致性 | `lib/app/alarm.ts:361-367`、`:71-75`；`lib/core/configSync/model.ts:72` | `normalizeRingRef` 全仓无调用（死代码），且 `alarm.settings` 进 sync 域后读侧不归一（导入配置可写任意串）；自写 `clampInt` 与 model 的 `clampLeadSeconds/clampAutoStopSec` 语义不一致（负数→0 vs →30） | 读侧也过 `normalizeRingRef`；clamp 统一走 model；删或接入死函数 | 主审 + 安全卫士 |
| 14 | 🟡 | DRY | `lib/core/alarm/scheduler.ts:28`；`lib/stores/overview.ts:455-461`；`poller.ts:537-548` vs `stores/deals.ts:454-464`；`travelStatus.ts` fmtSec vs `StatusStrip.vue:86-91` | 四处重复实现：`isSameFlight`（model 版只有测试用）、overview `for` 循环空转两轮（`if (k!=='medical') continue`）、特殊命中文案两份、`fmtSec` 两份 | 各自收敛为单一实现并补对应单测 | 主审 + QA |
| 15 | 🟡 | 边界/语义 | `lib/stores/overview.ts:206-214`；`lib/deals/threshold.ts:104`；`lib/deals/bazaarAssist.ts:265-285` | ① `alarm.live` 预填只判 `fetchedAt > boot.at`，无 max-age，提醒全关隔天打开会拿几天前快照预填；② `discountVsBase` 用 `specialBase ?? base` 兜底，让配置 B 市场价冒充回收基准（违背文档「基准缺失→不命中」），现有 4 条单测只覆盖 `base=null`；`poller.ts:703 refreshNow()` 唯一未传 `recycleBest` 的入口；③ 特殊命中无基准时 `base: ... ?? 0` + `baseSource: 'sellPrice'` 类型谎言 | 加 max-age（如 5 分钟）；`discountVsBase` 不退回 base 并补不变量测试；`base` 允许 null，UI 走「基准待补」 | 主审 |
| 16 | 🟡 | 测试缺口 | `tests/`、`lib/app/alarm.ts`、`core/alarm/*` | ① DB v16 迁移 0 测试，且 `giveaway.repo.test.ts:32` 把 `toBe(15)` 放宽成 `>=15` 导致唯一版本闸失效（#1 漏网原因）；② alarm 副作用层（registry/scheduler/runner/ring/notify）0 覆盖，`fireAlarm` 幂等/并发/`pruneRecords` 30 分钟后可再响/`fireTestAlarm` 后 `activeNotif` 未重置/`playRing` 三条降级路径全无测试；③ `travelStatus.ts`、`jumpTargets.ts` 0 测试；④ `MoneyInput.vue` 的 `parse`（40k/4万/0.5m/千分位/负值）0 测试且写在 SFC 内测不到；⑤ `parseTravelEta`/`checkSpecial`/`mergeAlarmText` 若干边界未断言 | 按序补：DB 迁移（精确 `=== 16` + rings 断言）→ alarm 副作用层 → `travelStatus` → `MoneyInput.parse` 抽到 lib；flaky 审查结论：新增/改动测试均显式传时间，无真实定时器/chrome API/网络，无 flaky 风险 | QA + 主审 |
| 17 | 🟡 | 安全（纵深防御） | `public/offscreen-copy.js:46-52` | `audio:play` 不校验 url 与发送方（`new Audio(String(msg.url||''))`，只校验 `msg.target`），任何扩展上下文可让它加载任意外链音频（当前自家代码不发） | 只放行 `chrome-extension://<id>/` 与 `data:audio/`，加 `sender.id === chrome.runtime.id` | 安全卫士 |
| 18 | 🟡 | 安全/额度 | `entrypoints/background.ts:528`、`entrypoints/popup/App.vue:134` | `alarm:scan-now` 无节流，每次开弹窗就发，连发一路打到 API 限速闸（不越 100/min 但白烧额度） | 加 5s 最小间隔或复用既有 poke 节流 | 安全卫士 |
| 19 | 🟡 | 输入校验 | `lib/app/alarm.ts:339-346` | `saveUserRing` 只校验体积 ≤3MB 不校验 MIME（`accept="audio/*"` 仅提示） | 加 `file.type.startsWith('audio/')` 兜底 | 安全卫士 |
| 20 | 🟡 | 供应链/隐私 | `torncity/scripts/local/Torn-Crime-邮件诈骗.js:13`、`:1695-1698`；`Torn-Crime-破解助手.js:81`、`:6663` | 邮件诈骗脚本 `@require unpkg.com/jquery@3.7.0` 无 SRI（CDN 被投毒即任意代码），并在 `unsafeWindow` 覆盖 fetch（只读旁路克隆，不改参数）；破解助手 `COMMUNITY_SYNC_ENABLED=true` 只读 GET `pp-api.sokin.xyz`，`registerClient` POST 目前不可达 | jQuery 本地化或去依赖；登记表写明 fetch hook 是只读旁路、破解助手仅只读 GET 无上传，后续勿放开 `registerClient` | 安全卫士 |
| 21 | 🟡 | 文档一致性 | `docs/项目总览.md`、`torncity/extension/docs/README.md`、`docs/版本记录.md` | `项目总览.md` 工作台版本仍写 v0.23.6（既有漂移）；`extension/docs/README.md` 闹钟条目只写「P0 已实现（v0.23.9）」未提 P1（上传铃声/5 类提醒/alarm.live 快照） | 顺带修正两处；版本记录条目里 v0.23.23「vue-tsc 全过」需按 #2 修正后重新核对 | 主审 + QA |
| 22 | 🟢 | 优化/a11y | `views/overview/KpiGrid.vue:4,12,23,40`、`StatusStrip.vue:22` | 整卡 `@click` 跳转但元素是 `<div>`，无 `role/tabindex/keydown`，键盘不可达 | 补 `role="link" tabindex="0" @keydown.enter` | 主审 |
| 23 | 🟢 | 优化/UI 一致 | `views/DealsView.vue:106` vs `:146` | 列表视图「特殊」在「已售」之前（已售+特殊只显示特殊），卡片视图两者都显示 | 统一徽章优先级 | 主审 |
| 24 | 🟢 | 优化/注释 | `lib/core/alarm/model.ts:129-138` | `mergeAlarmText` 标题计数封顶 6，第 7 条后既不计数也不追加正文，语义靠猜 | 注释写明「超过 6 条只展示前 6 条」 | 主审 |

**做对了、值得保留的部分**：alarm 纯函数层 + `PURE_LAYER_FILES` 登记分层干净；`parseTravelEta` 统一 v1 口径（修掉 `arrival_at` 恒 null 的真 bug）；`loadRecycleBest` 明确隔离「只服务特殊规则、不改配置 A/B 基准」；版本记录对 2026-12-30 多次裁定（撤销顶部跳转条、7 卡→4 卡、分母改上限）记录完整可追溯；`MoneyInput.vue` 解决受控回写根因思路正确；安全卫士确认扩展侧红线自查通过、无新增依赖/权限、无注入面。

---

## ✅ 行动清单

| # | 行动 | 负责方 | 紧急度 | 期望完成 |
|---|------|--------|--------|---------|
| 1 | 修 `lib/core/db.ts:159-166`：`rings` 建表块移出 `giveaway_entry` 分支，恢复 `ge.createIndex` 缩进；补 v15→v16 迁移测试；`giveaway.repo.test.ts` 版本断言改精确 `=== 16` 并断言 `rings` 存在 | 扩展开发 | P0 | 提交前 |
| 2 | 修 `StatusStrip.vue:143/:199` 两个 TS 错误，重跑 `npm run check` 全绿 | 扩展开发 | P0 | 提交前 |
| 3 | bump `package.json` 到 `0.23.24`（或 0.24.0），补 v0.23.24 版本记录条目（含 CD_CAP_SEC 改动） | 扩展开发 | P0 | 提交前 |
| 4 | `lib/stores/deals.ts:380` 补 `|| !!i.special`，抽 `admitA` 单一实现 | 扩展开发 | P1 | 提交前 |
| 5 | alarm 快照缺域不写 0（按域 undefined + 保留 prev）；`readyAction` 首次只写基线不 fire；`scanAlarms` 加单飞 | 扩展开发 | P1 | 提交前 |
| 6 | `安全设计决策基线.md` 补 SD-6（本地破解助手红线取舍 + 边界约束清单） | 文档维护 | P1 | 提交前 |
| 7 | `第三方脚本来源.md` 补 4 个新脚本登记行；两个 online 原件标「禁止安装，仅参考」 | 文档维护 | P1 | 提交前 |
| 8 | 清 3 处 `Crime Morale 修复版.js` 死链（README.md:21、项目总览.md:12、第三方脚本来源.md:18），同步 fix.3 | 文档维护 | P1 | 提交前 |
| 9 | 补测试：alarm 副作用层（fire 幂等/并发/prune/playRing 降级/activeNotif 重置）、`travelStatus`、`MoneyInput.parse` 抽 lib | 扩展开发 | P2 | 下次迭代 |
| 10 | 安全加固：offscreen `audio:play` 校验 url+sender；`alarm:scan-now` 节流；`saveUserRing` MIME 校验；读侧 `normalizeRingRef` | 扩展开发 | P2 | 下次迭代 |
| 11 | 健壮性：`activeNotif` 落 storage 防 SW 回收丢合并；ring 改传 Blob；alarm.live 预填加 max-age；`discountVsBase` 不退回 base | 扩展开发 | P2 | 下次迭代 |
| 12 | 文档收尾：`项目总览.md` 版本漂移、`extension/docs/README.md` 闹钟 P1 描述 | 文档维护 | P2 | 下次迭代 |

---

## 🔧 修复记录（2026-12-30，按本报告逐项修复）

> 修复后核对：`npm run check` 全绿（133 文件 / 1843 测试）、`wxt build` 通过（5.23 MB，manifest 0.23.25）；`tmp` 自检为空。

| 项 | 状态 | 修复位置 |
|---|---|---|
| 🔴1 DB v16 迁移 | ✅ 已修 | `lib/core/db.ts` rings 块移出 `giveaway_entry` 分支；新增 `tests/db.migration-v16.test.ts`（v15→v16 断言 rings 存在可写）；`giveaway.repo.test.ts` 版本断言 `=== 16` + rings |
| 🔴2 StatusStrip TS | ✅ 已修 | `views/overview/StatusStrip.vue`（`mini: BarDef['mini'] \| null` 等），`vue-tsc` 通过 |
| 🔴3 版本号 | ✅ 已修 | `package.json` 0.23.9 → 0.23.25；`版本记录.md` 新增 v0.23.25 条目 |
| 🟠4 deals 主路径特殊过滤 | ✅ 已修 | `lib/deals/countryFilter.ts` 新增 `admitA`，poller 与 `stores/deals.scanNow` 共用 |
| 🟠5 alarm 快照缺域写 0 | ✅ 已修 | `AlarmLiveSnapshot.cds/bars` 可 null；`buildLiveSnapshot` / `stores/overview.ts` 按域合并 + 5 分钟 max-age |
| 🟠6 首次开启全员 fire-now | ✅ 已修 | `readyAction` 新增 `seed`；`app/alarm.ts scheduleReadyLike` 只写基线不 fire |
| 🟠7 scanAlarms 并发 | ✅ 已修 | `app/alarm.ts` 模块级单飞；`core/alarm/registry.ts` 写操作串行锁 |
| 🟠8 破解助手基线登记 | ✅ 已修 | `docs/common/安全设计决策基线.md` 新增 SD-6 + 变更记录 |
| 🟠9 4 个新脚本登记 | ✅ 已修 | `docs/reference/第三方脚本来源.md` 补 4 行（online 原件标「禁止安装，仅参考」） |
| 🟠10 死链 | ✅ 已修 | `README.md`、`docs/项目总览.md`、`第三方脚本来源.md` 三处改指 `Torn-Crime-邮件诈骗.js` |
| 🟡11 activeNotif SW 回收 | ✅ 已修 | `core/alarm/runner.ts` 落 `chrome.storage.session` + `notifications.onClosed` 重置 |
| 🟡12 ring data URL | ✅ 已修 | `core/alarm/ring.ts` 改传 Blob（结构化克隆）；`offscreen-copy.js` `URL.createObjectURL` 播放 + 停止时 revoke |
| 🟡13 normalizeRingRef / clamp | ✅ 已修 | `app/alarm.ts` 读/写侧过 `normalizeRingRef`；clamp 统一 `clampLeadSeconds/clampAutoStopSec` |
| 🟡14 DRY | ✅ 已修 | scheduler 复用 `isSameFlight`；overview loadLive 仅医疗学习收敛；特殊命中文案合并为 `deals/specialText.ts` `specialRuleText`；`fmtSec` 合并为 `utils/format.ts` `fmtCountdown` |
| 🟡15 边界/语义 | ✅ 已修 | `discountVsBase` 不退回 base（+ 测试不变量）；bazaarAssist `base` 允许 null（UI 显示「基准待补」）；alarm.live max-age 已加；`poller.refreshNow` 死导出删除（全仓无调用、唯一漏传 recycleBest 的入口） |
| 🟡16 测试缺口 | ✅ 已修 | 新增 `alarm.registry` / `alarm.notify` / `alarm.runner` / `alarm.ring` / `overview.travel-status` / `money-input` / `deals.special-text` 测试（runner / ring / notify 副作用层覆盖） |
| 🟡17 offscreen 音频校验 | ✅ 已修 | `public/offscreen-copy.js` 校验发送方（非 content script）+ URL 白名单（扩展源 / `data:audio/`）+ Blob 体积/MIME 校验 |
| 🟡18 scan-now 节流 | ✅ 已修 | `entrypoints/background.ts` 5s 最小间隔 |
| 🟡19 saveUserRing MIME | ✅ 已修 | `lib/app/alarm.ts` MIME 兜底 |
| 🟡20 jQuery 无 SRI | ✅ 已修 | `Torn-Crime-邮件诈骗.js` 改为本地内联 jQuery 3.7.0（MIT），移除 `@require unpkg`；来源登记同步 |
| 🟡21 文档一致性 | ✅ 已修 | `项目总览.md` 版本同步 v0.23.25 + 新脚本行；`extension/docs/README.md` 闹钟条目补 P1 |
| 🟢22 a11y | ✅ 已修 | KpiGrid / StatusStrip 整卡点击加 `role="link" tabindex="0" @keydown.enter` |
| 🟢23 DealsView 徽章顺序 | ✅ 已修 | 卡片视图与列表统一：特殊 > 已售 > 过期 / 通知级 |
| 🟢24 mergeAlarmText 注释 | ✅ 已修 | 注释写明上限 6 条 |

---

## ⚠️ 待完善 / 已知局限

- 本次未运行 `ui-check` 实机核对（v0.23.24 的 `CD_CAP_SEC` 改动无核对记录；P0-1 未修前跑出的结论会被类型错误污染），修完 P0-1 后建议补跑总仪表盘场景。
- alarm 副作用层（offscreen 循环播放保活、autoplay 策略、Windows 通知横幅/按钮）仍属方案 §8 F 项真机待验证，单测覆盖不到。
- `online/cRaCked.js` 与 `torn-crime-crack-helper.js` 为互联网原件（cRaCked 为 MIT，副本保留署名），仅参考用途；红线定性已由安全卫士确认，但「是否应该入库 online 目录」属项目约定问题，建议由用户确认后决定去留。
- QA 自建探针文件位于 `tmp/2026-12-30-precommit-review/`（.session 已 closed），不属于交付物。
- 审查基于当前工作树快照（2026-12-30 17:14 后），后续改动需重新核对。

---

## 📚 成员产出索引

- gstack-product-reviewer（产品官）：2 阻塞 + 4 重要 + 14 建议；已跑 `vue-tsc`、`eslint`，未改源码。
- gstack-security-officer（安全卫士）：OWASP Top 10 + STRIDE 检查表、4 个新脚本红线定性、C1-C5 / S1-S6 清单（C6 即 S2 勘误）；只读审计，未写文件。
- gstack-qa-lead（质量门神）：实测 6 条命令 + fake-indexeddb 迁移探针（`has rings = false` 实证）；No-Go；测试覆盖缺口清单；未改源码/测试。

---

> 本报告由软件工坊 AI 协作生成，关键决策请由工程负责人复核。
