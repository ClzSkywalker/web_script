// @ts-check
// ESLint flat config（对齐 docs/common/技术设计文档.md 设计原则）：
// - 纯函数与 IO 分离（原则 5）：PURE_LAYER_FILES「Node 可测层」禁 DOM/存储/网络，ESLint 落地而非靠自觉
// - 合规双保险：lib/ 禁裸 fetch（必须走 API / ffscouter 客户端），与 tests/compliance.scan.test.ts URL 白名单互补
// - 内容脚本 DOM 层红线：lib/torn-site/dom.ts + openDm.ts 禁扩展 API（chrome/browser/#imports）
//   ——这一层只做 DOM 读写，v0.6.31 起已不再有 MAIN 世界脚本（审核 C1）
// - 扩展 API 必须经 #imports 显式引入（wxt.config.ts imports:false 决策），全项目禁裸全局 chrome/browser
// - 分层边界（DDD）：域之间互不 import、域外只走 barrel、公共层/通用组件不含业务（见文件内三条 no-restricted-imports）
// Prettier 有意不引入：现有手写风格一致，全量 format 会污染 blame；格式类 vue 规则用 flat/essential 规避。
import pluginVue from 'eslint-plugin-vue';
import tseslint from 'typescript-eslint';

// 纯函数层（Node 可单测，禁一切环境副作用）。message 里带出处，报错即文档。
// 名单与代码的对账在 tests/pure-layer.test.ts：文件头自称「纯函数」却不在这里，测试会红（2026-12-05 审核时漂了近 30 个）。
const PURE_LAYER_FILES = [
  'lib/employees/{effectiveness,allocation,snapshot,rows,csv,benchmark,peerSeating,companyMetrics}.ts',
  'lib/employees/company/{registry,generic}.ts',
  'lib/finance/{model,dashboard}.ts',
  'lib/faction-war/{rows,region,types}.ts', // rows：过滤 / 排序 / CSV；region：地区解析（docs/帮派战目标看板/技术文档.md §8.7）
  'lib/travel/{model,planner}.ts',         // 飞花（docs/飞花/需求文档.md）：利润/补货/落地插值；行程规划器（纯函数，Node 可单测）
  'lib/industry/{types,model}.ts',
  'lib/training/{formula,model,viewModel,gymLog}.ts',
  'lib/economy/{parse,aggregate,coverage,manual,flows,logText,amount,classify,recurring,accounts}.ts',
  'lib/headhunt/filters.ts',               // 挖人域 · 条件层（纯函数，零 I/O）
  'lib/bounty/{parse,filters,engine,sort,merge,chips}.ts',  // 悬赏域 · 解析 / 过滤谓词 / 阈值与倒计时 / 排序 / 同目标合并 / 移动档 chips（纯函数，零 I/O）
  'lib/watch/{parse,diff,budget,format}.ts',
  'lib/deals/{threshold,dedup,budget,bazaarAssist,bazaarOwner,firstSeen,clicked,prices,specialText}.ts',  // 扫货域 · 阈值判定 / 去重状态机 / 额度与周期 / bazaar 侧栏判定 / 卖家档案与坏比指数 / 首次命中时点 / 卖家点击置灰 / 价格体系内核 / 特殊价值过滤文案（纯函数，docs/weav3r/技术文档-*.md）
  'lib/deals/countryFilter.ts',            // 扫货域 · 回收国家白名单（准入 + 多国取高基准，纯函数，需求 D23）
  'lib/awards/{types,model,translate,parse}.ts', // 荣誉奖项域：类型/视图模型/翻译查询/响应解析（docs/荣誉奖项/技术文档.md §4；v0.16.17 起无图标层）
  'lib/core/backup/{registry,davError}.ts', // 备份域注册表（纯函数）与 WebDAV 错误分类
  'lib/core/alarm/model.ts',                // 提醒闹钟模块 · 触发时刻计算 / 调度判定（纯函数，docs/common/提醒闹钟模块-调研与方案.md §5）
  'lib/utils/money.ts',                     // 金额输入框解析 / 格式化（纯函数，从 MoneyInput.vue 抽出便于单测）
  'lib/ui/tableShell.ts',
  'lib/ui/pwaInstall.ts',                 // PWA 安装提示的状态判定与文案（docs/common/PWA-技术文档.md §4.6）
  'lib/core/configSync/model.ts',         // 配置同步内核：包格式 / 编解码 / 导入计划（docs/common/配置同步-需求文档.md）
  'lib/catalog/{types,build,store}.ts',
  'lib/catalog/regions.ts',                 // 固定信息 · Torn 12 国表（单一真相源，纯常量，docs/weav3r/需求文档-扫货.md D23）
  'lib/catalog/stockBonus.ts',              // 固定信息 · 股票分红文案解析（纯函数；经济收益与股票域共用，docs/股票/技术文档.md §4.1）
  'lib/stocks/{types,effects,valuation,holdings,market,bank,tci,priceStats,backtest,view}.ts', // 股票域 · 纯函数层（docs/股票/技术文档.md §4）
  'lib/npc-loot/{types,catalog,format,model,guide}.ts', // NPC Loot 域 · 纯函数层（解析/派生/格式化/静态目录/指南；docs/npc-loot/技术文档.md §4）
  'lib/itemprices/model.ts',               // 物品价格池 · 官方响应解析与三级回收价派生（纯函数，Node 可测；docs/物品价格/需求文档.md §4）
  'lib/recycle/{model,protocol,inventory,sellHint}.ts', // 海外回收域 · 国家×物品矩阵 / 利润与排序 / 消息契约 / 我的库存带货 / 卖货页海外更贵提示（纯函数，docs/海外回收/需求文档.md、卖货页提示.md）
  'lib/locked/{protocol,parse,detailCache,render}.ts', // 锁定物品域 · 消息守卫 / HTML 载荷解析 / 详情 LRU / 详情卡视图模型（纯函数，Node 可测）
  'lib/giveaway/{types,parse,single,merge,model,events,panelState,protocol}.ts', // 普照助手域 · 类型 / 粘贴解析 / 单个 ID / 合并规则 / 汇总与状态迁移 / 条目事件 / 面板状态机 / 消息常量（纯函数，docs/普照助手/技术文档.md §4）
  'lib/utils/date.ts',
  'lib/utils/regions.ts',           // 目的地（地区）表与地区解析（纯函数，Node 可测；帮派战/悬赏看板共用）
  'lib/utils/ffstats.ts',           // ffscouter 契约解析（纯函数，Node 可测；帮派战/悬赏看板共用）
  'lib/utils/timezone.ts',          // 展示时区内核：IANA 名 + 逐时刻偏移（Node 可测，零 IO）
  'lib/utils/format.ts',
  'lib/utils/async.ts',
];

// 业务域（DDD 限界上下域）：域之间互不 import，跨域数据一律经 lib/app（应用层）编排，
// 域外只能从 lib/<domain>（已发布的 index.ts）取接口。规则落地「域可独立维护」这条架构承诺。
// DOMAINS 三条规则全开（域外只走 barrel + 域间隔离 + 公共层禁引）。
// ISOLATED_DOMAINS 只开后两条：这几个域的 store 与测试长期按深路径取内部函数、barrel 只导出了一部分，
// 强推「只走 barrel」得为测试大量补导出，收益低；真正要防的是「域互相 import」与「公共层反向依赖域」。
// torn-site 按技术设计文档 §14.2.1 是例外（内容脚本侧 + 扩展页侧，依赖 #imports），不参与域隔离。
const DOMAINS = ['employees', 'finance', 'training', 'faction-war', 'industry', 'travel', 'giveaway', 'stocks', 'npc-loot'];
const ISOLATED_DOMAINS = ['economy', 'watch', 'headhunt', 'awards'];
const ALL_DOMAINS = [...DOMAINS, ...ISOLATED_DOMAINS];

// no-restricted-imports 的 patterns 匹配的是「导入字符串原文」（相对路径），
// 所以按调用方到 lib 的层数枚举前缀：views/tests 走 ../lib/x，lib 内部走 ../x 或 ../../x。
const deeper = (d) => [`../${d}/*`, `../${d}/**`, `../../${d}/*`, `../../${d}/**`];
const anyForm = (d) => [`../${d}`, ...deeper(d), `**/lib/${d}`, `**/lib/${d}/*`, `**/lib/${d}/**`];

const GLOBAL_BANS = {
  chrome: '扩展 API 必须经 #imports 显式引入（wxt.config.ts imports:false）',
  browser: '扩展 API 必须经 #imports 显式引入（wxt.config.ts imports:false）',
};

const PURE_LAYER_BANS = {
  ...GLOBAL_BANS,
  document: '纯函数层禁 DOM（分层纪律：docs/common/技术设计文档.md 设计原则 5）',
  window: '纯函数层禁 DOM（分层纪律：docs/common/技术设计文档.md 设计原则 5）',
  localStorage: '纯函数层禁浏览器存储（数据落盘走 core/db.ts）',
  fetch: '纯函数层禁网络（请求统一走 core/api.ts 客户端）',
};

export default tseslint.config(
  // tmp/** 是会话临时产物/构建快照（规则见仓库根 AGENTS.md）；不被 git 跟踪，
  // 但 ESLint 默认会扫描它，遗留目录的 EPERM 会阻断 npm run lint——显式排除。
  { ignores: ['node_modules/**', '.output/**', '.wxt/**', 'dist/**', 'public/**', 'tmp/**'] },

  // 插件注册（ESLint 10：规则引用的插件须在作用域内可见）
  { plugins: { '@typescript-eslint': tseslint.plugin, vue: pluginVue } },

  // ── TS type-aware（projectService 复用根 tsconfig，覆盖 .ts 与 .vue 的 script） ──
  ...tseslint.configs.recommendedTypeChecked.map((c) => ({ ...c, files: ['**/*.ts', '**/*.vue'] })),
  ...pluginVue.configs['flat/essential'],
  {
    files: ['**/*.vue'],
    languageOptions: {
      parserOptions: { parser: tseslint.parser, projectService: true, extraFileExtensions: ['.vue'] },
    },
  },
  {
    files: ['**/*.ts'],
    languageOptions: { parserOptions: { projectService: true } },
  },

  // ── 基础与 TS 规则 ──
  {
    files: ['**/*.ts', '**/*.vue'],
    rules: {
      'eqeqeq': ['error', 'smart'],                     // 允许 == null（代码里 null/undefined 双判惯例）
      'prefer-const': 'error',
      'no-var': 'error',
      // 日志唯一出口：lib/core/log.ts（级别门控 + 统一 tag）。其余文件一律禁 console，
      // 排查需要的新日志走 logger('tag')（v0.5.19 收敛，此前 35 处 console 散在 16 个文件）
      'no-console': 'error',

      '@typescript-eslint/no-unused-vars': ['error', {
        args: 'none', caughtErrors: 'all',
        varsIgnorePattern: '^_', caughtErrorsIgnorePattern: '^_',
      }],
      '@typescript-eslint/no-floating-promises': 'error',  // 项目已有 void fn() 约定，抓漏网的
      '@typescript-eslint/no-misused-promises': ['error', { checksVoidReturn: false }], // addListener(async) 是 MV3 合法形态

      // TornJson = Record<string, any> 是刻意的 JSON 边界形态：解析/归一化层做防御，
      // 类型安全由 parse/normalize 纯函数承担，no-unsafe-* 在此边界只会产生噪音 → 关
      '@typescript-eslint/no-explicit-any': 'off',
      '@typescript-eslint/no-unsafe-assignment': 'off',
      '@typescript-eslint/no-unsafe-member-access': 'off',
      '@typescript-eslint/no-unsafe-call': 'off',
      '@typescript-eslint/no-unsafe-argument': 'off',
      '@typescript-eslint/no-unsafe-return': 'off',
      '@typescript-eslint/restrict-template-expressions': 'off',
      // JSON 边界大量 `String(v ?? '')` 防御转换（v 为 unknown）：规则对 '[object Object]' 的
      // 担心在该场景不成立（字段语义就是字符串/数字），按项目惯例关
      '@typescript-eslint/no-base-to-string': 'off',
      // DOM/React fiber 边界常引用原生方法（PropertyDescriptor.set、props.onChange 等）再用
      // .call()/委托调用，unbound-method 在此纯噪音 → 关
      '@typescript-eslint/unbound-method': 'off',

      // v0.9.11（审核 R4）：249 处已清空——测试里 `x!` 换成 `must(x)`（tests/must.ts，失败时报出变量名），
      // 业务代码改早返回 / 局部常量窄化。规则升 error，防止新代码再把「这里不该为空」写成静默断言。
      '@typescript-eslint/no-non-null-assertion': 'error',

      // 扩展 API / 全局禁令（见文件头注释）
      'no-restricted-globals': ['error',
        { name: 'chrome', message: GLOBAL_BANS.chrome },
        { name: 'browser', message: GLOBAL_BANS.browser },
      ],
    },
  },

  // ── 分层边界 A：域外只能从 lib/<domain> 取接口（域内文件布局不对外承诺） ──
  {
    files: ['views/**', 'components/**', 'entrypoints/**', 'tests/**', 'lib/stores/**', 'lib/app/**', 'lib/core/**', 'lib/utils/**', 'lib/ui/**'],
    rules: {
      'no-restricted-imports': ['error', {
        patterns: DOMAINS.flatMap((d) => [...deeper(d), `**/lib/${d}/*`, `**/lib/${d}/**`].map((g) => ({
          group: [g],
          message: `${d} 域只能从 lib/${d}（index.ts 已发布接口）导入：域内文件可自由拆分，对外只承诺 barrel`,
        }))),
      }],
    },
  },

  // ── 分层边界 B：域之间隔离 —— 域不得 import 其他域、应用层、store ──
  // 需要另一个域的数据时在 lib/app/ 写一个用例（应用服务 + 防腐层），两个域都只依赖公共层。
  {
    files: ALL_DOMAINS.map((d) => `lib/${d}/**/*.ts`),
    rules: {
      'no-restricted-imports': ['error', {
        patterns: [
          ...ALL_DOMAINS.flatMap((d) => anyForm(d).map((g) => ({
            group: [g],
            message: '域之间禁止互相 import（DDD 限界上下文隔离）：跨域编排放 lib/app/，共享原语放 lib/core|utils|ui',
          }))),
          { group: ['../app', '../app/**', '**/lib/app', '**/lib/app/**'], message: '域不得依赖应用层（依赖方向只能 app → 域）' },
          { group: ['../stores', '../stores/**', '**/lib/stores', '**/lib/stores/**'], message: '域不得依赖视图状态层（stores 在域之上）' },
        ],
      }],
    },
  },

  // ── 分层边界 C：公共层与通用组件不含业务知识 ──
  {
    files: ['lib/core/**/*.ts', 'lib/utils/**/*.ts', 'lib/ui/**/*.ts', 'lib/catalog/**/*.ts', 'components/**'],
    rules: {
      'no-restricted-imports': ['error', {
        patterns: [
          ...ALL_DOMAINS.flatMap((d) => anyForm(d).map((g) => ({
            group: [g],
            message: '公共层/通用组件禁引业务域：业务表格与列定义放 views/<域>/，跨域数据经 lib/app',
          }))),
          { group: ['../app', '../app/**', '**/lib/app', '**/lib/app/**', '../stores', '../stores/**', '**/lib/stores', '**/lib/stores/**'], message: '公共层/通用组件禁引应用层与 stores' },
        ],
      }],
    },
  },

  // ── 日志唯一出口：只有 log.ts 能碰 console ──
  {
    files: ['lib/core/log.ts'],
    rules: { 'no-console': 'off' },
  },

  // ── 纯函数层：禁 DOM / 存储 / 网络 / 全局扩展 API ──
  {
    files: PURE_LAYER_FILES,
    rules: {
      'no-restricted-globals': ['error',
        { name: 'document', message: PURE_LAYER_BANS.document },
        { name: 'window', message: PURE_LAYER_BANS.window },
        { name: 'localStorage', message: PURE_LAYER_BANS.localStorage },
        { name: 'fetch', message: PURE_LAYER_BANS.fetch },
        { name: 'chrome', message: PURE_LAYER_BANS.chrome },
        { name: 'browser', message: PURE_LAYER_BANS.browser },
      ],
    },
  },

  // ── lib/：禁裸 fetch（网络统一走客户端：core/api.ts 为官方 API，faction-war/ffscouter.ts 为
  //    用户决策的第三方数据源；deals/client.ts 为 weav3r 官方公开 API（docs/weav3r/技术文档-扫货.md §3）；
  //    三处白名单放行，新增请求面必须先改这里 + compliance.scan.test.ts） ──
  {
    files: ['lib/**/*.ts', 'lib/**/*.vue'],
    rules: {
      'no-restricted-globals': ['error',
        { name: 'fetch', message: 'lib/ 禁裸 fetch：官方 API 走 core/api.ts，ffscouter 走 faction-war/ffscouter.ts，weav3r 走 deals/client.ts（合规双保险，见 tests/compliance.scan.test.ts）' },
        { name: 'chrome', message: GLOBAL_BANS.chrome },
        { name: 'browser', message: GLOBAL_BANS.browser },
      ],
    },
  },
  {
    // fetch 客户端白名单（重新声明禁令清单，仅去掉 fetch）
    // catalog/loader.ts 与 economy/logCatalogLoader.ts：读扩展包内 public/data/*.json（本地资源，非网络请求面，无外部 host）
    // lib/awards/{catalog,dict}.ts：同款——奖项目录与翻译词典快照（D7/D4，docs/荣誉奖项/技术文档.md §2）
    // lib/core/ffscouter.ts：战力/FF 客户端下沉到公共层（帮派战与悬赏看板共用，域间禁止互相 import）
    files: ['lib/core/api.ts', 'lib/core/ffscouter.ts', 'lib/faction-war/ffscouter.ts', 'lib/travel/api.ts', 'lib/catalog/loader.ts', 'lib/industry/catalog.ts', 'lib/economy/logCatalogLoader.ts', 'lib/awards/catalog.ts', 'lib/awards/dict.ts', 'lib/deals/client.ts', 'lib/stocks/tornsy.ts', 'lib/npc-loot/lzpt.ts'],
    rules: {
      'no-restricted-globals': ['error',
        { name: 'chrome', message: GLOBAL_BANS.chrome },
        { name: 'browser', message: GLOBAL_BANS.browser },
      ],
    },
  },

  // ── 内容脚本 DOM 层（torn-site 的 dom/openDm）：只读 DOM + 点一次已有元素，
    //    禁扩展 API 与网络（合规红线：Torn《SCRIPTING ABUSE》，背景见技术设计文档 §14.5「v0.6.31 合规收窄」） ──
  {
    files: ['lib/torn-site/dom.ts', 'lib/torn-site/openDm.ts'],
    rules: {
      'no-restricted-globals': ['error',
        { name: 'chrome', message: 'DOM 层不碰扩展 API：内容脚本里的 DOM 操作不需要它，拉进来就把页面世界和扩展世界搅在一起' },
        { name: 'browser', message: 'DOM 层不碰扩展 API：内容脚本里的 DOM 操作不需要它，拉进来就把页面世界和扩展世界搅在一起' },
        { name: 'fetch', message: 'DOM 层零网络请求（合规红线：Torn《SCRIPTING ABUSE》）' },
      ],
      'no-restricted-imports': ['error',
        { name: '#imports', message: 'DOM 层禁扩展 API（含 #imports）——消息往来只经 lib/torn-site/protocol.ts 的 runtime 消息' },
      ],
    },
  },

  // ── Vue 规则微调 ──
  {
    files: ['**/*.vue'],
    rules: {
      // 列渲染刻意用 v-html（tableShell 列契约，插值全部经 esc 转义）——转义纪律由代码评审与
      // esc() 封装承担，本规则只会全量报错产生噪音 → 关（约定见 lib/employees/columns.ts 头注释）
      'vue/no-v-html': 'off',
      'vue/multi-word-component-names': 'off',   // App.vue / Pager 等
      'vue/no-unused-vars': ['error', { ignorePattern: '^_' }],
    },
  },
);
