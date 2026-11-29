// Torn 站点交互层 · MAIN 世界 DOM/React fiber 工具（自 torn-chat-main.content.ts 抽出）
// 运行环境：torn.com 页面世界（content_scripts world:"MAIN"，Chrome 111+）。
// 红线（ESLint 已落地为规则）：零扩展 API（chrome/browser/#imports）、零网络请求——本文件只做 DOM/React fiber 读写。
// 为什么必须在 MAIN 世界：React 把 __reactProps$/__reactContainer$ 等 fiber 键挂在 DOM 元素的
// JS 属性上，扩展内容脚本的隔离世界看到的是另一套 DOM 包装对象，**读不到页面 JS 设置的扩展属性**。

/** 取元素上的 React props（__reactProps$ 键，隔离世界不可见） */
export function reactPropsOf(el: HTMLElement): Record<string, unknown> | null {
  const k = Object.keys(el).find((k) => k.indexOf('__reactProps$') === 0);
  return k ? (el as unknown as Record<string, unknown>)[k] as Record<string, unknown> : null;
}

export function nativeClick(el: Element): void {
  el.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, view: window }));
}

/** 受控 input/textarea：必须用原型 setter 赋值再派发 input 事件，React onChange 才会触发 */
export function setReactInput(input: HTMLInputElement | HTMLTextAreaElement, value: string): void {
  const proto = input instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
  const setter = Object.getOwnPropertyDescriptor(proto, 'value')!.set!;
  setter.call(input, value);
  input.dispatchEvent(new Event('input', { bubbles: true }));
}

/** 轮询等待 UI 响应（纯 DOM 观察，无任何网络行为）；超时返回 null */
export function waitFor<T>(fn: () => T | null | undefined, timeout = 5000, interval = 200): Promise<T | null> {
  return new Promise((resolve) => {
    const t0 = Date.now();
    (function poll() {
      let v: T | null | undefined = null;
      try { v = fn(); } catch { /* ignore */ }
      if (v) return resolve(v);
      if (Date.now() - t0 >= timeout) return resolve(null);
      setTimeout(poll, interval);
    })();
  });
}

export function visible(el: Element | null): boolean {
  if (!el) return false;
  const e = el as HTMLElement;
  return !!(e.offsetParent !== null || e.getClientRects().length > 0);
}

/** 从元素向上（≤6 层）找第一个可点击目标：React onClick 或 button/[role=button] */
export function clickableOf(root: HTMLElement, el: Element): Element | null {
  let node: Element | null = el;
  for (let i = 0; node && node !== root && i < 6; i++, node = node.parentElement) {
    try {
      const p = reactPropsOf(node as HTMLElement);
      if (p && typeof p.onClick === 'function') return node;
    } catch { /* ignore */ }
    if (node.tagName === 'BUTTON' || node.getAttribute('role') === 'button') return node;
  }
  return null;
}
