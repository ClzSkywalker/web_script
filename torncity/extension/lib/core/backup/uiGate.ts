// 弹窗存活门控的共享状态（SW 侧单例）
//
// 下载 UI（下载气泡 / 下载栏）会抢焦点顶掉 action popup——即使下载由 SW 发起也一样。
// 门控原先只在 background.ts 的消息路由里（backup:maybe / backup:run），SW 内部的
// collect / startup / alarm 三个直调点绕过了它。2026-12-09 用户实测「点一下图标连下 10 个文件」：
// 现在把「UI 是否开着」下沉到写文件的那一层（io.ts saveFile），任何落本地盘的路径都先等 UI 关掉。
//
// 只统计 action popup（端口名 backup-ui）；全屏标签页用 backup-ui-full，不受下载气泡影响，不纳入。
// SW 重启后计数归零——端口随旧 SW 一起没了，重启后的状态就是「没有 UI」。

let openCount = 0;
const waiters: Array<() => void> = [];

export function uiOpened(): void {
  openCount++;
}

export function uiClosed(): void {
  if (openCount === 0) return;
  openCount--;
  if (openCount > 0) return;
  for (const resolve of waiters.splice(0)) resolve();
}

/** 等到没有任何 action popup 开着；已经没开就立即返回 */
export function whenUiClosed(): Promise<void> {
  if (openCount === 0) return Promise.resolve();
  return new Promise<void>((resolve) => { waiters.push(resolve); });
}
