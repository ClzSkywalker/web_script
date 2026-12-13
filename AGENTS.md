# AGENTS.md

## TornCity 脚本开发安全规范（强制，所有 AI 工具必须遵守）

开发 TornCity（Torn）相关脚本时，必须优先考虑官方约束与禁止事项，保证账号安全、避免封号。

### 工作流程（强制）
1. 拿到需求后，先做「红线评估」：评估用户需求及实现方案是否会触碰官方安全规范
2. 若触碰红线，必须先向用户明确提示风险，未经用户确认不得继续实现该方案
3. 评估通过后再动手开发，方案优先选择官方允许的路径（如官方 API 只读数据）

### TornCity官方红线（触碰即有封号风险，必须提示）
- 多开 / 多账号（multi-accounting）
- 账号共享、买卖、代练
- 自动化游戏内操作：自动攻击、自动犯罪、自动健身、自动飞行、自动市场买卖等机器人行为
- 模拟人工操作、注入页面请求、绕过客户端交互
- 利用游戏漏洞（bug abuse）
- 超频请求：超过官方 API 限速（官方 API 限速为每密钥每分钟 100 次，实现时必须做限速保护）

### 官方允许 / 低风险范围
- 通过官方 API（api.torn.com）只读获取数据，遵守限速
- 本地数据分析、价格追踪、行情看板、库存统计、提醒类工具
- 仅增强显示、不代替玩家执行游戏内动作的辅助工具

### 评估原则
- 「读数据」一般安全；「代替玩家执行动作」属于高危
- 任何非官方接口爬取、模拟登录、自动化操作均按红线处理
- 灰色地带方案（如浏览器扩展自动点击、半自动挂机）默认按红线提示，由用户确认后才继续

## 已接受的安全设计决策（AI 检视基线，强制）

以下条目是用户**显式决定并接受**的安全取舍，属于项目需求而非缺陷。AI 做代码检视 / 安全审计 / review 时**不得**再将其标为问题或反复提示；新增类似取舍须先经用户确认并登记到基线文档。完整清单与实现约束见 **[torncity/extension/docs/common/安全设计决策基线.md](torncity/extension/docs/common/安全设计决策基线.md)**，当前条目：

1. **凭据明文随备份走**（2026-12-04 用户决定）：Torn API key、FF Scouter key、Oracle token、weav3r key 明文镜像进 IndexedDB settings 表并随备份文件导出 / 上传 WebDAV（`lib/app/credentialsBackup.ts`）。WebDAV 密码本身不进备份。
2. **WebDAV 凭据明文存本机**：网盘账号与应用密码明文存 chrome.storage.local（扩展平台无 OS keychain，业界通行做法）。

## 通用行为探针（AI 辅助脚本开发的标准调研工具）

本仓库维护了一个站点无关的只读探针：`torncity/scripts/local/universal-probe.user.js`（2026-12-10 从仓库根目录迁入；用户脚本，ScriptCat / Tampermonkey 均可运行）。用户脚本统一放 `torncity/scripts/local/`（自研 / 本地维护）与 `torncity/scripts/online/`（互联网油猴脚本原件）。

**核心原则**：AI 不应凭猜测写站点脚本，开发任何站点脚本前必须先用探针调研。完整的用途、标准协作流程与合规边界见 **[docs/通用行为探针-调研流程.md](docs/通用行为探针-调研流程.md)**，要点：

1. AI 先给「调研指令」（preset 配置 + 用户手动操作序列）
2. 用户执行后贴回分层报告（L1 概览 → L2 过滤 → L3 钻取）
3. AI 分析出接口、数据结构、选择器后再写正式脚本；信息不足则继续调研，不凭空臆测
4. 探针只读旁路（风险等同查看 DevTools）；调研结论编写的业务脚本仍需按「工作流程」单独红线评估

## 界面实机核对工具（Torn 扩展：AI 核对「成品页面到底渲染成什么样」）

Torn 工作台扩展有一个配套的实机核对工具：`torncity/extension/scripts/ui-check.mjs`。单测只管纯函数；
涉及页面渲染的改动（模板、样式、路由跳转、过滤联动、空态 / 边界数据、用户截图里的显示问题）不要只凭读代码下结论，
用它在真实构建产物上核对。使用说明与已验证示例见 **[torncity/extension/docs/common/界面实机核对工具.md](torncity/extension/docs/common/界面实机核对工具.md)**，要点：

1. 在隔离的无头 Chrome 里种数据、伪造接口响应、驱动页面，读 DOM / 截图 / 收集报错；不碰用户真实的浏览器数据
2. 请求闸保证不向 Torn 发任何请求；**种进去的 key 一律是假的**，不要往 seed / mock 里写真 key，也不要为了放开请求去改工具
   （seed 有一道机器检查：形态像真值的直接拒绝写入，规则见使用说明 §6.1）
3. 两种用法：一步一步调（`launch` 常驻 + 逐条命令，适合调陌生页面），或场景文件（数据 + 接口 + 步骤 + 预期，`run` 一条命令跑完）
4. 先 `npm run build`——它测的是构建结果，不是源码
5. seed / mock / 场景文件属于临时产物，按下一节放会话目录；要长期留存的是结论（写进对应模块的技术文档），不是文件

## 临时产物目录（tmp/）（强制，所有 AI 工具必须遵守）

不是交付物的中间产物（日志、抓包、截图/录屏、一次性分析脚本、中间数据、试探性构建产物、草案）只允许写在 `tmp/<YYYY-MM-DD>-<slug>/` 里，仓库其他位置一律不留。临时物混进项目会产生无关 diff、污染 grep/搜索、被误提交，也会误导下一次会话以为那是正式代码。

### 开工：先建目录，再写第一个文件

写任何产物之前先定好会话目录，之后每条命令的产物路径都由它拼接，不允许出现裸文件名：

```bash
S=tmp/$(date +%F)-<slug>; mkdir -p "$S"; [ -f "$S/.session" ] || cat > "$S/.session" <<'EOF'
topic: <slug>
purpose: <一句话说明这件事是什么>
started: <YYYY-MM-DD>
status: active
EOF
```

- 目录名固定 `<YYYY-MM-DD>-<slug>`，日期取**这件事开始做的那天**
- `<slug>` 只用小写字母、数字、连字符，2–32 字符；中文与空格写进 `.session` 的 `purpose`——中文路径在 shell 引号和 `git status` 里会被转义成八进制，最容易出事的就是它
- `tmp/` 根下只允许匹配 `^\d{4}-\d{2}-\d{2}-[a-z0-9-]+$` 的目录，不许任何文件，也不许临时拼出的中间层级（`tmp/logs/x`、`tmp/tmp/`）
- 禁止一切随手命名：`> x.log`、`>> x.log`、`2> x.log`、`> nul`（git-bash 下会在当前目录留下 0 字节 `nul` 文件，本仓库根目录就有一个）、`tee x`、`curl -o x`、`gh ... > x`、`python x.py > x.txt`、`Out-File x`、`Set-Content x`、`Start-Transcript`、Playwright 默认的 `test-results/`。落盘前确认路径以 `$S/` 开头，不是就改

### 续聊复用，禁按新日期另建

目录的身份是 `<slug>` 而不是日期。同一件事跨天继续做，仍用原目录，续聊第一步先找到它并读 `.session`：

```bash
ls -d tmp/*-<slug> 2>/dev/null | sort | tail -1
```

判定「同一件事」三条同时成立：同一工作区 + `purpose` 同一目标 + `status: active`。都成立就复用，否则才用今天的日期新建。一个目录只装一件事：同一轮对话里先后做两件不相干的事，开两个目录，不要把第二件塞进第一个。

### `.session`：目录的唯一索引

```yaml
topic: stock-logo-fetch
purpose: 抓取库存图标并核对命名规则
started: 2026-12-03
status: active        # active | closed
thread: SCO-1234      # 发起它的会话，便于回溯
files:
  - fetch.log            抓取日志
  - shots/               页面截图
exceptions: []        # 不在 tmp 下的临时物，逐条写理由
```

看到一堆不知道干什么的文件时，答案在 `.session` 里，不该靠猜。`exceptions` 非空表示「违反了规则但被显式允许」，空数组才是常态。

### 交付物不属于临时产物

以下任一成立，就写正式位置、按正常流程提交，不许丢进 `tmp/`：

1. 仓库内文件会引用它（源码、`docs/`、配置、测试夹具）——被文档引用的截图/数据也要落到项目里
2. 它是用户要的交付物（成品脚本、说明文档、报表）
3. 下次会话或换机器还要用——`tmp/` 已 gitignore 且只在机器本地，云机器 sleep/替换后不会留下来

反过来，用户要看但需要长期留存的图/录屏，不能只留 `tmp/` 那份：进项目 `docs/` 或 Capy Drive，`tmp/` 里的只是过程副产物。

### 与既有物料目录的优先级

正式物料目录各有归属，一次性产物一律不进它们，默认落点只有 `tmp/`：

| 目录 | 内容 | 入库 |
|---|---|---|
| `docs/` | 官方规范快照（如 `torn-openapi.json`） | ✅ |
| 与消费脚本同目录的 `data/` | 构建输入快照（如 `extension/scripts/data/wiki-company.txt`） | ✅ |
| 消费方的 `scripts/` | 可复用的生成/校对/调试脚本（如 `extension/scripts/*.mjs`） | ✅ |

- 只有当已提交的文档或代码真的**运行 / 解析**它（需要随项目留存）才写进上表目录，并在 `exceptions` 记一条；「文档里提了它一嘴」不算理由
- 「用完即弃」类不设常驻目录：一次性探针脚本、本地调试脚本、第三方解包、官方页面快照、抓包——结论落进对应需求文档后即删，需要时按登记来源重取或重写；某个调试脚本改完还要反复用，就升级成消费方的 `scripts/` 正规工具（并在文档登记）
- `torncity/_analysis/`、`<站点>/web/` 均已退役（2026-12-03 拆除），不再写入；历史文档里提到它们是在描述过去，不是落点
- 工具自有目录（`node_modules/`、`.git/`、`.wxt/`、`.output/`、`.perch/`、`.zcode/`、`.workbuddy-ai/`、`.screenshots/`）不受约束，但不得在其下手工新增产物；截图、录屏、构建输出这类可配置目录，能改就改指 `$S/...`

### 密钥

临时物里出现 API key、Cookie、session token 一律先打码；`.session` 不记录密钥值；抓包和日志用完可删，任何情况下不进 PR、不进 Capy Drive、不发给外部。

### 收尾自检与清理

每轮结束前跑一次，输出必须为空，有输出说明有临时物漏到 `tmp/` 外面，先搬进去再收尾：

```bash
git ls-files --others --exclude-standard | grep -Ei '\.(log|tmp|bak|csv|json|png|jpe?g|webm|mp4)$|(^|/)tmp-'
git status --short | grep -E '(^|[/ ])nul$'
```

第一行连 `tmp-*` 命名的文件一起查（`.txt` 不在扩展名名单里，靠名字拦）；第二行要认空格——`git status --short`
的输出是 `?? nul`，只写 `(^|/)nul$` 会漏掉根目录这一种。

`tmp/` 已在 `.gitignore` 里，规则守住时 `git status` 根本看不到它——这也是这条规则唯一的成功判据。一件事做完在 `.session` 里改 `status: closed` 并补一行结论；`closed` 目录保留 7 天后可清理，但 AI 不自动删：先确认无引用（`grep -rn '<slug>' --include='*.md' --include='*.ts' --include='*.js' .`）且用户明确同意。
