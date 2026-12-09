// Web Locks 的最小类型化访问器（同起源的扩展页 / 后台 SW 之间互斥）
//
// 三处用到：API 限速闸门（core/api）、监视的「页面刷新权」选举（stores/watch）与后台让出判断（watch/io）。
// 此前每处各写一份 `(globalThis as any).navigator?.locks` 或内联类型转换（审核 R1）。
// 无该 API 的环境（Node 单测、老浏览器）返回 null，调用方按「单上下文语义」退回。

export interface WebLockManager {
  /** 抢锁执行；cb 返回前一直持锁（泛型：调用方要拿回 cb 的结果） */
  request<T>(name: string, cb: () => Promise<T>): Promise<T>;
  /** 列出当前持有的锁（监视用来判断页面是否在跑） */
  query(): Promise<{ held?: { name?: string }[] }>;
}

export function webLocks(): Partial<WebLockManager> | null {
  return (globalThis as { navigator?: { locks?: Partial<WebLockManager> } }).navigator?.locks ?? null;
}
