// toast 单例（视图/store 均可调用；UI 由 ToastHost.vue 渲染，Teleport 到 body）
// 替代旧 utils.js 的 DOM 版 toast——行为一致（默认 3s 自动消失）
import { reactive } from 'vue';

export type ToastType = 'info' | 'success' | 'error' | 'warning';

export interface ToastItem {
  id: number;
  text: string;
  type: ToastType;
}

export const toastState = reactive<{ items: ToastItem[] }>({ items: [] });
let _seq = 0;

export function toast(message: string, type: ToastType = 'info', duration = 3000): void {
  const item: ToastItem = { id: ++_seq, text: message, type };
  toastState.items.push(item);
  setTimeout(() => {
    const i = toastState.items.indexOf(item);
    if (i >= 0) toastState.items.splice(i, 1);
  }, duration);
}
