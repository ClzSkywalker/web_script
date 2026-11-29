// FF Scouter key 存取（帮派战阅兵数据源 ffscouter.com 的鉴权 key）
// 关键口径（对照 FF Scouter V2 设置面板原文）：ffscouter 的 key 不是专门签发的 key，
// 而是「已注册到 ffscouter.com 的那把 Torn API key」——必须与你在 ffscouter.com 上使用的
// key 完全一致（Torn「偏好 → API」页历史记录里可查 FFScouter3 那条）。
// 多数用户主 key 即注册 key → 本字段默认留空（运行时回退主 key）；
// 若 ffscouter 注册的是另一把 key，在设置页单独填写。存储口径与主 key 一致：
// 仅 chrome.storage.local（非扩展环境回退 localStorage，不入备份/清除路径），仅发送至 ffscouter.com。
// 存取实现统一在 core/localStore.ts（v0.5.6 合并）。
import { createLocalStore } from '../core/localStore';

const store = createLocalStore('ffApiKey', 'tcm.ffApiKey');

export const storageGetFFKey = () => store.get();
export const storageSetFFKey = (key: string | null) => store.set(key);

/** 阅兵实际使用的 key：独立 FF key 优先，留空回退主 key（两者皆无 → null，由调用方提示配置） */
export async function resolveFFKey(mainKey: string | null): Promise<string | null> {
  const ff = await storageGetFFKey();
  return ff || mainKey || null;
}
