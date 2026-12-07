// 异步工具（无 DOM）
export type Debounced<A extends unknown[]> = ((...args: A) => void) & {
  /** 取消尚未落地的调用（表单重置须先调它，否则 pending 的旧值会在 reset 之后回写） */
  cancel(): void;
};
export function debounce<A extends unknown[]>(fn: (...args: A) => void, ms = 300): Debounced<A> {
  let t: ReturnType<typeof setTimeout> | undefined;
  const wrapped = (...args: A) => {
    if (t !== undefined) clearTimeout(t);
    t = setTimeout(() => { t = undefined; fn(...args); }, ms);
  };
  wrapped.cancel = () => { if (t !== undefined) { clearTimeout(t); t = undefined; } };
  return wrapped;
}

export const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));
