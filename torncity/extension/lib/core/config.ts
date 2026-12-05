// 全局常量（popup 与 service-worker 共用）—— 与旧 js/core/config.js 逐值等价（剔除死代码 TTL_XAN_MS）
export const CONFIG = {
  API_BASE: 'https://api.torn.com',

  // 官方限速 100 次/分/账号（该账号所有 key 合计，不是按 key 计）；同账号还有别的工具在跑，
  // 本扩展自压到 60 次/分（RATE_LIMIT_SHARED_CAP），留 40 次给别的项目（v0.7.9 用户决定 50 → 60）。
  // v0.15.5：串行时隙 1000 → 250 ms（飞花 D27）。参考脚本 `Torn.get()` 压根没有最小间隔，只查窗口预算；
  // 我们保留 250 ms 只是防止同一 tick 里发一堆，真正兜底的是「60s 窗口 60 次」+ 错误码 5 退避。
  MIN_REQUEST_INTERVAL_MS: 250,
  RATE_LIMIT_PER_MIN: 100,
  // 跨上下文共享窗口的硬上限（所有扩展页 + SW 合计，不分 key）：与串行时隙同口径 60 次/分
  RATE_LIMIT_SHARED_CAP: 60,
  RATE_ERROR_BACKOFF_MS: 10_000,   // 错误码 5 退避：10s × 重试序号
  RATE_MAX_RETRIES: 5,
  NETWORK_MAX_RETRIES: 2,          // 网络/HTTP 失败的额外重试（快速失败，避免长时间假死）
  FETCH_TIMEOUT_MS: 15_000,

  // 缓存 TTL
  TTL_COMPANY_MS: 24 * 3600 * 1000,   // companyData
  TTL_POSITIONS_MS: 24 * 3600 * 1000, // torn/companies 岗位定义
  // 需求 §12（v0.10.0）：同行岗位基准的单公司构成缓存 7 天——岗位构成变动慢，重采样只补过期项
  TTL_STAFF_MS: 7 * 24 * 3600 * 1000,
  BENCH_SAMPLE: 10,                   // 基准采样量（同容量队列按周收入 Top 10，固定值）
  BENCH_MIN_SAMPLE: 5,                // 少于此家数标「低可信」；同星合格池不足也是这条线 → 放宽到相邻 1 星（需求 §13.3）
  // 需求 §13.4：同行排班调研（轻量版）。每家 = 名单 1 次 + 每名员工属性 1 次，5 家 ≈ 95 次；
  // 单次硬上限单独设（§12.1 的 40 次不够用），2026-12-05 用户批准先做 5 家
  SEATING_SAMPLE: 5,
  SEATING_MAX_REQUESTS: 250,

  // 页面驻留超时后回前台自动刷新（需求 §8.7）
  AUTO_REFRESH_ON_SHOW_MS: 30 * 60 * 1000,

  // 拟合分档（ratio = min(主,副 stat/req)）
  RATIO_SUFFICIENT: 1.0,
  RATIO_GOOD: 1.25,
  RATIO_EXCELLENT: 2.0,
  RATIO_OVERQUALIFIED: 3.5,

  // 训练单次增益（官方：+50 主属性 / +25 副属性）
  TRAIN_PRIMARY_BONUS: 50,
  TRAIN_SECONDARY_BONUS: 25,

  // BUS2110（人力资源管理）对工作属性的被动加成 20%，“估”列默认按此估算
  BUS2110_MULT: 1.2,

  // Xan/日 阈值（可配置，存 settings）
  XAN_RED_DEFAULT: 2,
  XAN_YELLOW_DEFAULT: 1,

  // 员工日薪上限
  WAGE_CAP: 25_000_000,

  // 帮派战目标看板（docs/帮派战目标看板/需求文档.md；ffscouter 参数与 FF Scouter V2 脚本同款）
  FF_BATCH_SIZE: 200,                     // get-stats 单批目标数上限
  FF_BATCH_DELAY_MS: 1_000,               // 批间节奏（api_default_delay 同款）
  FF_RATE_MAX_WAITS: 2,                   // code 21 限速退避次数上限（超过中止阅兵）
  FF_STALE_MS: 14 * 86_400_000,           // 估算超 14 天视为陈旧（OLD_ESTIMATE_INTERVAL 同款）
  FW_AUTO_REFRESH_MS: 3_000,              // 看板成员状态自动刷新周期（对齐冰蛙目标：3s 轮询，1 个请求/次）
  FF_FETCH_TIMEOUT_MS: 30_000,            // ffscouter 单请求超时（其脚本 defaultTimeout 30s 同款）

  // 训练规划（docs/训练规划/需求文档.md）
  TRAINING_REFILL_POINTS: 30,             // 每日能量 refill 点数（手册 §2.2 确认口径）
  TRAINING_XAN_LIFETIME_CAP: 150,         // 终身 xan+摇头丸安全阈值（超出进入强制过量机制）
  TRAINING_DAILY_ENERGY_DEFAULT: 1500,    // 「3xan+1refill」实际可达口径（手册 §2.3；理论满打 1620）
  TRAINING_XANS_DEFAULT: 3,
  TRAINING_MIN_SAMPLES: 3,                // 模式 A 可信最低快照样本数（冷启动阈值）
  PRICES_TTL_MS: 3_600_000,               // 公共价格模块缓存 TTL（1h）
} as const;

export type ApiErrorKind =
  | 'NO_KEY'     // 未配置 key
  | 'BAD_KEY'    // code 2
  | 'NO_ACCESS'  // code 7 / 16（无公司权限 / 权限级别不足）
  | 'RATE'       // code 5
  | 'API'        // 其他官方错误码
  | 'HTTP'
  | 'NETWORK';

// Torn 官方错误码 → 错误类别
export const API_ERROR_KINDS: Record<ApiErrorKind, ApiErrorKind> = {
  NO_KEY: 'NO_KEY',
  BAD_KEY: 'BAD_KEY',
  NO_ACCESS: 'NO_ACCESS',
  RATE: 'RATE',
  API: 'API',
  HTTP: 'HTTP',
  NETWORK: 'NETWORK',
};
