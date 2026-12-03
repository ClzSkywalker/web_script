// Torn 站点交互层 · DOM 小工具（隔离世界内容脚本）
//
// 只保留「点一个已存在的元素」和「元素是否可见」两件事。v0.6.31 起不再读 React fiber
//（`__reactProps$` / `__reactContainer$`）、不再用原型 setter 合成受控输入——那是 MAIN 世界才需要的能力，
// 连同 MAIN 世界脚本一起删掉了（审核 C1）。
//
// 红线：零扩展 API、零网络请求，只做 DOM 读写。

/** 派发一次原生 click（React 的根监听器照收，不需要页面世界） */
export function nativeClick(el: Element): void {
  el.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, view: window }));
}

/** 元素是否可见（offsetParent 或 getClientRects 任一成立；null 防御） */
export function visible(el: Element | null): boolean {
  if (!el) return false;
  const e = el as HTMLElement;
  return !!(e.offsetParent !== null || e.getClientRects().length > 0);
}
