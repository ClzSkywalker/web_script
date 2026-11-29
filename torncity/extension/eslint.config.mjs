// @ts-check
// ESLint flat config（对齐 docs/common/技术设计文档.md 设计原则）：
// - 纯函数与 IO 分离（原则 5）：lib/modules 等「Node 可测层」禁 DOM/存储/网络，ESLint 落地而非靠自觉
// - 合规双保险：lib/ 禁裸 fetch（必须走 API / ffscouter 客户端），与 tests/compliance.scan.test.ts URL 白名单互补
// - MAIN 世界红线：lib/torn-site/dom.ts + openDm.ts 禁扩展 API（chrome/browser/#imports）
//   ——openDm 链运行在 torn.com 页面世界，拉进任何 chrome.* 都会直接挂
// - 扩展 API 必须经 #imports 显式引入（wxt.config.ts imports:false 决策），全项目禁裸全局 chrome/browser
// Prettier 有意不引入：现有手写风格一致，全量 format 会污染 blame；格式类 vue 规则用 flat/essential 规避。
import pluginVue from 'eslint-plugin-vue';
import tseslint from 'typescript-eslint';

// 纯函数层（Node 可单测，禁一切环境副作用）。message 里带出处，报错即文档。
const PURE_LAYER_FILES = [
  'lib/modules/**/*.ts',
  'lib/employees/rows.ts',
  'lib/employees/csv.ts',
  'lib/faction-war/rows.ts',
  'lib/ui/tableShell.ts',
  'lib/utils/date.ts',
  'lib/utils/format.ts',
  'lib/utils/async.ts',
];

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
  { ignores: ['node_modules/**', '.output/**', '.wxt/**', 'dist/**', 'public/**'] },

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
      // 诊断日志大量 console.log（SW/内容脚本排查靠它）：warn 放行 warn/error，log 只提示
      'no-console': ['warn', { allow: ['warn', 'error'] }],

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

      '@typescript-eslint/no-non-null-assertion': 'warn',  // 逐步清理（db._tx / setReactInput 等）

      // 扩展 API / 全局禁令（见文件头注释）
      'no-restricted-globals': ['error',
        { name: 'chrome', message: GLOBAL_BANS.chrome },
        { name: 'browser', message: GLOBAL_BANS.browser },
      ],
    },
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
  //    用户决策的第三方数据源；两处白名单放行，新增请求面必须先改这里 + compliance.scan.test.ts） ──
  {
    files: ['lib/**/*.ts', 'lib/**/*.vue'],
    rules: {
      'no-restricted-globals': ['error',
        { name: 'fetch', message: 'lib/ 禁裸 fetch：官方 API 走 core/api.ts，ffscouter 走 faction-war/ffscouter.ts（合规双保险，见 tests/compliance.scan.test.ts）' },
        { name: 'chrome', message: GLOBAL_BANS.chrome },
        { name: 'browser', message: GLOBAL_BANS.browser },
      ],
    },
  },
  {
    // fetch 客户端白名单（重新声明禁令清单，仅去掉 fetch）
    files: ['lib/core/api.ts', 'lib/faction-war/ffscouter.ts'],
    rules: {
      'no-restricted-globals': ['error',
        { name: 'chrome', message: GLOBAL_BANS.chrome },
        { name: 'browser', message: GLOBAL_BANS.browser },
      ],
    },
  },

  // ── MAIN 世界红线（torn-site 的 DOM/React fiber 层）：禁扩展 API，DOM 是它的本职 ──
  {
    files: ['lib/torn-site/dom.ts', 'lib/torn-site/openDm.ts'],
    rules: {
      'no-restricted-globals': ['error',
        { name: 'chrome', message: 'MAIN 世界脚本无扩展 API：拉进 chrome.* 内容脚本即挂（torn-chat-main.content.ts 头注释）' },
        { name: 'browser', message: 'MAIN 世界脚本无扩展 API：拉进 browser.* 内容脚本即挂（torn-chat-main.content.ts 头注释）' },
        { name: 'fetch', message: 'MAIN 世界层零网络请求（合规红线：Torn《SCRIPTING ABUSE》）' },
      ],
      'no-restricted-imports': ['error',
        { name: '#imports', message: 'MAIN 世界层禁扩展 API（含 #imports）——与隔离世界桥只经 window.postMessage 通信' },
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
