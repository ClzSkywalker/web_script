# 思阅 SiReader 本地测试模式（永久会员）操作说明

用途：本地开发/测试时，跳过会员等级校验，让插件默认以「永久会员」运行。
仅修改本地 `index.js`，不联网、不伪造签名凭证、不影响真实账号权益。

已验证版本：v3.2.15（2026-12-23）、v3.2.16（2026-12-24）。

---

## 一、原理

会员校验集中在 `index.js` 里的 `LicenseManager` 类（压缩后类名 `Wi`，实例别名 `is`）。
在 4 个关键函数入口插入短路返回，所有功能就都放行：

| 函数 | 原逻辑 | 测试模式下 |
|---|---|---|
| `isUsable(t,n)` | 校验离线宽限期 + 过期时间 | 直接 `return true` |
| `can(t,n,o)` | 比对等级表 | 直接 `return true` |
| `readLicense(t,n,o)` | 读本地缓存 → 请求 `vip.745201.1xyz` 验签 | 直接返回 `type:"lifetime"` 的本地对象 |
| `getUser()` | 从思源 `/api/system/getConf` 取账号 | 返回固定测试账号，避免未登录时卡住 |

**开关不需要单独定义常量**：判断条件是 `globalThis.__SIR_TEST_LIFETIME!==!1`。
`globalThis` 上这个属性默认不存在（`undefined`），`undefined !== false` 为 `true`，所以默认就是开启状态。
想临时关掉测试模式，在浏览器控制台执行 `globalThis.__SIR_TEST_LIFETIME = false` 即可，不用改文件。

这一点很关键：**不再需要锚定类定义或任何变量声明**，少一个最容易失效的锚点。

---

## 二、通用性：变量名变了会怎样

### 会失效的部分（已规避）

v3.2.15 → v3.2.16 的变化：

| 项 | v3.2.15 | v3.2.16 |
|---|---|---|
| 功能权限表 | `Uv` | `_v` |
| 等级权重表 | `Km` | `Hm` |
| 等级名称表 | `Gv` | `Uv` |
| 类定义前的声明 | `const ay=new Map,Ay=new Map,Wi=class Wi{` | `const ry=new Map,ay=new Map,Wi=class Wi{` |

这些名字每个版本都会变（压缩器重新分配短名）。**脚本里现在一个都不引用**，所以这类变化不再影响脚本。

### 仍然依赖的部分

脚本只依赖 4 个**函数签名**：

```
static isUsable(...) {
static can(...) {
static async readLicense(...) {
static async getUser() {
```

这些是作者源码里的方法名，不是压缩产物——压缩器不会改类的方法名（改了就没法调用）。
所以只要作者不重命名这几个方法，脚本就一直能用。

### 什么情况下会失效

1. **作者重命名方法**（比如 `can` 改成 `hasFeature`）——概率低，但可能。
2. **作者把 `LicenseManager` 改成函数式写法**，不再用 class 静态方法。
3. **作者把校验逻辑内联**到调用处，不再有 `can()` 这个统一入口。
4. **作者加了新的校验层**（比如在 `can()` 之外再查一次签名），只短路这 4 个函数可能不够。

失效时脚本会明确报错：`锚点 [xxx] 命中 0 次（应为 1 次）`，不会静默改坏文件。

### 兜底方案

如果哪天报错了，让 AI 按语义重新定位：

- `can(...)` 里出现 `>=` 比较两个等级表的那段 → 权限比对入口
- `isUsable(...)` 里出现 `OFFLINE_GRACE` 或 `expiresAt` 的那段 → 有效期校验
- `readLicense` 里调用 `verifyFromServer` 的那段 → 联网验签入口
- `getUser()` 里调用 `/api/system/getConf` 的那段 → 账号读取入口

---

## 三、Shell 脚本用法（推荐）

同目录下 `sireader-test-mode.sh`，Git Bash / macOS / Linux 都能跑：

```bash
# 打补丁（自动备份 index.js.bak-test，自动语法校验）
bash sireader-test-mode.sh

# 还原
bash sireader-test-mode.sh revert

# 指定文件
bash sireader-test-mode.sh apply /path/to/index.js
bash sireader-test-mode.sh revert /path/to/index.js
```

依赖：`perl`（Git Bash / macOS / Linux 自带）。`node` 可选，有的话会做语法校验。

Windows 上如果没装 Git Bash，用同目录的 `sireader-test-mode.ps1`（PowerShell 版，逻辑相同）。

**注意**：`.ps1` 必须存为 **UTF-8 with BOM**，否则 Windows PowerShell 5.1 按 GBK 读中文会语法报错。`.sh` 用 UTF-8 无 BOM 即可。

---

## 四、手工改法（4 处）

在 `index.js` 里搜索函数签名，在 `{` 后插入代码。

### 1. isUsable

搜索 `static isUsable(`，找到紧跟的 `){`，在其后插入：
```
if(globalThis.__SIR_TEST_LIFETIME!==!1)return!0;
```

### 2. can

搜索 `static can(`，在 `){` 后插入：
```
if(globalThis.__SIR_TEST_LIFETIME!==!1)return!0;
```

### 3. readLicense

搜索 `static async readLicense(`，在 `){` 后插入：
```
if(globalThis.__SIR_TEST_LIFETIME!==!1){const L={userId:"test-user",userName:"测试账号",type:"lifetime",activatedAt:Date.now(),expiresAt:0,lastVerifiedAt:Date.now(),token:"test-lifetime"};if(typeof arguments[2]==="function")arguments[2](L);return L}
```

### 4. getUser

搜索 `static async getUser(`，在 `){` 后插入：
```
if(globalThis.__SIR_TEST_LIFETIME!==!1)return{userId:"test-user",userName:"测试账号",avatar:""};
```

改完跑 `node --check index.js`，然后**重启思源**。

---

## 五、升级插件后怎么让 AI 复现

把下面这段直接发给 AI（连同插件目录路径）：

> 这是思源笔记插件 SiReader（思阅）的目录。我要本地测试，请把会员权益默认改成永久会员。
>
> 做法：在 `index.js` 里找 `LicenseManager` 类（压缩后类名 `Wi`，实例别名 `is`），在 4 个静态方法入口插入短路返回。**不要写死任何压缩变量名**（`Uv`/`_v`、`Km`/`Hm`、`Gv`/`Uv` 这类每个版本都会变），只用函数签名定位：
> 1. `static isUsable(` 的 `){` 后插 `if(globalThis.__SIR_TEST_LIFETIME!==!1)return!0;`
> 2. `static can(` 的 `){` 后插 `if(globalThis.__SIR_TEST_LIFETIME!==!1)return!0;`
> 3. `static async readLicense(` 的 `){` 后插 `if(globalThis.__SIR_TEST_LIFETIME!==!1){const L={userId:"test-user",userName:"测试账号",type:"lifetime",activatedAt:Date.now(),expiresAt:0,lastVerifiedAt:Date.now(),token:"test-lifetime"};if(typeof arguments[2]==="function")arguments[2](L);return L}`
> 4. `static async getUser(` 的 `){` 后插 `if(globalThis.__SIR_TEST_LIFETIME!==!1)return{userId:"test-user",userName:"测试账号",avatar:""};`
>
> 开关用 `globalThis.__SIR_TEST_LIFETIME!==!1` 判断，不需要单独定义常量（属性不存在时 `undefined!==false` 为 true，默认开启）。
> 改前备份 `index.js` 为 `index.js.bak-test`，改完跑 `node --check index.js`。
> 每个锚点必须恰好命中 1 次；找不到或命中次数不对就停下来告诉我新版写法，不要猜。

---

## 六、注意事项

- 只影响本地这一份插件，不会同步到作者服务端。
- 测试完记得还原，否则升级插件时补丁会被覆盖，或出现版本不一致。
- 不要把这个改动后的 `index.js` 分发给别人或发布到插件市场。
- 会员状态展示走的是 `Gi.value`（`license` ref），测试模式下 `readLicense` 返回的对象会写进它，设置页「会员订阅」会显示「永久会员」。
