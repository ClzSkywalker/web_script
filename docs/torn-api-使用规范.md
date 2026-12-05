# Torn API 使用规范

> 适用所有访问 `api.torn.com` 的项目。红线评估总纲见 [AGENTS.md](../AGENTS.md)。

## 1. 基本约束

- 官方接口域名：`https://api.torn.com/`（仅 HTTPS，返回 JSON）
- 数据只读查询（`selections` 列表）属于官方允许范围；**代替玩家执行游戏内动作**（攻击/犯罪/健身/市场买卖等）属红线，一律不做
- 遵守官方《SCRIPTING ABUSE》与 TOS；利用游戏漏洞（bug abuse）属红线

## 2. 限速（强制）

- 官方限速：**每 API Key 每分钟 100 次**
- 所有项目访问官方 API 必须经过**客户端限速层**：本地计数 + 超限排队，不得无保护直连
- 收到限速/错误响应时按退避重试，禁止密集重试
- 参考实现：Torn 工作台 `torncity/extension/lib/core/api.ts` 限速客户端（见其[技术设计文档](../torncity/extension/docs/common/技术设计文档.md) 5.1 节）

## 3. API Key

- 权限等级：Public / Limited / Full——按最小够用原则申请；公司类数据通常需 Director 的 Limited Access Key
- Key 只存在本地（用户脚本管理器存储 / 扩展本地存储），只发送给 `api.torn.com`，不得写入代码库、不得上传
- 多项目共享 Key 时注意限速计数是否按 Key 全局合并（同 Key 跨项目请求共享 100/min 配额）

## 4. 本地参考资料

官方资料只有两种身份：**被仓库文件真的运行/解析的**（入库），和**用完即弃的**（走根 [AGENTS.md](../AGENTS.md) 的 `tmp/` 规则）。`torncity/_analysis/`、`torncity/web/` 均已退役（2026-12-03 拆除）：

| 资料 | 位置 | 入库 | 用途 |
|---|---|---|---|
| `torn-openapi.json` | `docs/` | ✅ | 官方 OpenAPI 规范快照，多个需求/技术文档的字段依据 |
| `wiki-company.txt`、`wiki-specials.txt` | `torncity/extension/scripts/data/` | ✅ | 公司 wiki 快照，`gen-industry-catalog.mjs` 的离线兜底输入（构建输入，与消费脚本同住） |

一次性探针脚本、官方文档页快照（`torn-api-docs*`、`torn-api.js`）、第三方解包（`tcm-ext/`）一律**用完即弃**：结论已落进对应需求文档，页面随时能在 [www.torn.com/api.html](https://www.torn.com/api.html) 重取，脚本要真实 key + 手动操作才能复现。留着只增加维护面，不为它们设目录、也不为引用而提交。

> 新增 selections / 端点前，先对照本地快照确认字段；运行时以 API 实际返回为准（离线表仅兜底）。
