// 统一日志出口（v0.5.19）：级别门控 + 统一 `[TCM][tag]` 前缀。
// 此前 35 处 console.* 散在 16 个文件、8 种 tag，生产包里混着每次请求的 URL 日志；
// 现在全项目只允许本文件调用 console（eslint no-console 对其余文件为 error）。
// 级别：debug 仅开发构建输出（Vite 的 import.meta.env.DEV），info/warn/error 生产保留
//（background 就绪日志是用户确认运行版本的凭据，见 entrypoints/background.ts）。
type Level = 'debug' | 'info' | 'warn' | 'error';

const DEV = (import.meta as { env?: { DEV?: boolean } }).env?.DEV === true;

function emit(level: Level, tag: string, args: unknown[]): void {
  if (level === 'debug' && !DEV) return;
  const prefix = `[TCM][${tag}]`;
  if (level === 'error') console.error(prefix, ...args);
  else if (level === 'warn') console.warn(prefix, ...args);
  else if (level === 'info') console.info(prefix, ...args);
  else console.debug(prefix, ...args);
}

export interface Logger {
  debug(...args: unknown[]): void;
  info(...args: unknown[]): void;
  warn(...args: unknown[]): void;
  error(...args: unknown[]): void;
}

/** 按模块取 logger：`const log = logger('api')`；tag 用业务域名（api/employees/finance/backup…） */
export function logger(tag: string): Logger {
  return {
    debug: (...args) => emit('debug', tag, args),
    info: (...args) => emit('info', tag, args),
    warn: (...args) => emit('warn', tag, args),
    error: (...args) => emit('error', tag, args),
  };
}
