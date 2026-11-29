// API key 存储：扩展环境 chrome.storage.local('apiKey')；非扩展环境（localhost 预览）回退 localStorage('tcm.apiKey')
// 存取实现统一在 core/localStore.ts（此前与 ffKey.ts 各持一份重复实现，v0.5.6 合并）
import { createLocalStore } from './localStore';

const store = createLocalStore('apiKey', 'tcm.apiKey');

export const storageGetKey = () => store.get();
export const storageSetKey = (key: string | null) => store.set(key);
