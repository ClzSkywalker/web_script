// 全局常量（popup 与 service-worker 共用）—— 与旧 js/core/config.js 逐值等价（剔除死代码 TTL_XAN_MS）
export const CONFIG = {
  API_BASE: 'https://api.torn.com',

  // 官方限速 100 次/分/密钥；670ms 串行 ≈ 90 次/分，留安全余量
  MIN_REQUEST_INTERVAL_MS: 670,
  RATE_LIMIT_PER_MIN: 100,
  RATE_ERROR_BACKOFF_MS: 10_000,   // 错误码 5 退避：10s × 重试序号
  RATE_MAX_RETRIES: 5,
  NETWORK_MAX_RETRIES: 2,          // 网络/HTTP 失败的额外重试（快速失败，避免长时间假死）
  FETCH_TIMEOUT_MS: 15_000,

  // 缓存 TTL
  TTL_COMPANY_MS: 24 * 3600 * 1000,   // companyData
  TTL_POSITIONS_MS: 24 * 3600 * 1000, // torn/companies 岗位定义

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
  FF_FETCH_TIMEOUT_MS: 30_000,            // ffscouter 单请求超时（其脚本 defaultTimeout 30s 同款）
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
