// fetch 共享机制：超时中止 + 外部中止信号联动（此前 core/api.ts 与 faction-war/ffscouter.ts
// 各持一份 AbortController 模板，v0.5.6 合并）。响应体解析与错误归一仍由各客户端自行承担
//（官方 API 抛 ApiError；ffscouter 把 HTTP 错误转错误体形态，语义不同，不强行统一）。

export interface LinkedAbort {
  /** 传给 fetch 的信号：超时到点或外部信号中止都会触发 */
  signal: AbortSignal;
  /** 用完必须调用：清超时定时器并解除外部信号监听 */
  clear(): void;
}

/** 创建「超时到点自动 abort + 外部 signal 联动 abort」的控制器 */
export function linkedAbortSignal(timeoutMs: number, external?: AbortSignal): LinkedAbort {
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), timeoutMs);
  const onAbort = () => ctl.abort();
  external?.addEventListener('abort', onAbort, { once: true });
  return {
    signal: ctl.signal,
    clear() {
      clearTimeout(timer);
      external?.removeEventListener('abort', onAbort);
    },
  };
}
